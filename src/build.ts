import { collectDependencyPackages } from "./dependencies.ts";
import { Inputs } from "./inputs.ts";
import { collectReleasePackages } from "./releases.ts";
import { Octokit } from "@octokit/rest";
import {
  VRChatPackageManifest,
  VRChatPackageManifestSchema,
  VRChatRepoListing,
  VRChatRepoListingSchema,
} from "@openvpm/schemas";
import { strToU8, Unzipped, zipSync } from "fflate";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { glob, mkdir, mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

const INDEX_FILENAME = "index.json";

export type VRChatPackage = {
  manifest: VRChatPackageManifest;
  unzipped: Unzipped;
};

export async function buildRepository({
  name,
  id,
  author,
  description,
  githubRepositories,
  githubToken,
  upmRegistries,
  baseUrl,
  outputPath,
}: Inputs) {
  const octokit = new Octokit({
    auth: githubToken || undefined,
    baseUrl: process.env.GITHUB_API_URL,
  });

  const normalizedBaseUrl = new URL(baseUrl);
  if (!normalizedBaseUrl.pathname.endsWith("/")) {
    normalizedBaseUrl.pathname += "/";
  }

  const listingPackages: VRChatRepoListing["packages"] = Object.create(null);
  const releasePackages: VRChatPackage[] = [];

  for (const repository of githubRepositories) {
    for await (const releasePackage of collectReleasePackages({
      octokit,
      repository,
    })) {
      releasePackages.push(releasePackage);
    }
  }

  const releasePackageKeys = new Set(
    releasePackages.map(
      ({ manifest }) => `${manifest.name}@${manifest.version}`,
    ),
  );
  const dependencyPackageKeys = new Set(releasePackageKeys);
  const dependencyPackages: VRChatPackage[] = [];
  const upmRegistryUrls = upmRegistries.map((url) => new URL(url));

  for (const releasePackage of releasePackages) {
    for (const dependencyPackage of await collectDependencyPackages(
      releasePackage,
      { upmRegistryUrls },
    )) {
      const key = `${dependencyPackage.manifest.name}@${dependencyPackage.manifest.version}`;
      if (!dependencyPackageKeys.has(key)) {
        dependencyPackageKeys.add(key);
        dependencyPackages.push(dependencyPackage);
      }
    }
  }

  const packages = [...releasePackages, ...dependencyPackages];
  const packageKeys = new Set<string>();

  for (const { manifest } of packages) {
    const key = `${manifest.name}@${manifest.version}`;
    if (packageKeys.has(key)) throw new Error(`Duplicate package: ${key}.`);
    packageKeys.add(key);
  }

  await mkdir(outputPath, { recursive: true });

  const tempDirPath = await mkdtemp(join(outputPath, ".openvpm-compose-"));
  try {
    for (const packageToWrite of packages) {
      const { name: packageName, version: packageVersion } =
        packageToWrite.manifest;

      const relativeZipPath = toPackageZipPath(packageName, packageVersion);
      const stagedZipPath = join(tempDirPath, relativeZipPath);

      const packageManifest = VRChatPackageManifestSchema.parse({
        ...packageToWrite.manifest,
        url: new URL(relativeZipPath, normalizedBaseUrl).href,
      });

      await mkdir(dirname(stagedZipPath), { recursive: true });
      await writeFile(
        stagedZipPath,
        zipSync({
          ...packageToWrite.unzipped,
          "package.json": strToU8(
            `${JSON.stringify(packageManifest, null, 2)}\n`,
          ),
        }),
        { flag: "wx" },
      );

      if (!listingPackages[packageName]) {
        listingPackages[packageName] = { versions: Object.create(null) };
      }

      listingPackages[packageName].versions[packageVersion] = {
        ...packageManifest,
        zipSHA256: await computeFileSha256(stagedZipPath),
      };
    }

    const repoListing = VRChatRepoListingSchema.parse({
      name,
      id,
      author,
      description: description || undefined,
      url: new URL(INDEX_FILENAME, normalizedBaseUrl).href,
      packages: listingPackages,
    });

    const tempIndexPath = join(tempDirPath, INDEX_FILENAME);

    await writeFile(tempIndexPath, `${JSON.stringify(repoListing, null, 2)}\n`);

    for await (const relativeZipPath of glob("packages/*/*.zip", {
      cwd: tempDirPath,
    })) {
      const outputZipPath = join(outputPath, relativeZipPath);

      await mkdir(dirname(outputZipPath), { recursive: true });
      await rename(join(tempDirPath, relativeZipPath), outputZipPath);
    }

    await rename(tempIndexPath, join(outputPath, INDEX_FILENAME));
  } finally {
    await rm(tempDirPath, { recursive: true, force: true });
  }
}

function toPackageZipPath(name: string, version: string): string {
  const safeComponent = /^[a-zA-Z0-9][a-zA-Z0-9._+-]*$/;

  if (!safeComponent.test(name) || !safeComponent.test(version)) {
    throw new Error(
      `Invalid package name or version for a ZIP path: ${name}@${version}.`,
    );
  }

  return `packages/${name}/${version}.zip`;
}

async function computeFileSha256(path: string): Promise<string> {
  const hash = createHash("sha256");

  for await (const chunk of createReadStream(path)) {
    hash.update(chunk);
  }

  return hash.digest("hex");
}

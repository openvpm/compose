import { Inputs } from "./inputs.ts";
import { downloadReleaseAsset, listReleaseAssets } from "./releases.ts";
import {
  readPackageManifestFromZip,
  writePackageManifestToZip,
} from "./zip.ts";
import { Octokit } from "@octokit/rest";
import {
  UnityPackageManifest,
  VRChatPackageManifest,
  VRChatRepoListing,
  VRChatRepoListingSchema,
} from "@openvpm/schemas";
import { Unzipped } from "fflate";
import { stat } from "fs/promises";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { glob, mkdir, mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

const INDEX_FILENAME = "index.json";

export type VRChatPackage = {
  manifest: VRChatPackageManifest | UnityPackageManifest;
  unzipped: Unzipped;
};

export async function buildRepository({
  name,
  id,
  author,
  description,
  githubRepositories,
  githubToken,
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

  await mkdir(outputPath, { recursive: true });

  const tempDirPath = await mkdtemp(join(outputPath, ".openvpm-compose-"));
  const downloadPath = join(tempDirPath, "download.zip");

  try {
    const releaseAssets = listReleaseAssets({
      octokit,
      repositories: githubRepositories,
    });

    for await (const releaseAsset of releaseAssets) {
      await downloadReleaseAsset({
        octokit,
        releaseAsset,
        outputPath: downloadPath,
      });

      const { name: packageName, version: packageVersion } =
        await readPackageManifestFromZip(downloadPath);

      const relativeZipPath = toPackageZipPath(packageName, packageVersion);
      const stagedZipPath = join(tempDirPath, relativeZipPath);

      if (await stat(stagedZipPath, { throwIfNoEntry: false })) {
        throw new Error(`Duplicate package: ${packageName}@${packageVersion}.`);
      }

      const packageManifest = await writePackageManifestToZip(downloadPath, {
        url: new URL(relativeZipPath, normalizedBaseUrl).href,
      });

      if (!listingPackages[packageName]) {
        listingPackages[packageName] = { versions: Object.create(null) };
      }

      listingPackages[packageName].versions[packageVersion] = {
        ...packageManifest,
        zipSHA256: await computeFileSha256(downloadPath),
      };

      await mkdir(dirname(stagedZipPath), { recursive: true });
      await rename(downloadPath, stagedZipPath);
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

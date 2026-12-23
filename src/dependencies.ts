import type { VRChatPackage } from "./build.ts";
import { warning } from "@actions/core";
import {
  UnityPackageManifestSchema,
  UnityPackageMetadata,
  UnityPackageMetadataSchema,
  VRChatPackageManifestSchema,
} from "@openvpm/schemas";
import { Unzipped } from "fflate";
import { createHash } from "node:crypto";
import { maxSatisfying } from "semver";
import { entries } from "tar";

/**
 * Collects UPM packages required by a VPM package from the configured registries.
 *
 * @param vpmPackage VPM package whose UPM dependencies are collected.
 * @param param1 Options for resolving its UPM dependencies.
 * @param param1.upmRegistryUrls UPM registries to search, in order.
 * @returns The dependency packages found in the registries.
 * @throws If registry metadata or a package archive cannot be fetched or validated.
 */
export async function collectDependencyPackages(
  vpmPackage: VRChatPackage,
  { upmRegistryUrls }: { upmRegistryUrls: URL[] },
): Promise<VRChatPackage[]> {
  const packages: VRChatPackage[] = [];
  const resolved = new Set([
    `${vpmPackage.manifest.name}@${vpmPackage.manifest.version}`,
  ]);

  async function collect(packageToCollect: VRChatPackage): Promise<void> {
    const unresolvedDependencies: Record<string, string> = {};
    const vpmDependencies = { ...packageToCollect.manifest.vpmDependencies };

    for (const [name, range] of Object.entries(
      packageToCollect.manifest.dependencies ?? {},
    )) {
      const match = await findUpmMetadata(name, range);
      if (!match) {
        unresolvedDependencies[name] = range;
        continue;
      }

      const { metadata, version } = match;
      const key = `${name}@${version}`;
      vpmDependencies[name] = range;
      if (resolved.has(key)) continue;
      resolved.add(key);

      const unzipped = await downloadUpmDistribution(
        metadata.versions[version].dist,
      );
      if (!unzipped["package.json"]) {
        throw new Error(
          `UPM distribution for ${name}@${version} has no package.json.`,
        );
      }
      const upmManifest = UnityPackageManifestSchema.parse(
        JSON.parse(Buffer.from(unzipped["package.json"]).toString("utf8")),
      );
      const upmAuthor = upmManifest.author;
      const authorName =
        typeof upmAuthor === "string" ? upmAuthor : upmAuthor?.name;
      const authorEmail =
        typeof upmAuthor === "object" ? upmAuthor?.email : undefined;
      const missingValues = [
        !upmManifest.displayName && `displayName="${upmManifest.name}"`,
        !authorName && `author.name="${upmManifest.name}"`,
        !authorEmail && 'author.email="unknown@openvpm.invalid"',
      ].filter(Boolean);

      if (missingValues.length) {
        warning(
          `UPM package ${name}@${version} is missing ${missingValues.join(", ")}; using these fallback values.`,
        );
      }

      const manifest = VRChatPackageManifestSchema.parse({
        ...upmManifest,
        displayName: upmManifest.displayName || upmManifest.name,
        author: {
          ...(typeof upmAuthor === "object" && upmAuthor ? upmAuthor : {}),
          name: authorName || upmManifest.name,
          email: authorEmail || "unknown@openvpm.invalid",
        },
        url: metadata.versions[version].dist.tarball,
      });
      const dependencyPackage = { manifest, unzipped };

      packages.push(dependencyPackage);
      await collect(dependencyPackage);
    }

    packageToCollect.manifest = VRChatPackageManifestSchema.parse({
      ...packageToCollect.manifest,
      dependencies: Object.keys(unresolvedDependencies).length
        ? unresolvedDependencies
        : undefined,
      vpmDependencies: Object.keys(vpmDependencies).length
        ? vpmDependencies
        : undefined,
    });
  }

  async function findUpmMetadata(
    name: string,
    range: string,
  ): Promise<{ metadata: UnityPackageMetadata; version: string } | undefined> {
    for (const registryUrl of upmRegistryUrls) {
      const metadata = await fetchUpmMetadata(registryUrl, name);
      const version =
        metadata && maxSatisfying(Object.keys(metadata.versions), range);
      if (metadata && version) {
        return { metadata, version };
      }
    }

    return undefined;
  }

  await collect(vpmPackage);
  return packages;
}

async function fetchUpmMetadata(
  registryUrl: URL,
  packageName: string,
): Promise<UnityPackageMetadata | undefined> {
  const normalizedRegistryUrl = new URL(
    encodeURIComponent(packageName),
    registryUrl.href.endsWith("/")
      ? registryUrl
      : new URL(`${registryUrl.href}/`),
  );

  const response = await fetch(normalizedRegistryUrl);

  if (response.status === 404) {
    return undefined;
  }

  if (!response.ok) {
    throw new Error(
      `Failed to fetch UPM metadata for ${packageName} from ${normalizedRegistryUrl} (HTTP ${response.status}).`,
    );
  }

  return UnityPackageMetadataSchema.parse(await response.json());
}

async function downloadUpmDistribution(
  distribution: UnityPackageMetadata["versions"][string]["dist"],
): Promise<Unzipped> {
  const response = await fetch(distribution.tarball);
  if (!response.ok) {
    throw new Error(
      `Failed to download UPM distribution (HTTP ${response.status}).`,
    );
  }

  const bytes = Buffer.from(await response.arrayBuffer());
  const integrity = distribution.integrity?.match(
    /(?:^|\s)(sha512|sha384|sha256|sha1)-([A-Za-z0-9+/=]+)(?=\s|$)/,
  );

  if (distribution.integrity && !integrity) {
    throw new Error("Unsupported UPM distribution integrity.");
  }

  const algorithm = integrity?.[1] ?? "sha1";
  const expected = integrity?.[2] ?? distribution.shasum;
  if (!expected) {
    throw new Error("UPM distribution has no supported checksum.");
  }

  const actual = createHash(algorithm)
    .update(bytes)
    .digest(integrity ? "base64" : "hex");

  if (actual !== expected) {
    throw new Error("UPM distribution checksum mismatch.");
  }

  const unzipped: Unzipped = Object.create(null);

  for await (const entry of entries(bytes, { strict: true })) {
    const path = entry.path.replace(/^\.\//, "");
    const isDirectory = entry.type === "Directory";
    const relativePath = path.replace(/^package\//, "").replace(/\/$/, "");

    if (
      !path.startsWith("package/") ||
      path.includes("\\") ||
      path.includes("\0") ||
      (relativePath &&
        relativePath
          .split("/")
          .some((part) => !part || part === "." || part === "..")) ||
      (!isDirectory && entry.type !== "File" && entry.type !== "OldFile") ||
      (!isDirectory && Object.hasOwn(unzipped, relativePath))
    ) {
      throw new Error(
        `Unsupported UPM tarball entry: ${JSON.stringify(entry.path)}.`,
      );
    }

    if (!isDirectory) unzipped[relativePath] = Buffer.from(await entry.bytes());
  }

  return unzipped;
}

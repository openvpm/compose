import type { VRChatPackage } from "./build.ts";
import type { GitHubRepositoryInput } from "./inputs.ts";
import { readPackageManifestFromZip } from "./zip.ts";
import type { Octokit, RestEndpointMethodTypes } from "@octokit/rest";
import { unzipSync } from "fflate";
import { createWriteStream } from "node:fs";
import { readFile, mkdir, mkdtemp, rename, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, posix } from "node:path";
import { pipeline } from "node:stream/promises";

type GitHubReleaseAsset =
  RestEndpointMethodTypes["repos"]["listReleases"]["response"]["data"][number]["assets"][number];

/**
 * Collects packages from matching assets in published GitHub releases, including prereleases.
 *
 * @param param0 Options for collecting release packages.
 * @param param0.octokit GitHub REST API client.
 * @param param0.repository Repository to search and its asset filename glob.
 * @yields Each matching package with its manifest and unzipped files.
 * @throws If a release page or asset cannot be downloaded, or an asset is not a valid package ZIP.
 */
export async function* collectReleasePackages({
  octokit,
  repository,
}: {
  octokit: Octokit;
  repository: GitHubRepositoryInput;
}): AsyncGenerator<VRChatPackage> {
  const tempDirPath = await mkdtemp(join(tmpdir(), "openvpm-compose-"));

  try {
    const pages = octokit.paginate.iterator(octokit.rest.repos.listReleases, {
      owner: repository.owner,
      repo: repository.repository,
      per_page: 100,
    });

    for await (const { data: releases } of pages) {
      for (const release of releases) {
        if (release.draft) continue;

        for (const releaseAsset of release.assets) {
          if (
            releaseAsset.state !== "uploaded" ||
            !posix.matchesGlob(releaseAsset.name, repository.assetGlob)
          ) {
            continue;
          }

          const zipPath = join(tempDirPath, "package.zip");
          await downloadReleaseAsset({
            octokit,
            releaseAsset,
            outputPath: zipPath,
          });
          yield {
            manifest: await readPackageManifestFromZip(zipPath),
            unzipped: unzipSync(await readFile(zipPath)),
          };
        }
      }
    }
  } finally {
    await rm(tempDirPath, { recursive: true, force: true });
  }
}

async function downloadReleaseAsset({
  octokit,
  releaseAsset,
  outputPath,
}: {
  octokit: Octokit;
  releaseAsset: GitHubReleaseAsset;
  outputPath: string;
}) {
  const outputParentPath = dirname(outputPath);
  await mkdir(outputParentPath, { recursive: true });

  const tempParentPath = await mkdtemp(
    join(outputParentPath, ".openvpm-compose-"),
  );
  const tempPath = join(tempParentPath, "download.zip");

  try {
    const response = await octokit.request({
      method: "GET",
      url: releaseAsset.url,
      headers: { accept: "application/octet-stream" },
      request: { parseSuccessResponseBody: false },
    });

    const body: unknown = response.data;
    if (!(body instanceof ReadableStream)) {
      throw new Error(`Expected a download stream for ${releaseAsset.name}.`);
    }

    await pipeline(body, createWriteStream(tempPath));
    await rename(tempPath, outputPath);
  } finally {
    await rm(tempParentPath, { recursive: true, force: true });
  }
}

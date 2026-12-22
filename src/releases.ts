import { GitHubRepositoryInput } from "./inputs.ts";
import type { Octokit, RestEndpointMethodTypes } from "@octokit/rest";
import { createWriteStream } from "node:fs";
import { mkdir, mkdtemp, rename, rm } from "node:fs/promises";
import { dirname, join, posix } from "node:path";
import { pipeline } from "node:stream/promises";

export type GitHubReleaseAsset =
  RestEndpointMethodTypes["repos"]["listReleases"]["response"]["data"][number]["assets"][number];

/**
 * Lists matching assets from published GitHub releases, including prereleases.
 *
 * @param param0 Options for listing release assets.
 * @param param0.octokit GitHub REST API client.
 * @param param0.repositories Repositories to search and their asset filename globs.
 * @yields Each matching uploaded asset once, even when multiple globs match.
 * @throws If a page of releases cannot be retrieved.
 */
export async function* listReleaseAssets({
  octokit,
  repositories,
}: {
  octokit: Octokit;
  repositories: GitHubRepositoryInput[];
}) {
  const seenAssetUrls = new Set<string>();

  for (const { owner, repository, assetGlob } of repositories) {
    const pages = octokit.paginate.iterator(octokit.rest.repos.listReleases, {
      owner,
      repo: repository,
      per_page: 100,
    });

    for await (const { data: releases } of pages) {
      for (const release of releases) {
        if (release.draft) {
          continue;
        }

        for (const asset of release.assets) {
          if (
            asset.state === "uploaded" &&
            posix.matchesGlob(asset.name, assetGlob) &&
            !seenAssetUrls.has(asset.url)
          ) {
            seenAssetUrls.add(asset.url);
            yield asset;
          }
        }
      }
    }
  }
}

/**
 * Downloads a GitHub release asset to a local file.
 * An existing output file is replaced only after the download completes.
 *
 * @param param0 Options for downloading a release asset.
 * @param param0.octokit GitHub REST API client.
 * @param param0.releaseAsset Asset to download.
 * @param param0.outputPath Destination file path, including the filename.
 * @throws If the asset cannot be downloaded or the output file cannot be written.
 */
export async function downloadReleaseAsset({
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

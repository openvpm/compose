import { getInput, getMultilineInput } from "@actions/core";
import { resolve } from "node:path";

/** Resolved action inputs. */
export type Inputs = {
  /** Name of the VPM repository. */
  name: string;
  /** Unique identifier of the VPM repository. */
  id: string;
  /** Author of the VPM repository. */
  author: string;
  /** Description of the VPM repository. */
  description: string;
  /** GitHub repositories to download release ZIPs from. */
  githubRepositories: GitHubRepositoryInput[];
  /** GitHub token used to read releases and download assets. */
  githubToken: string;
  /** External UPM registry URLs in search order. */
  upmRegistries: string[];
  /** Public base URL for the VPM repository listing and package ZIPs. */
  baseUrl: string;
  /** Absolute path to the output directory. */
  outputPath: string;
};

/** A GitHub repository and the filename glob for its release assets. */
export type GitHubRepositoryInput = {
  /** GitHub account or organization that owns the repository. */
  owner: string;
  /** Name of the GitHub repository. */
  repository: string;
  /** Filename glob used to select release assets. */
  assetGlob: string;
};

/** Reads action inputs and resolves the output path against the current working directory. */
export function readInputs(): Inputs {
  return {
    name: getInputOrThrow("name"),
    id: getInputOrThrow("id"),
    author: getInputOrThrow("author"),
    description: getInput("description"),
    githubRepositories: getMultilineInput("github_repositories")
      .filter(Boolean)
      .map(parseGitHubRepositoryInput),
    githubToken: getInput("github_token"),
    upmRegistries: getMultilineInput("upm_registries")
      .filter(Boolean)
      .map((value) => requireHttpUrl(value, "upm-registries")),
    baseUrl: requireHttpUrl(getInputOrThrow("base_url"), "base-url"),
    outputPath: resolve(process.cwd(), getInputOrThrow("output_path")),
  };
}

function getInputOrThrow(name: string): string {
  const value = getInput(name);
  if (!value) {
    throw new Error(`${name} must not be empty.`);
  }
  return value;
}

function parseGitHubRepositoryInput(value: string): GitHubRepositoryInput {
  const separator = value.indexOf(":");
  const slug = separator === -1 ? value : value.slice(0, separator);
  const assetGlob = separator === -1 ? "*.zip" : value.slice(separator + 1);
  const match = /^([a-z\d-]+)\/([a-z\d_.-]+)$/i.exec(slug);

  if (!match || !assetGlob.trim()) {
    throw new Error(
      "github-repositories entries must use owner/repository or owner/repository:glob syntax.",
    );
  }

  const [, owner, repository] = match;
  return { owner, repository, assetGlob };
}

function requireHttpUrl(value: string, name: string): string {
  const url = URL.parse(value);
  if (url?.protocol !== "https:" && url?.protocol !== "http:") {
    throw new Error(`${name} must contain only absolute HTTP or HTTPS URLs.`);
  }
  return value;
}

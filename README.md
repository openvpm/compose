# OpenVPM Compose

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/logo-white.svg">
    <img src="docs/images/logo-black.svg" alt="OpenVPM Compose" width="320">
  </picture>
</p>

Build a VPM repository from packages published in GitHub Releases and their UPM dependencies.

## Usage

```yaml
steps:
  - uses: actions/checkout@v4

  - uses: openvpm/compose@v0.1.0
    with:
      name: Example Packages
      id: com.example.packages
      author: Example Author
      github-repositories: |
        example/package-a
        example/package-b:*-vpm.zip
      github-token: ${{ github.token }}
      upm-registries: |
        https://packages.example.com
      base-url: https://example.com/vpm/
      output-path: dist
```

`github-repositories` accepts one `owner/repository` or `owner/repository:glob` entry per line. The default asset filename glob is `*.zip`. Relative `output-path` values are resolved from the GitHub workspace.

The action includes matching assets from non-draft releases, including prereleases. It recursively collects UPM dependencies, searching registries in the order provided. The output directory contains `index.json` and package ZIPs under `packages/<name>/<version>.zip`.

When a UPM manifest lacks fields required by VPM, the action emits a warning and uses the package name for `displayName` or `author.name`, and `unknown@openvpm.invalid` for `author.email`.

## Inputs

| Input                 | Required | Description                                                                                       |
| --------------------- | -------- | ------------------------------------------------------------------------------------------------- |
| `name`                | Yes      | Name of the VPM repository.                                                                       |
| `id`                  | Yes      | Unique identifier of the VPM repository.                                                          |
| `author`              | Yes      | Author of the VPM repository.                                                                     |
| `description`         | No       | Description of the VPM repository.                                                                |
| `github-repositories` | No       | GitHub repositories to scan, one per line. Accepts `owner/repository` or `owner/repository:glob`. |
| `github-token`        | No       | GitHub token used to read releases and download assets.                                           |
| `upm-registries`      | No       | External UPM registry URLs, one per line, searched in the order provided.                         |
| `base-url`            | Yes      | Public base URL for the VPM repository listing and package ZIPs.                                  |
| `output-path`         | No       | Output directory. Defaults to `dist`; relative paths are resolved against the GitHub workspace.   |

## License

OpenVPM Compose is licensed under the MIT License. See [LICENSE](LICENSE).

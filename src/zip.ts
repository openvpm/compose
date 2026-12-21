import {
  VRChatPackageManifest,
  VRChatPackageManifestSchema,
} from "@openvpm/schemas";
import { BlobReader, TextReader, ZipReader, ZipWriter } from "@zip.js/zip.js";
import { openAsBlob, createWriteStream } from "node:fs";
import { mkdtemp, rename, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { Writable } from "node:stream";
import { finished } from "node:stream/promises";

const MANIFEST_FILENAME = "package.json";
const MAX_MANIFEST_BYTES = 1024 * 1024;

/**
 * Reads and validates the VPM package manifest at the root of a ZIP archive.
 *
 * @param path Path to the ZIP archive.
 * @returns The validated VPM package manifest.
 * @throws If the root package.json is missing, duplicated, unreadable, too large, or invalid.
 */
export async function readPackageManifestFromZip(
  path: string,
): Promise<VRChatPackageManifest> {
  const zipReader = new ZipReader(new BlobReader(await openAsBlob(path)));

  try {
    const entries = await zipReader.getEntries();
    const manifests = entries.filter(
      (entry) => entry.filename == MANIFEST_FILENAME,
    );
    const [entry] = manifests;

    if (manifests.length !== 1 || !entry || entry.directory) {
      throw new Error(
        `The ZIP must contain exactly one root ${MANIFEST_FILENAME}.`,
      );
    }

    if (entry.uncompressedSize > MAX_MANIFEST_BYTES) {
      throw new Error(
        `${MANIFEST_FILENAME} exceeds the ${MAX_MANIFEST_BYTES}-byte size limit.`,
      );
    }

    const textDecoder = new TextDecoder("utf-8", { fatal: true });

    let bytesRead = 0;
    let text = "";

    await entry.getData(
      new WritableStream<Uint8Array>({
        write(chunk) {
          bytesRead += chunk.byteLength;

          if (bytesRead > MAX_MANIFEST_BYTES) {
            throw new Error(
              `${MANIFEST_FILENAME} exceeds the ${MAX_MANIFEST_BYTES}-byte size limit.`,
            );
          }

          text += textDecoder.decode(chunk, { stream: true });
        },
      }),
      { checkCrc32: true },
    );

    return VRChatPackageManifestSchema.parse(
      JSON.parse(text + textDecoder.decode()),
    );
  } finally {
    await zipReader.close();
  }
}

/**
 * Updates the root VPM package manifest in a ZIP archive.
 *
 * @param path Path to the ZIP archive to update.
 * @param patch Top-level manifest fields to replace.
 * @returns The validated, updated VPM package manifest.
 * @throws If the original manifest cannot be read or validated, the updated manifest
 * exceeds the size limit or is invalid, or the ZIP cannot be rewritten.
 */
export async function writePackageManifestToZip(
  path: string,
  patch: Partial<VRChatPackageManifest>,
): Promise<VRChatPackageManifest> {
  const original = await readPackageManifestFromZip(path);
  const manifest = VRChatPackageManifestSchema.parse({
    ...original,
    ...patch,
  });

  const json = `${JSON.stringify(manifest, null, 2)}\n`;
  if (Buffer.byteLength(json, "utf-8") > MAX_MANIFEST_BYTES) {
    throw new Error(
      `${MANIFEST_FILENAME} exceeds the ${MAX_MANIFEST_BYTES}-byte size limit."`,
    );
  }

  const blobReader = new BlobReader(await openAsBlob(path));

  const tempParentPath = await mkdtemp(join(dirname(path), ".openvpm-compose"));
  const tempPath = join(tempParentPath, "package.zip");

  try {
    const output = createWriteStream(tempPath, { flags: "wx" });
    const outputFinished = finished(output);

    try {
      await Promise.all([
        outputFinished,
        (async () => {
          const zipWriter = new ZipWriter(Writable.toWeb(output));

          await zipWriter.appendZip(blobReader, {
            filter: (entry) => entry.filename !== MANIFEST_FILENAME,
          });
          await zipWriter.add(MANIFEST_FILENAME, new TextReader(json));
          await zipWriter.close();
        })(),
      ]);
    } finally {
      output.destroy();
      await outputFinished.catch(() => {});
    }

    await rename(tempPath, path);
    return manifest;
  } finally {
    await rm(tempParentPath, { recursive: true, force: true });
  }
}

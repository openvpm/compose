import {
  VRChatPackageManifest,
  VRChatPackageManifestSchema,
} from "@openvpm/schemas";
import { unzipSync } from "fflate";
import { readFile } from "node:fs/promises";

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
  let manifestCount = 0;
  const unzipped = unzipSync(await readFile(path), {
    filter: ({ name, originalSize }) => {
      if (name !== MANIFEST_FILENAME) return false;
      if (++manifestCount > 1) {
        throw new Error(
          `The ZIP must contain exactly one root ${MANIFEST_FILENAME}.`,
        );
      }
      if (originalSize > MAX_MANIFEST_BYTES) {
        throw new Error(
          `${MANIFEST_FILENAME} exceeds the ${MAX_MANIFEST_BYTES}-byte size limit.`,
        );
      }
      return true;
    },
  });
  const bytes = unzipped[MANIFEST_FILENAME];

  if (manifestCount !== 1 || !bytes) {
    throw new Error(
      `The ZIP must contain exactly one root ${MANIFEST_FILENAME}.`,
    );
  }

  return VRChatPackageManifestSchema.parse(
    JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)),
  );
}

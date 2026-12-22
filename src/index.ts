import { buildRepository } from "./build.ts";
import { readInputs } from "./inputs.ts";
import { setFailed } from "@actions/core";

async function main() {
  const inputs = readInputs();

  await buildRepository(inputs);
}

await main().catch((error: unknown) => {
  setFailed(error instanceof Error ? error.message : String(error));
});

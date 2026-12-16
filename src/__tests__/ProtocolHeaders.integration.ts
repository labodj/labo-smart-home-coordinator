import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import manifest from "../../vendor/lsh-protocol/shared/lsh_protocol_manifest.json";

// lsh-protocol independently compiles and decodes the reference vectors. This
// optional checkout test only needs to prove that we received the same bytes.
describe.each([
  ["lsh-core", process.env.LSH_CORE_ROOT],
  ["lsh-bridge", process.env.LSH_BRIDGE_ROOT],
] as const)("%s protocol contract", (name, override) => {
  const root = resolve(override || resolve(__dirname, "../../..", name));
  const headers = manifest.consumerArtifacts.filter(
    (item) => item.consumer === name && item.path.endsWith(".hpp"),
  );

  it.each(headers)("matches the reference bytes of $path", ({ path, sha256 }) => {
    const header = readFileSync(resolve(root, path.slice(name.length + 1)));
    expect(createHash("sha256").update(header).digest("hex")).toBe(sha256);
  });
});

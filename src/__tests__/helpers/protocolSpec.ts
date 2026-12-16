import { readFileSync } from "node:fs";
import { resolve } from "node:path";

type ProtocolSpec = {
  meta: { specRevision: number; wireProtocolMajor: number };
  keys: Record<string, string>;
  commands: Array<{
    name: string;
    value: number;
    tsName?: string;
  }>;
  clickTypes: Array<{ tsName: string; value: number }>;
  tsAliases?: Record<string, string>;
};

export const spec = JSON.parse(
  readFileSync(resolve(__dirname, "../../../vendor/lsh-protocol/shared/lsh_protocol.json"), "utf8"),
) as ProtocolSpec;
export type { ProtocolSpec };

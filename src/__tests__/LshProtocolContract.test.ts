import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { LshCodec } from "../LshCodec";
import {
  ClickType,
  LSH_PROTOCOL_KEYS,
  LSH_PROTOCOL_SPEC_REVISION,
  LSH_WIRE_PROTOCOL_MAJOR,
  LshProtocol,
} from "../types";

import { spec, type ProtocolSpec } from "./helpers/protocolSpec";

type GoldenPayloads = {
  payloads: Record<string, Record<string, unknown>>;
};

const GOLDEN_PATH = resolve(
  __dirname,
  "../../vendor/lsh-protocol/shared/lsh_protocol_golden_payloads.json",
);
const golden = JSON.parse(readFileSync(GOLDEN_PATH, "utf8")) as GoldenPayloads;

describe("vendored v3 wire vectors", () => {
  const { wireVectors } = JSON.parse(readFileSync(GOLDEN_PATH, "utf8")) as {
    wireVectors: Record<string, { payload: Record<string, unknown>; msgpack: string }>;
  };
  const codec = new LshCodec();
  it.each(Object.entries(wireVectors))("%s round-trips MQTT bytes and JSON", (_name, v) => {
    const raw = Buffer.from(v.msgpack, "hex");
    expect(codec.decode(raw, "msgpack")).toEqual(v.payload);
    expect(codec.encode(v.payload, "msgpack")).toEqual(raw);
    expect(codec.decode(JSON.stringify(v.payload), "json")).toEqual(v.payload);
  });
});

const tsCommandName = (command: ProtocolSpec["commands"][number]): string =>
  command.tsName ?? command.name;

describe("LSH protocol contract", () => {
  it("keeps generated TypeScript constants aligned with the shared spec", () => {
    expect(LSH_PROTOCOL_SPEC_REVISION).toBe(spec.meta.specRevision);
    expect(LSH_WIRE_PROTOCOL_MAJOR).toBe(spec.meta.wireProtocolMajor);
    expect(LSH_PROTOCOL_KEYS).toEqual({
      PAYLOAD: spec.keys.KEY_PAYLOAD,
      PROTOCOL_MAJOR: spec.keys.KEY_PROTOCOL_MAJOR,
      NAME: spec.keys.KEY_NAME,
      ACTUATORS_ARRAY: spec.keys.KEY_ACTUATORS_ARRAY,
      BUTTONS_ARRAY: spec.keys.KEY_BUTTONS_ARRAY,
      CORRELATION_ID: spec.keys.KEY_CORRELATION_ID,
      ID: spec.keys.KEY_ID,
      STATE: spec.keys.KEY_STATE,
      TYPE: spec.keys.KEY_TYPE,
    });

    for (const command of spec.commands) {
      expect(LshProtocol[tsCommandName(command) as keyof typeof LshProtocol]).toBe(command.value);
    }

    const renamedCommands = spec.commands.filter(
      (command) => command.tsName && command.tsName !== command.name,
    );
    for (const command of renamedCommands) {
      expect((LshProtocol as Record<string, unknown>)[command.name]).toBeUndefined();
    }

    for (const clickType of spec.clickTypes) {
      expect(ClickType[clickType.tsName as keyof typeof ClickType]).toBe(clickType.value);
    }

    for (const [alias, target] of Object.entries(spec.tsAliases ?? {})) {
      expect(LshProtocol[alias as keyof typeof LshProtocol]).toBe(
        LshProtocol[
          tsCommandName(
            spec.commands.find((command) => command.name === target)!,
          ) as keyof typeof LshProtocol
        ],
      );
    }
  });

  it("round-trips all golden payloads via JSON and MsgPack codecs", () => {
    const codec = new LshCodec();

    for (const payload of Object.values(golden.payloads)) {
      expect(codec.decode(codec.encode(payload, "json"), "json")).toEqual(payload);

      const encoded = codec.encode(payload, "msgpack");
      expect(Buffer.isBuffer(encoded)).toBe(true);
      expect(codec.decode(encoded, "msgpack")).toEqual(payload);
    }
  });
});

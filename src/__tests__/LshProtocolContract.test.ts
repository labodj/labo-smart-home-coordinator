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

type ProtocolSpec = {
  meta: { specRevision: number; wireProtocolMajor: number };
  keys: Record<string, string>;
  commands: Array<{ name: string; value: number }>;
  clickTypes: Array<{ tsName: string; value: number }>;
};

type GoldenPayloads = {
  wireVectors: Record<string, { payload: Record<string, unknown>; msgpack: string }>;
  payloads: Record<string, Record<string, unknown>>;
};

const shared = resolve(__dirname, "../../vendor/lsh-protocol/shared");
const spec = JSON.parse(readFileSync(resolve(shared, "lsh_protocol.json"), "utf8")) as ProtocolSpec;
const golden = JSON.parse(
  readFileSync(resolve(shared, "lsh_protocol_golden_payloads.json"), "utf8"),
) as GoldenPayloads;

describe("vendored v3 wire vectors", () => {
  const { wireVectors } = golden;
  const codec = new LshCodec();
  it.each(Object.entries(wireVectors))("%s round-trips MQTT bytes and JSON", (_name, v) => {
    const raw = Buffer.from(v.msgpack, "hex");
    expect(codec.decode(raw, "msgpack")).toEqual(v.payload);
    expect(codec.encode(v.payload, "msgpack")).toEqual(raw);
    expect(codec.decode(JSON.stringify(v.payload), "json")).toEqual(v.payload);
  });
});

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

    const names = Object.keys(LshProtocol).filter((key) => Number.isNaN(Number(key)));
    expect(names.sort()).toEqual(spec.commands.map(({ name }) => name).sort());
    for (const { name, value } of spec.commands) {
      expect(LshProtocol[name as keyof typeof LshProtocol]).toBe(value);
      expect(LshProtocol[value]).toBe(name);
    }

    for (const clickType of spec.clickTypes) {
      expect(ClickType[clickType.tsName as keyof typeof ClickType]).toBe(clickType.value);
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

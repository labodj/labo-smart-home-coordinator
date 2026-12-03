import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { spec, type ProtocolSpec } from "./helpers/protocolSpec";

const CORE_WORKSPACE_ROOT = resolve(
  process.env.LSH_CORE_ROOT || resolve(__dirname, "../../../lsh-core"),
);
const BRIDGE_WORKSPACE_ROOT = resolve(
  process.env.LSH_BRIDGE_ROOT || resolve(__dirname, "../../../lsh-bridge"),
);
const CORE_PROTOCOL_PATH = resolve(CORE_WORKSPACE_ROOT, "src/communication/constants/protocol.hpp");
const CORE_STATIC_PAYLOADS_PATH = resolve(
  CORE_WORKSPACE_ROOT,
  "src/communication/constants/static_payloads.hpp",
);
const CORE_TRANSPORT_PATH = resolve(
  CORE_WORKSPACE_ROOT,
  "src/communication/constants/transport.hpp",
);
const BRIDGE_PROTOCOL_PATH = resolve(
  BRIDGE_WORKSPACE_ROOT,
  "src/constants/communication_protocol.hpp",
);
const BRIDGE_STATIC_PAYLOADS_PATH = resolve(BRIDGE_WORKSPACE_ROOT, "src/constants/payloads.hpp");
const BRIDGE_TRANSPORT_PATH = resolve(BRIDGE_WORKSPACE_ROOT, "src/constants/transport.hpp");

const MSGPACK_FRAME_END = 0xc0;
const MSGPACK_FRAME_ESCAPE = 0xdb;
const MSGPACK_FRAME_ESCAPED_END = 0xdc;
const MSGPACK_FRAME_ESCAPED_ESCAPE = 0xdd;

const toJsonRawByteLiteral = (value: number): string =>
  Array.from(JSON.stringify({ p: value }))
    .map((char) => (char === "\n" ? "'\\n'" : `'${char}'`))
    .join(", ");

const toJsonSerialByteLiteral = (value: number): string =>
  Array.from(JSON.stringify({ p: value }) + "\n")
    .map((char) => (char === "\n" ? "'\\n'" : `'${char}'`))
    .join(", ");

const toMsgPackRawBytes = (value: number): number[] =>
  value <= 0x7f ? [0x81, 0xa1, 0x70, value] : [0x81, 0xa1, 0x70, 0xcc, value];

const frameMsgPackSerialBytes = (payload: number[]): number[] => {
  const framed = [MSGPACK_FRAME_END];

  for (const byte of payload) {
    if (byte === MSGPACK_FRAME_END) {
      framed.push(MSGPACK_FRAME_ESCAPE, MSGPACK_FRAME_ESCAPED_END);
      continue;
    }

    if (byte === MSGPACK_FRAME_ESCAPE) {
      framed.push(MSGPACK_FRAME_ESCAPE, MSGPACK_FRAME_ESCAPED_ESCAPE);
      continue;
    }

    framed.push(byte);
  }

  framed.push(MSGPACK_FRAME_END);
  return framed;
};

const toMsgPackByteLiteral = (payload: number[]): string =>
  payload.map((byte) => `0x${byte.toString(16).toUpperCase().padStart(2, "0")}`).join(", ");

const escapeRegExp = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const transportConstantPattern = (name: string, value: number): RegExp =>
  new RegExp(`\\b${escapeRegExp(name)}\\s*=\\s*0x${value.toString(16).toUpperCase()}U\\b`);

const cppCommandName = (command: ProtocolSpec["commands"][number]): string =>
  command.cppName ?? command.name;

const payloadSymbolName = (payload: ProtocolSpec["staticPayloads"][number]): string =>
  payload.symbolName ?? payload.name;

const payloadCppName = (payload: ProtocolSpec["staticPayloads"][number]): string =>
  payload.cppName ?? payload.name;

describe("C++ protocol headers", () => {
  it("keeps generated C++ protocol headers aligned with the shared spec", () => {
    const coreHeader = readFileSync(CORE_PROTOCOL_PATH, "utf8");
    const bridgeHeader = readFileSync(BRIDGE_PROTOCOL_PATH, "utf8");

    for (const header of [coreHeader, bridgeHeader]) {
      expect(header).toContain(`SPEC_REVISION = ${spec.meta.specRevision}U`);
      expect(header).toContain(`WIRE_PROTOCOL_MAJOR = ${spec.meta.wireProtocolMajor}U`);

      for (const [keyName, keyValue] of Object.entries(spec.keys)) {
        expect(header).toMatch(
          new RegExp(`\\b${escapeRegExp(keyName)}(?:\\[\\])?\\s*=\\s*"${escapeRegExp(keyValue)}"`),
        );
      }

      for (const command of spec.commands) {
        expect(header).toMatch(
          new RegExp(`\\b${escapeRegExp(cppCommandName(command))}\\s*=\\s*${command.value}\\b`),
        );
      }
    }
  });

  it("keeps generated static payload headers aligned with the shared spec", () => {
    const headersByTarget = {
      core: readFileSync(CORE_STATIC_PAYLOADS_PATH, "utf8"),
      bridge: readFileSync(BRIDGE_STATIC_PAYLOADS_PATH, "utf8"),
    };
    const commandsByName = new Map(spec.commands.map((command) => [command.name, command.value]));

    for (const payload of spec.staticPayloads) {
      const commandValue = commandsByName.get(payload.command);
      expect(commandValue).toBeDefined();

      const symbol = payloadSymbolName(payload);
      const enumName = payloadCppName(payload);

      for (const target of payload.targets) {
        const header = headersByTarget[target];
        expect(header).toMatch(new RegExp(`\\b${escapeRegExp(enumName)}\\b`));
        expect(header).toContain(
          `JSON_RAW_${symbol}_BYTES = {${toJsonRawByteLiteral(commandValue!)}}`,
        );
        expect(header).toContain(
          `JSON_SERIAL_${symbol}_BYTES = {${toJsonSerialByteLiteral(commandValue!)}}`,
        );
        expect(header).toContain(
          `MSGPACK_RAW_${symbol}_BYTES = {${toMsgPackByteLiteral(toMsgPackRawBytes(commandValue!))}}`,
        );
        expect(header).toContain(
          `MSGPACK_SERIAL_${symbol}_BYTES = {${toMsgPackByteLiteral(frameMsgPackSerialBytes(toMsgPackRawBytes(commandValue!)))}}`,
        );
      }

      const unsupportedTargets = (["core", "bridge"] as const).filter(
        (candidate) => !payload.targets.includes(candidate),
      );
      for (const target of unsupportedTargets) {
        const header = headersByTarget[target];
        expect(header).not.toMatch(new RegExp(`\\b${escapeRegExp(enumName)}\\b`));
        expect(header).not.toContain(`JSON_RAW_${symbol}_BYTES`);
        expect(header).not.toContain(`JSON_SERIAL_${symbol}_BYTES`);
        expect(header).not.toContain(`MSGPACK_RAW_${symbol}_BYTES`);
        expect(header).not.toContain(`MSGPACK_SERIAL_${symbol}_BYTES`);
      }
    }
  });

  it("keeps generated transport headers aligned with MsgPack framing constants", () => {
    const transportHeaders = [
      readFileSync(CORE_TRANSPORT_PATH, "utf8"),
      readFileSync(BRIDGE_TRANSPORT_PATH, "utf8"),
    ];

    for (const header of transportHeaders) {
      expect(header).toMatch(transportConstantPattern("MSGPACK_FRAME_END", MSGPACK_FRAME_END));
      expect(header).toMatch(
        transportConstantPattern("MSGPACK_FRAME_ESCAPE", MSGPACK_FRAME_ESCAPE),
      );
      expect(header).toMatch(
        transportConstantPattern("MSGPACK_FRAME_ESCAPED_END", MSGPACK_FRAME_ESCAPED_END),
      );
      expect(header).toMatch(
        transportConstantPattern("MSGPACK_FRAME_ESCAPED_ESCAPE", MSGPACK_FRAME_ESCAPED_ESCAPE),
      );
    }
  });
});

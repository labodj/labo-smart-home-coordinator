/**
 * @file Shared pure helpers for `LshLogicService`.
 * The service is intentionally stateful, but a few operations are mechanical:
 * topic parsing, click key building, `ServiceResult` merging and small type
 * guards. Keeping those helpers here makes the main service easier to scan
 * without hiding any business logic.
 */

import { Output } from "./types";
import type {
  AnyBridgeTopicPayload,
  BridgeDiagnosticPayload,
  ClickType,
  HomieLifecycleState,
  MqttMessage,
  ServiceResult,
} from "./types";

/**
 * Bit masks used to unpack the compact actuator-state byte array sent by the
 * firmware. Index 0 matches bit 0, index 7 matches bit 7.
 */
export const BIT_MASK_8 = [0x01, 0x02, 0x04, 0x08, 0x10, 0x20, 0x40, 0x80] as const;

/**
 * Parsed representation of a device-scoped MQTT topic.
 * `suffix` always starts with `/`, for example `/state` or `/bridge`.
 */
export type DeviceScopedTopic = {
  deviceName: string;
  suffix: string;
};

/**
 * Builds the stable slot key used for click transaction tracking before the
 * correlation id is known.
 */
export function buildClickSlotKey(
  deviceName: string,
  buttonId: number,
  clickType: ClickType,
): string {
  return `${deviceName}.${buttonId}.${clickType}`;
}

/**
 * Builds the fully qualified click transaction key including correlation id.
 */
export function buildClickCorrelationKey(
  deviceName: string,
  buttonId: number,
  clickType: ClickType,
  correlationId: number,
): string {
  return `${buildClickSlotKey(deviceName, buttonId, clickType)}.${correlationId}`;
}

/**
 * Returns true when an MQTT payload is one of the Homie v5 lifecycle states.
 * Invalid values are ignored before they can mutate reachability state.
 */
export function isHomieLifecycleState(value: string): value is HomieLifecycleState {
  return (
    value === "init" ||
    value === "ready" ||
    value === "disconnected" ||
    value === "lost" ||
    value === "sleeping"
  );
}

/**
 * Returns true for Homie lifecycle states that are informative only and should
 * not be treated as online or offline transitions.
 */
export function isDiagnosticOnlyHomieState(
  homieState: HomieLifecycleState,
): homieState is "init" | "sleeping" {
  return homieState === "init" || homieState === "sleeping";
}

/**
 * Narrows a validated bridge payload to the diagnostic-only envelope.
 */
export function isBridgeDiagnosticPayload(
  payload: AnyBridgeTopicPayload,
): payload is BridgeDiagnosticPayload {
  return (
    typeof payload === "object" &&
    payload !== null &&
    "event" in payload &&
    payload.event === "diagnostic" &&
    "kind" in payload &&
    typeof payload.kind === "string"
  );
}

/**
 * Creates an empty `ServiceResult` with the exact shape expected by the rest
 * of the node. Centralizing it keeps every early return consistent.
 */
export function createEmptyServiceResult(): ServiceResult {
  return {
    messages: {},
    logs: [],
    warnings: [],
    errors: [],
    stateChanged: false,
    registryChanged: false,
  };
}

function mergeOutputSlot<T>(
  before: T | T[] | undefined,
  after: T | T[] | undefined,
): T | T[] | undefined {
  if (before === undefined) return after;
  if (after === undefined) return before;
  return [
    ...(Array.isArray(before) ? before : [before]),
    ...(Array.isArray(after) ? after : [after]),
  ];
}

/** Preserve publication order and propagate nested warnings and scheduling hints. */
export function mergeServiceResults(target: ServiceResult, source: ServiceResult): void {
  for (const slot of [Output.Lsh, Output.OtherActors, Output.Alerts, Output.Debug] as const) {
    target.messages[slot] = mergeOutputSlot(target.messages[slot], source.messages[slot]);
  }
  target.messages[Output.Configuration] = mergeOutputSlot(
    target.messages[Output.Configuration],
    source.messages[Output.Configuration],
  );
  target.logs.push(...source.logs);
  target.warnings.push(...source.warnings);
  target.errors.push(...source.errors);
  target.stateChanged = target.stateChanged || source.stateChanged;
  target.registryChanged = Boolean(target.registryChanged || source.registryChanged);
  if (source.staggerLshMessages) {
    target.staggerLshMessages = true;
  }
}

/**
 * Parses topics shaped like `<basePath><deviceName>/<suffix>`.
 * Returns `null` when the topic does not contain a device segment followed by
 * another `/`.
 */
export function parseDeviceScopedTopic(topic: string, basePath: string): DeviceScopedTopic | null {
  const baseLen = basePath.length;
  const slashIndex = topic.indexOf("/", baseLen);
  if (slashIndex === -1 || slashIndex === baseLen) {
    return null;
  }

  return {
    deviceName: topic.substring(baseLen, slashIndex),
    suffix: topic.substring(slashIndex),
  };
}

type Commands = MqttMessage | MqttMessage[];

// Adapters expect a single command as an object, even if it arrived in a batch.
function orderedCommands(first: Commands | undefined, last: Commands | undefined) {
  const commands = mergeOutputSlot(first, last);
  return Array.isArray(commands) && commands.length === 1 ? commands[0] : commands;
}

export function appendLshMessages(result: ServiceResult, messages: Commands): void {
  result.messages[Output.Lsh] = orderedCommands(result.messages[Output.Lsh], messages);
}

/** Recovery commands must precede the traffic already queued by the watchdog. */
export function prependLshMessages(result: ServiceResult, messages: Commands): void {
  result.messages[Output.Lsh] = orderedCommands(messages, result.messages[Output.Lsh]);
}

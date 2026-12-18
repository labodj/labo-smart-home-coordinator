import type { Actor, DeviceState } from "./types";

// DEVICE_DETAILS determines bit order. IDs can be sparse or out of order.
const tailMask = (count: number): number => (count % 8 ? (1 << (count % 8)) - 1 : 0xff);

export function decodeActuatorStates(
  bytes: readonly number[],
  count: number | undefined,
): { states: boolean[] } | { error: string } {
  // The host may supply its own validators. Reject a missing array even before
  // DEVICE_DETAILS arrives, so a damaged message cannot create a partial device.
  if (!Array.isArray(bytes)) return { error: "missing packed actuator state array." };
  if (count === undefined) return { states: [] };
  const expected = Math.ceil(count / 8);
  if (bytes.length !== expected) {
    return {
      error: `expected ${expected} bytes for ${count} actuators, received ${bytes.length}.`,
    };
  }
  if (expected && (bytes[expected - 1] & ~tailMask(count)) !== 0) {
    return { error: `unused tail bits must be zero for ${count} actuators.` };
  }
  const states = new Array<boolean>(count);
  for (let i = 0; i < count; i++) {
    states[i] = (bytes[i >> 3] & (1 << (i & 7))) !== 0;
  }
  return { states };
}

/** Preserve every untargeted output. Only an all-actuator command can safely
 * replace a missing snapshot. The registry changes when the Core replies. */
export function requestedActuatorStates(
  actor: Actor,
  device: Pick<
    DeviceState,
    "actuatorsIDs" | "actuatorStates" | "actuatorIndexes" | "lastStateTime"
  >,
  on: boolean,
): number[] | undefined {
  if (actor.actuators !== "all" && device.lastStateTime === 0) return undefined;
  const count = device.actuatorsIDs.length;
  const bytes = new Array<number>(Math.ceil(count / 8)).fill(0);
  if (actor.actuators === "all") {
    if (on && bytes.length) {
      bytes.fill(0xff);
      bytes[bytes.length - 1] = tailMask(count);
    }
    return bytes;
  }
  for (let i = 0; i < count; i++) {
    if (device.actuatorStates[i]) bytes[i >> 3] |= 1 << (i & 7);
  }
  for (const id of actor.actuators) {
    const index = device.actuatorIndexes[id];
    if (index === undefined) continue;
    const mask = 1 << (index & 7);
    if (on) bytes[index >> 3] |= mask;
    else bytes[index >> 3] &= ~mask;
  }
  return bytes;
}

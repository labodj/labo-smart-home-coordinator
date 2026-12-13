import { ClickType, type Actor, type DeviceEntry, type DeviceState } from "./types";
import { normalizeActors } from "./utils";

/** The failover scope determines which negative acknowledgement reaches the sender. */
export class ClickValidationError extends Error {
  constructor(
    public readonly reason: string,
    public readonly failoverType: "general" | "click",
  ) {
    super(reason);
    this.name = "ClickValidationError";
  }
}

export function selectClickActors(
  deviceConfig: DeviceEntry | undefined,
  buttonId: number,
  clickType: ClickType,
): { actors: Actor[]; otherActors: string[] } {
  const clickTypeKey = clickType === ClickType.Long ? "longClickButtons" : "superLongClickButtons";
  const buttonConfig = deviceConfig?.[clickTypeKey]?.find((btn) => btn.id === buttonId);

  if (!buttonConfig)
    throw new ClickValidationError("No action configured for this button.", "click");

  const normalizedActors = normalizeActors(buttonConfig.actors ?? []);
  const { otherActors = [] } = buttonConfig;
  if (normalizedActors.length === 0 && otherActors.length === 0)
    throw new ClickValidationError("Action configured with no targets.", "click");

  return { actors: normalizedActors, otherActors };
}

// Recheck on confirmation. Device state may change after the initial ACK.
export function validateClickActor(
  actor: Actor,
  clickType: ClickType,
  device: DeviceState | undefined,
): void {
  if (!device) {
    throw new ClickValidationError(
      `Target actor '${actor.name}' is unknown to the registry.`,
      "click",
    );
  }

  if (!device.bridgeConnected) {
    throw new ClickValidationError(`Target actor '${actor.name}' bridge is offline.`, "click");
  }

  if (!device.connected) {
    throw new ClickValidationError(
      `Target actor '${actor.name}' controller is offline or not responding.`,
      "click",
    );
  }

  if (device.isStale) {
    throw new ClickValidationError(
      `Target actor '${actor.name}' is stale after a timed-out ping.`,
      "click",
    );
  }

  if (!device.isHealthy) {
    throw new ClickValidationError(`Target actor '${actor.name}' is unhealthy.`, "click");
  }

  if (device.lastDetailsTime === 0) {
    throw new ClickValidationError(
      `Target actor '${actor.name}' has unknown device details.`,
      "click",
    );
  }

  // Keep distributed click handling intentionally simple: if the action needs
  // an authoritative local state snapshot, reject it before sending ACK rather
  // than trying to recover mid-transaction.
  if ((clickType === ClickType.Long || !actor.allActuators) && device.lastStateTime === 0) {
    throw new ClickValidationError(
      `Target actor '${actor.name}' has no authoritative actuator state yet.`,
      "click",
    );
  }

  if (device.actuatorsIDs.length === 0) {
    throw new ClickValidationError(`Target actor '${actor.name}' has no actuators.`, "click");
  }

  if (actor.allActuators) {
    return;
  }

  if (actor.actuators.length === 0) {
    throw new ClickValidationError(
      `Target actor '${actor.name}' has no actuator IDs configured.`,
      "click",
    );
  }

  const invalidActuatorIds = actor.actuators.filter(
    (actuatorId) => device.actuatorIndexes[actuatorId] === undefined,
  );
  if (invalidActuatorIds.length > 0) {
    throw new ClickValidationError(
      `Target actor '${actor.name}' references unknown actuator ID(s): ${invalidActuatorIds.join(", ")}.`,
      "click",
    );
  }
}

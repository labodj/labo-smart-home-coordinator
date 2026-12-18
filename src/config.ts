/**
 * @file Default coordinator options and configuration normalization.
 *
 * All user-provided runtime options pass through this module before the
 * coordinator starts. Centralizing the checks keeps adapters small and prevents
 * invalid topic bases from leaking into subscription generation or topic
 * parsing.
 */
import type { CoordinatorOptions, CoordinatorSubscriptionQosPolicy, MqttQoS } from "./types";
import { toMilliseconds } from "./utils";

export type CoordinatorOptionsInput = Omit<Partial<CoordinatorOptions>, "subscriptionQos"> & {
  subscriptionQos?: Partial<CoordinatorSubscriptionQosPolicy>;
};

/**
 * Numeric option keys that share positive-number validation.
 */
type NumericConfigKey =
  | "clickTimeout"
  | "clickCleanupInterval"
  | "watchdogInterval"
  | "interrogateThreshold"
  | "pingTimeout"
  | "initialStateTimeout";

type SubscriptionQosKey = keyof CoordinatorSubscriptionQosPolicy;

// Allow retained snapshots to arrive before asking for a BOOT replay.
export const STARTUP_BOOT_DELAY_MS = 500;
// Node.js replaces an out-of-range timer delay with 1 ms.
const MAX_TIMER_MS = 2_147_483_647;

export const MQTT_TOPIC_MAX_BYTES = 65_535;
const MQTT_WILDCARD_PATTERN = /[+#]/;

/**
 * Defaults matching the public LSH MQTT subscription profile.
 */
export const DEFAULT_COORDINATOR_SUBSCRIPTION_QOS: CoordinatorSubscriptionQosPolicy = {
  conf: 2,
  state: 2,
  events: 2,
  bridge: 2,
  homieState: 1,
};

/**
 * Conservative defaults matching the public LSH MQTT profile.
 */
export const DEFAULT_COORDINATOR_OPTIONS: CoordinatorOptions = {
  homieBasePath: "homie/5/",
  lshBasePath: "LSH/",
  serviceTopic: "LSH/Node-RED/SRV",
  protocol: "json",
  subscriptionQos: { ...DEFAULT_COORDINATOR_SUBSCRIPTION_QOS },
  otherDevicesPrefix: "other_devices",
  clickTimeout: 2,
  clickCleanupInterval: 30,
  watchdogInterval: 60,
  interrogateThreshold: 120,
  pingTimeout: 3,
  initialStateTimeout: 2,
};

/**
 * Trims and validates a required string option.
 */
const normalizeRequiredString = (value: string, fieldName: string): string => {
  if (typeof value !== "string") throw new Error(`${fieldName} must be a string.`);
  const normalized = value.trim();
  if (normalized.length === 0) {
    throw new Error(`${fieldName} cannot be empty.`);
  }
  return normalized;
};

/**
 * Validates a concrete MQTT topic or base path.
 *
 * The coordinator generates exact subscriptions internally. Accepting wildcards
 * in these base settings would make generated subscriptions and reverse parsing
 * ambiguous, so wildcards are rejected at the configuration boundary.
 */
export const validateConcreteTopic = (
  value: string,
  fieldName: string,
  { requireTrailingSlash }: { requireTrailingSlash: boolean },
): string => {
  const normalized = normalizeRequiredString(value, fieldName);

  if ([...normalized].some((char) => char < " ")) {
    throw new Error(`${fieldName} must not contain control characters.`);
  }
  if (Buffer.byteLength(normalized, "utf8") > MQTT_TOPIC_MAX_BYTES) {
    throw new Error(`${fieldName} exceeds the MQTT UTF-8 byte limit.`);
  }
  if (MQTT_WILDCARD_PATTERN.test(normalized)) {
    throw new Error(`${fieldName} must not contain MQTT wildcards ('+' or '#').`);
  }

  if (requireTrailingSlash && !normalized.endsWith("/")) {
    throw new Error(`${fieldName} must end with '/'.`);
  }

  if (!requireTrailingSlash && normalized.endsWith("/")) {
    throw new Error(`${fieldName} must not end with '/'.`);
  }

  const topicBody = requireTrailingSlash ? normalized.slice(0, -1) : normalized;
  if (topicBody.length === 0) {
    throw new Error(`${fieldName} must contain at least one non-empty topic segment.`);
  }

  // Empty segments make generated topics ambiguous (`LSH//state`) and are hard
  // to spot in broker logs, so reject them at configuration time.
  const segments = topicBody.split("/");
  if (segments.some((segment) => segment.length === 0)) {
    throw new Error(`${fieldName} must not contain empty MQTT topic segments.`);
  }

  return normalized;
};

/**
 * Validates an MQTT base path that must be safe for string concatenation.
 */
const validateTopicBase = (value: string, fieldName: string): string => {
  return validateConcreteTopic(value, fieldName, { requireTrailingSlash: true });
};

export const HOMIE_ID = /^[a-z0-9-]+$/;

type CoordinatorPaths = Pick<CoordinatorOptions, "homieBasePath" | "lshBasePath" | "serviceTopic">;

/** Direct subscription builders and the running service must use the same paths. */
export function normalizeTopicPaths(options: Partial<CoordinatorPaths>): CoordinatorPaths {
  const {
    homieBasePath = DEFAULT_COORDINATOR_OPTIONS.homieBasePath,
    lshBasePath = DEFAULT_COORDINATOR_OPTIONS.lshBasePath,
    serviceTopic = DEFAULT_COORDINATOR_OPTIONS.serviceTopic,
  } = options;
  const homie = validateTopicBase(homieBasePath, "Homie Base Path");
  if (!/^[a-z0-9-]+\/5\/$/.test(homie)) {
    throw new Error("Homie Base Path must have a single Homie 5 domain, for example homie/5/.");
  }
  return {
    homieBasePath: homie,
    lshBasePath: validateTopicBase(lshBasePath, "LSH Base Path"),
    serviceTopic: validateConcreteTopic(serviceTopic, "Service Topic", {
      requireTrailingSlash: false,
    }),
  };
}

/** Optional publications belong to the standalone MQTT adapter. */
export function normalizeOutputTopics(options: {
  otherActorsTopic?: string;
  alertsTopic?: string;
}) {
  const topics: typeof options = {};
  for (const field of ["otherActorsTopic", "alertsTopic"] as const) {
    if (options[field] !== undefined) {
      topics[field] = validateConcreteTopic(options[field], field, { requireTrailingSlash: false });
    }
  }
  return topics;
}

/**
 * Normalizes a numeric option and rejects non-positive values.
 */
export const normalizePositiveNumber = (value: unknown, fieldName: string): number => {
  // Node-RED saves seconds as text. Never coerce true or [1] to a valid timeout.
  let normalized = typeof value === "number" ? value : NaN;
  if (typeof value === "string") {
    const raw = value.trim();
    const duration = /^(\d+(?:\.\d+)?)(ms|s|m|h)$/.exec(raw);
    normalized = Number(duration?.[1] ?? raw);
    const unit = duration?.[2];
    if (unit === "ms") normalized /= 1000;
    if (unit === "m") normalized *= 60;
    if (unit === "h") normalized *= 3600;
  }
  if (!Number.isFinite(toMilliseconds(normalized)) || normalized <= 0) {
    throw new Error(`${fieldName} must be a positive number.`);
  }
  return normalized;
};

/**
 * Normalizes one MQTT QoS value.
 */
const normalizeMqttQos = (value: unknown, fieldName: string): MqttQoS => {
  if (value === 0 || value === 1 || value === 2) {
    return value;
  }

  throw new Error(`${fieldName} must be 0, 1 or 2.`);
};

/**
 * Normalizes the payload protocol selected for LSH MQTT topics.
 */
const normalizeProtocol = (value: unknown): CoordinatorOptions["protocol"] => {
  if (value === "json" || value === "msgpack") {
    return value;
  }

  throw new Error("Protocol must be json or msgpack.");
};

/**
 * Normalizes the coordinator subscription QoS policy.
 */
export const normalizeCoordinatorSubscriptionQos = (
  policy: Partial<CoordinatorSubscriptionQosPolicy> = {},
): CoordinatorSubscriptionQosPolicy => {
  const labels: Record<SubscriptionQosKey, string> = {
    conf: "Configuration Subscription QoS",
    state: "State Subscription QoS",
    events: "Events Subscription QoS",
    bridge: "Bridge Subscription QoS",
    homieState: "Homie State Subscription QoS",
  };

  if (!policy || typeof policy !== "object" || Array.isArray(policy)) {
    throw new Error("Subscription QoS must be an object.");
  }
  const qos = { ...DEFAULT_COORDINATOR_SUBSCRIPTION_QOS };
  for (const key of Object.keys(policy) as SubscriptionQosKey[]) {
    if (!Object.hasOwn(labels, key)) {
      throw new Error(`Unknown subscription QoS policy key '${key}'.`);
    }
    const value = policy[key];
    if (value !== undefined) qos[key] = normalizeMqttQos(value, labels[key]);
  }
  return qos;
};

/**
 * Normalizes and validates static coordinator options.
 *
 * The coordinator deliberately rejects wildcard topic configuration at this
 * boundary. It owns the generated subscription set, so accepting wildcards here
 * would make recovery and topic parsing ambiguous.
 */
export const normalizeCoordinatorOptions = (
  options: CoordinatorOptionsInput = {},
): CoordinatorOptions => {
  // Copy only runtime fields. CLI options can also contain connection credentials.
  const {
    protocol = DEFAULT_COORDINATOR_OPTIONS.protocol,
    otherDevicesPrefix = DEFAULT_COORDINATOR_OPTIONS.otherDevicesPrefix,
    subscriptionQos,
  } = options;

  const normalizedConfig: CoordinatorOptions = {
    ...DEFAULT_COORDINATOR_OPTIONS,
    ...normalizeTopicPaths(options),
    subscriptionQos: normalizeCoordinatorSubscriptionQos(subscriptionQos),
    protocol: normalizeProtocol(protocol),
    otherDevicesPrefix: normalizeRequiredString(otherDevicesPrefix, "External State Prefix"),
  };

  const numericFields: Record<NumericConfigKey, string> = {
    clickTimeout: "Click Confirm Timeout",
    clickCleanupInterval: "Click Cleanup",
    watchdogInterval: "Watchdog Interval",
    interrogateThreshold: "Ping Threshold",
    pingTimeout: "Ping Timeout",
    initialStateTimeout: "Initial Replay Window",
  };

  for (const [key, label] of Object.entries(numericFields) as Array<[NumericConfigKey, string]>) {
    const value = options[key];
    if (value !== undefined) normalizedConfig[key] = normalizePositiveNumber(value, label);
  }

  for (const key of [
    "watchdogInterval",
    "clickCleanupInterval",
    "initialStateTimeout",
    "pingTimeout",
  ] as const) {
    const ms = toMilliseconds(normalizedConfig[key]);
    if (ms < 1 || ms > MAX_TIMER_MS) {
      throw new Error(`${numericFields[key]} must fit a Node.js timer (1 to ${MAX_TIMER_MS} ms).`);
    }
  }
  const startupMs =
    STARTUP_BOOT_DELAY_MS +
    toMilliseconds(normalizedConfig.initialStateTimeout) +
    toMilliseconds(normalizedConfig.pingTimeout);
  if (startupMs > MAX_TIMER_MS) {
    throw new Error("Initial Replay Window and Ping Timeout together exceed the startup timer.");
  }
  return normalizedConfig;
};

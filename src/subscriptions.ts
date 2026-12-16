/**
 * @file MQTT subscription builders for standalone and Node-RED adapters.
 *
 * The coordinator derives exact topic subscriptions from the active system
 * config. This module keeps that derivation deterministic and provides the
 * Node-RED control-message projection used by a wrapper node.
 */
import {
  HOMIE_ID,
  MQTT_TOPIC_MAX_BYTES,
  normalizeCoordinatorSubscriptionQos,
  normalizeTopicPaths,
} from "./config";
import type {
  CoordinatorOptions,
  CoordinatorSubscriptionQosPolicy,
  MqttQoS,
  MqttSubscribeMsg,
  SystemConfig,
} from "./types";

export type { MqttQoS } from "./types";

type SubscriptionBuildOptions = Pick<CoordinatorOptions, "homieBasePath" | "lshBasePath"> & {
  serviceTopic?: string;
  subscriptionQos?: Partial<CoordinatorSubscriptionQosPolicy>;
};

const LSH_CHANNELS = ["conf", "state", "events", "bridge"] as const;
type SubscriptionChannel = (typeof LSH_CHANNELS)[number] | "homieState";

/**
 * Exact subscription map keyed by MQTT topic.
 */
export type CoordinatorSubscriptionMap = Record<string, { qos: MqttQoS }>;

/**
 * Human-readable description for one generated MQTT subscription.
 */
export interface CoordinatorSubscriptionExplanation {
  topic: string;
  qos: MqttQoS;
  device: string;
  channel: SubscriptionChannel;
  purpose: string;
}

const SUBSCRIPTION_PURPOSES: Record<SubscriptionChannel, string> = {
  conf: "retained device configuration snapshots",
  state: "retained and live actuator state snapshots",
  events: "controller-backed device events",
  bridge: "bridge-local diagnostics and service replies",
  homieState: "Homie lifecycle state",
};

/** Reject collisions before changing broker subscriptions or discarding a working config. */
export function validateSubscriptionPaths(
  options: SubscriptionBuildOptions,
  config: SystemConfig,
  outputs: { otherActorsTopic?: string; alertsTopic?: string } = {},
) {
  const paths = normalizeTopicPaths(options);
  const { lshBasePath, homieBasePath, serviceTopic } = paths;
  const publications = new Set([serviceTopic]);
  for (const topic of [outputs.otherActorsTopic, outputs.alertsTopic]) {
    if (topic === undefined) continue;
    if (publications.has(topic)) throw new Error(`Duplicate MQTT output topic: ${topic}.`);
    publications.add(topic);
  }
  // The longest channel names are /events, /bridge and /$state, seven ASCII bytes each.
  const baseBytes = Math.max(Buffer.byteLength(lshBasePath), Buffer.byteLength(homieBasePath));
  const available = MQTT_TOPIC_MAX_BYTES - baseBytes - "/$state".length;
  for (const { name } of config.devices) {
    if (typeof name !== "string" || !HOMIE_ID.test(name))
      throw new Error("Invalid Homie device ID.");
    if (name.length > available) {
      throw new Error(
        "A device subscription exceeds the MQTT UTF-8 byte limit. Shorten the base path or device name.",
      );
    }
    const lsh = lshBasePath + name + "/";
    if (
      publications.has(homieBasePath + name + "/$state") ||
      publications.has(lsh + "IN") ||
      LSH_CHANNELS.some((channel) => publications.has(lsh + channel))
    ) {
      throw new Error(`MQTT output overlaps a device topic for ${name}.`);
    }
  }
  return paths;
}

// Both the adapter and the CLI must describe the very same topics and QoS values.
function visitSubscriptions(
  options: SubscriptionBuildOptions,
  config: SystemConfig,
  visit: (topic: string, device: string, channel: SubscriptionChannel, qos: MqttQoS) => void,
): void {
  const paths = validateSubscriptionPaths(options, config);
  const qos = normalizeCoordinatorSubscriptionQos(options.subscriptionQos);
  for (const { name } of config.devices) {
    for (const channel of LSH_CHANNELS) {
      visit(`${paths.lshBasePath}${name}/${channel}`, name, channel, qos[channel]);
    }
    visit(`${paths.homieBasePath}${name}/$state`, name, "homieState", qos.homieState);
  }
}

/**
 * Builds the exact MQTT subscription set required for the active coordinator
 * config. Standalone MQTT adapters subscribe directly to this map; Node-RED
 * wrappers can convert it to mqtt-in control messages.
 */
export function buildCoordinatorMqttSubscriptions(
  options: SubscriptionBuildOptions,
  config: SystemConfig,
): CoordinatorSubscriptionMap {
  const subscriptions: CoordinatorSubscriptionMap = {};
  visitSubscriptions(options, config, (topic, _device, _channel, qos) => {
    subscriptions[topic] = { qos };
  });
  return subscriptions;
}

/**
 * Explains the generated subscription set in a stable, CLI-friendly shape.
 */
export function explainCoordinatorMqttSubscriptions(
  options: SubscriptionBuildOptions,
  config: SystemConfig,
): CoordinatorSubscriptionExplanation[] {
  const explanations: CoordinatorSubscriptionExplanation[] = [];
  visitSubscriptions(options, config, (topic, device, channel, qos) => {
    explanations.push({ topic, device, channel, qos, purpose: SUBSCRIPTION_PURPOSES[channel] });
  });
  return explanations.sort((left, right) =>
    left.topic < right.topic ? -1 : left.topic > right.topic ? 1 : 0,
  );
}

/**
 * Converts the subscription map to the control message shape accepted by
 * Node-RED's built-in mqtt-in node.
 */
export function buildNodeRedSubscriptionMessages(
  subscriptions: CoordinatorSubscriptionMap,
): MqttSubscribeMsg[] {
  const grouped = new Map<MqttQoS, string[]>();
  for (const [topic, { qos }] of Object.entries(subscriptions)) {
    const topics = grouped.get(qos) ?? [];
    topics.push(topic);
    grouped.set(qos, topics);
  }

  return [...grouped.entries()]
    .sort(([leftQos], [rightQos]) => leftQos - rightQos)
    .map(([qos, topics]) => ({
      action: "subscribe",
      topic: topics
        .sort((left, right) => left.localeCompare(right))
        .map((topic) => ({ topic, qos })),
      qos,
    }));
}

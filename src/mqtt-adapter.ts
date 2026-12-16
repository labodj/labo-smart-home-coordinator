/**
 * @file Standalone MQTT adapter for the coordinator runtime.
 *
 * The core coordinator intentionally has no MQTT dependency. This adapter owns
 * broker connection, subscriptions and publish serialization for CLI/standalone
 * use while keeping the same event-driven runtime usable by Node-RED.
 */
import mqtt from "mqtt";
import type { IClientOptions } from "mqtt";

import { LaboSmartHomeCoordinator } from "./LaboSmartHomeCoordinator";
import { normalizeOutputTopics, type CoordinatorOptionsInput } from "./config";
import type { CoordinatorLogger } from "./LaboSmartHomeCoordinator";
import type { MqttMessage, OtherActorsCommandPayload, SystemConfig } from "./types";
import {
  buildCoordinatorMqttSubscriptions,
  type CoordinatorSubscriptionMap,
  validateSubscriptionPaths,
} from "./subscriptions";
import { validateSystemConfigOrThrow } from "./schemas";

/**
 * Small subset of the MQTT.js async client used by this adapter.
 *
 * Keeping this interface narrow makes the adapter easy to test with fakes and
 * avoids exposing MQTT.js internals through the public package API.
 */
export interface CoordinatorMqttClient {
  on(
    event: "message",
    listener: (topic: string, payload: Buffer, packet: { retain?: boolean }) => void,
  ): this;
  subscribeAsync(subscriptions: Record<string, { qos: 0 | 1 | 2 }>): Promise<unknown>;
  unsubscribeAsync(topics: string | string[]): Promise<unknown>;
  publishAsync(
    topic: string,
    payload: string | Buffer,
    options: { qos: 0 | 1 | 2; retain: boolean },
  ): Promise<unknown>;
  endAsync(): Promise<void>;
}

/**
 * Injectable MQTT client factory used by tests and custom embedders.
 */
export type CoordinatorMqttClientFactory = (
  brokerUrl: string,
  options: IClientOptions | undefined,
) => Promise<CoordinatorMqttClient>;

/**
 * Options for the broker-owning standalone adapter.
 */
export interface LaboSmartHomeCoordinatorMqttOptions extends CoordinatorOptionsInput {
  brokerUrl: string;
  systemConfig: SystemConfig;
  mqttOptions?: IClientOptions;
  otherActorsTopic?: string;
  alertsTopic?: string;
  otherActorStateReader?: { get(key: string): unknown };
  logger?: CoordinatorLogger;
  clientFactory?: CoordinatorMqttClientFactory;
}

/**
 * Default MQTT.js factory used in production.
 */
const defaultMqttClientFactory: CoordinatorMqttClientFactory = async (brokerUrl, options) =>
  await mqtt.connectAsync(brokerUrl, options);

/**
 * Converts coordinator output payloads to MQTT.js-compatible publish payloads.
 */
const toMqttPayload = (payload: unknown): string | Buffer => {
  if (Buffer.isBuffer(payload)) {
    return payload;
  }
  if (typeof payload === "string") {
    return payload;
  }
  // The coordinator uses plain objects for JSON commands. MQTT libraries expect
  // strings or Buffers at the publish boundary, so stringify exactly once here.
  return JSON.stringify(payload);
};

/**
 * MQTT-owning standalone adapter for `LaboSmartHomeCoordinator`.
 */
export class LaboSmartHomeCoordinatorMqtt {
  private readonly coordinator: LaboSmartHomeCoordinator;
  private readonly clientFactory: CoordinatorMqttClientFactory;
  private brokerSubscriptions: CoordinatorSubscriptionMap = {};
  private subscriptionsConfirmed = false;
  private client: CoordinatorMqttClient | null = null;
  private acceptingInput = false;
  private lifecycle: Promise<void> = Promise.resolve();
  // Preserve order in each direction without blocking input on broker acknowledgements.
  private messageQueue: Promise<void> = Promise.resolve();
  private publishQueue: Promise<void> = Promise.resolve();

  public constructor(private readonly options: LaboSmartHomeCoordinatorMqttOptions) {
    this.options = { ...options, ...normalizeOutputTopics(options) };
    this.coordinator = new LaboSmartHomeCoordinator({
      ...options,
      logger: options.logger,
      otherActorStateReader: options.otherActorStateReader,
      systemConfig: options.systemConfig,
    });
    this.clientFactory = options.clientFactory ?? defaultMqttClientFactory;
    this.wireCoordinatorOutputs();
  }

  public getCoordinator(): LaboSmartHomeCoordinator {
    return this.coordinator;
  }

  public start(): Promise<void> {
    return this.runLifecycle(() => this.connect());
  }

  private runLifecycle(operation: () => Promise<void>): Promise<void> {
    const next = this.lifecycle.then(operation);
    this.lifecycle = next.catch(() => undefined);
    return next;
  }

  private async connect(): Promise<void> {
    if (this.client) {
      return;
    }

    this.validateConfig(this.coordinator.getSystemConfig() ?? this.options.systemConfig);
    const client = await this.clientFactory(this.options.brokerUrl, this.options.mqttOptions);
    this.client = client;
    this.acceptingInput = true;
    client.on("message", (topic, payload, packet) => {
      if (!this.acceptingInput || this.client !== client) return;
      // MQTT clients deliver Buffer payloads. The coordinator boundary handles
      // JSON decoding, retained metadata and validation, keeping this adapter
      // intentionally thin.
      this.messageQueue = this.messageQueue
        .then(() =>
          this.coordinator.processMqttMessage({
            topic,
            payload,
            retain: packet.retain === true,
          }),
        )
        .catch((error: unknown) => {
          this.options.logger?.error?.(
            `Failed to process MQTT message '${topic}': ${
              error instanceof Error ? error.message : String(error)
            }`,
          );
        });
    });

    try {
      await this.coordinator.start();
      const subscriptions = this.coordinator.getSubscriptions();
      await client.subscribeAsync(subscriptions);
      this.brokerSubscriptions = subscriptions;
      this.subscriptionsConfirmed = true;
    } catch (error) {
      await this.disconnect();
      throw error;
    }
    this.options.logger?.info?.(
      `Subscribed to ${Object.keys(this.brokerSubscriptions).length} LSH topic(s).`,
    );
  }

  public stop(): Promise<void> {
    return this.runLifecycle(() => this.disconnect());
  }

  private async disconnect(): Promise<void> {
    this.acceptingInput = false;
    await this.flush();
    await this.coordinator.stop();
    await this.publishQueue;
    const client = this.client;
    this.client = null;
    if (client) {
      await client.endAsync();
    }
  }

  public async flush(): Promise<void> {
    await this.messageQueue;
    await this.coordinator.flush();
    // Handling an input may have queued multiple publications since flush began.
    await this.publishQueue;
  }

  private validateConfig(config: SystemConfig): void {
    validateSystemConfigOrThrow(config);
    validateSubscriptionPaths(this.coordinator.getOptions(), config, this.options);
  }

  public reloadSystemConfig(systemConfig: SystemConfig): Promise<void> {
    // Broker operations yield before the coordinator adopts the same config.
    const snapshot = structuredClone(systemConfig);
    return this.runLifecycle(async () => {
      this.validateConfig(snapshot);
      const client = this.client;
      if (client) {
        const next = buildCoordinatorMqttSubscriptions(this.coordinator.getOptions(), snapshot);
        await this.reconcileSubscriptions(client, next);
      }
      await this.coordinator.updateSystemConfig(snapshot);
    });
  }

  private async reconcileSubscriptions(
    client: CoordinatorMqttClient,
    next: CoordinatorSubscriptionMap,
  ): Promise<void> {
    const current = this.brokerSubscriptions;
    const removed = removedSubscriptionTopics(current, next);
    const changed = Object.entries(next).some(
      ([topic, value]) => current[topic]?.qos !== value.qos,
    );
    if (this.subscriptionsConfirmed && !removed.length && !changed) return;

    // A failed request may already have changed the broker. Keep the union
    // of attempted filters and force reconciliation on the next reload.
    this.subscriptionsConfirmed = false;
    Object.assign(current, next);
    await client.subscribeAsync(next);
    if (removed.length > 0) await client.unsubscribeAsync(removed);
    this.brokerSubscriptions = next;
    this.subscriptionsConfirmed = true;
  }

  private wireCoordinatorOutputs(): void {
    this.coordinator.on("mqtt", (message) => {
      this.enqueuePublish(() => this.publishMqttMessage(message));
    });

    this.coordinator.on("otherActors", (payload) => {
      if (!this.options.otherActorsTopic) {
        // External actors are integration-specific. Without an explicit topic,
        // logging is safer than inventing a broker convention.
        this.options.logger?.debug?.("Other actor command emitted without a configured topic.");
        return;
      }
      this.enqueuePublish(() => this.publishJson(this.options.otherActorsTopic!, payload, 1));
    });

    this.coordinator.on("alert", (payload) => {
      if (!this.options.alertsTopic) {
        // Alerts should still be visible when no MQTT topic is configured.
        this.options.logger?.warn?.(payload.message);
        return;
      }
      this.enqueuePublish(() => this.publishJson(this.options.alertsTopic!, payload, 1));
    });
  }

  private enqueuePublish(publish: () => Promise<void>): void {
    const runPublish = async (): Promise<void> => {
      try {
        await publish();
      } catch (error) {
        this.options.logger?.error?.(
          `Failed to publish MQTT output: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    };

    this.publishQueue = this.publishQueue.then(runPublish, runPublish);
  }

  private async publishMqttMessage(message: MqttMessage): Promise<void> {
    const client = this.client;
    if (!client || typeof message.topic !== "string") {
      return;
    }

    await client.publishAsync(message.topic, toMqttPayload(message.payload), {
      qos: message.qos ?? 0,
      retain: message.retain === true,
    });
  }

  private async publishJson(
    topic: string,
    payload: OtherActorsCommandPayload | object,
    qos: 0 | 1 | 2,
  ): Promise<void> {
    const client = this.client;
    if (!client) {
      return;
    }

    await client.publishAsync(topic, JSON.stringify(payload), {
      qos,
      retain: false,
    });
  }
}

const removedSubscriptionTopics = (
  previousSubscriptions: CoordinatorSubscriptionMap,
  nextSubscriptions: CoordinatorSubscriptionMap,
): string[] =>
  Object.keys(previousSubscriptions)
    .filter((topic) => !(topic in nextSubscriptions))
    .sort((left, right) => (left < right ? -1 : left > right ? 1 : 0));

import { LaboSmartHomeCoordinatorMqtt } from "../mqtt-adapter";
import type { CoordinatorMqttClient } from "../mqtt-adapter";
import type { SystemConfig } from "../types";

const systemConfig: SystemConfig = {
  devices: [{ name: "source" }],
};

type MessageListener = (topic: string, payload: Buffer, packet: { retain?: boolean }) => void;

const createMockClient = () => {
  const listeners = new Map<"message", MessageListener>();
  const client: CoordinatorMqttClient = {
    on: jest.fn((event: "message", listener) => {
      listeners.set(event, listener);
      return client;
    }),
    subscribeAsync: jest.fn().mockResolvedValue(undefined),
    unsubscribeAsync: jest.fn().mockResolvedValue(undefined),
    publishAsync: jest.fn().mockResolvedValue(undefined),
    endAsync: jest.fn().mockResolvedValue(undefined),
  };
  return { client, listeners };
};

describe("LaboSmartHomeCoordinatorMqtt", () => {
  it("preserves config events and skips only confirmed, identical subscriptions", async () => {
    const { client } = createMockClient();
    const runtime = new LaboSmartHomeCoordinatorMqtt({
      brokerUrl: "mqtt://example.invalid",
      systemConfig,
      clientFactory: jest.fn().mockResolvedValue(client),
    });
    const configChanged = jest.fn();
    runtime.getCoordinator().on("config", configChanged);
    try {
      await runtime.start();
      await runtime.reloadSystemConfig(systemConfig);
      const updated = {
        devices: [{ name: "source", longClickButtons: [{ id: 1, otherActors: ["lamp"] }] }],
      };
      await runtime.reloadSystemConfig(updated);
      expect(configChanged).toHaveBeenCalledTimes(3);
      expect(configChanged).toHaveBeenLastCalledWith(updated);
      expect(client.subscribeAsync).toHaveBeenCalledTimes(1);
      expect(client.unsubscribeAsync).not.toHaveBeenCalled();
      const next = { devices: [...updated.devices, { name: "hall" }] };
      jest.spyOn(client, "subscribeAsync").mockRejectedValueOnce(new Error("retry"));
      await expect(runtime.reloadSystemConfig(next)).rejects.toThrow("retry");
      await runtime.reloadSystemConfig(next);
      expect(client.subscribeAsync).toHaveBeenCalledTimes(3);
      await runtime.stop();
      await runtime.start();
      expect(client.subscribeAsync).toHaveBeenCalledTimes(4);
    } finally {
      await runtime.stop();
    }
  });

  it("closes a failed subscription and allows a fresh concurrent start", async () => {
    const first = createMockClient().client;
    const second = createMockClient().client;
    jest.spyOn(first, "subscribeAsync").mockRejectedValueOnce(new Error("denied"));
    const end = jest.spyOn(first, "endAsync");
    const factory = jest.fn().mockResolvedValueOnce(first).mockResolvedValue(second);
    const adapter = new LaboSmartHomeCoordinatorMqtt({
      brokerUrl: "mqtt://localhost",
      systemConfig,
      clientFactory: factory,
    });
    try {
      await expect(adapter.start()).rejects.toThrow("denied");
      expect(end).toHaveBeenCalledTimes(1);
      await Promise.all([adapter.start(), adapter.start()]);
      expect(factory).toHaveBeenCalledTimes(2);
    } finally {
      await adapter.stop();
    }
  });

  it("connects, subscribes and publishes coordinator MQTT events", async () => {
    const { client } = createMockClient();
    const factory = jest.fn().mockResolvedValue(client);
    const runtime = new LaboSmartHomeCoordinatorMqtt({
      brokerUrl: "mqtt://broker.local:1883",
      systemConfig,
      clientFactory: factory,
      mqttOptions: { protocolVersion: 5, username: "user", password: "pass" },
    });

    await runtime.start();

    expect(factory).toHaveBeenCalledWith("mqtt://broker.local:1883", {
      protocolVersion: 5,
      username: "user",
      password: "pass",
    });
    expect(client.subscribeAsync).toHaveBeenCalledWith(
      expect.objectContaining({
        "LSH/source/conf": { qos: 2 },
        "homie/5/source/$state": { qos: 1 },
      }),
    );

    runtime.getCoordinator().emit("mqtt", {
      topic: "LSH/source/IN",
      payload: { p: 10 },
      qos: 1,
      retain: true,
    });
    await runtime.flush();

    expect(client.publishAsync).toHaveBeenCalledWith("LSH/source/IN", '{"p":10}', {
      qos: 1,
      retain: true,
    });

    await runtime.stop();
    expect(client.endAsync).toHaveBeenCalledTimes(1);
  });

  it("routes optional other-actor and alert events to configured MQTT topics", async () => {
    const { client } = createMockClient();
    const runtime = new LaboSmartHomeCoordinatorMqtt({
      brokerUrl: "mqtt://broker.local:1883",
      systemConfig,
      clientFactory: jest.fn().mockResolvedValue(client),
      otherActorsTopic: "home/lsh/other-actors",
      alertsTopic: "home/lsh/alerts",
    });

    await runtime.start();

    runtime.getCoordinator().emit("otherActors", {
      otherActors: ["bedside_lamp"],
      stateToSet: true,
    });
    runtime.getCoordinator().emit("alert", {
      message: "source is offline",
      status: "unhealthy",
      event_type: "device_unreachable",
      event_source: "watchdog",
      devices: [{ name: "source", reason: "timeout" }],
    });
    await runtime.flush();

    expect(client.publishAsync).toHaveBeenCalledWith(
      "home/lsh/other-actors",
      '{"otherActors":["bedside_lamp"],"stateToSet":true}',
      { qos: 1, retain: false },
    );
    expect(client.publishAsync).toHaveBeenCalledWith(
      "home/lsh/alerts",
      '{"message":"source is offline","status":"unhealthy","event_type":"device_unreachable","event_source":"watchdog","devices":[{"name":"source","reason":"timeout"}]}',
      { qos: 1, retain: false },
    );

    await runtime.stop();
  });

  it("logs optional outputs when no external MQTT topics are configured", async () => {
    const { client } = createMockClient();
    const logger = {
      debug: jest.fn(),
      warn: jest.fn(),
      error: jest.fn(),
    };
    const runtime = new LaboSmartHomeCoordinatorMqtt({
      brokerUrl: "mqtt://broker.local:1883",
      systemConfig,
      clientFactory: jest.fn().mockResolvedValue(client),
      logger,
    });

    await runtime.start();
    runtime.getCoordinator().emit("otherActors", {
      otherActors: ["bedside_lamp"],
      stateToSet: true,
    });
    runtime.getCoordinator().emit("alert", {
      message: "source is offline",
      status: "unhealthy",
      event_type: "device_unreachable",
      event_source: "watchdog",
      devices: [{ name: "source", reason: "timeout" }],
    });
    await runtime.flush();

    expect(logger.debug).toHaveBeenCalledWith(
      "Other actor command emitted without a configured topic.",
    );
    expect(logger.warn).toHaveBeenCalledWith("source is offline");
    await runtime.stop();
  });

  it("serializes inbound broker messages through the coordinator", async () => {
    const { client, listeners } = createMockClient();
    const runtime = new LaboSmartHomeCoordinatorMqtt({
      brokerUrl: "mqtt://broker.local:1883",
      systemConfig,
      clientFactory: jest.fn().mockResolvedValue(client),
    });
    const debugMessages: string[] = [];
    runtime.getCoordinator().on("debug", (message) => {
      if (typeof message.topic === "string") {
        debugMessages.push(message.topic);
      }
    });

    await runtime.start();
    const listener = listeners.get("message");
    expect(listener).toBeDefined();
    listener?.("homie/5/source/$state", Buffer.from("ready"), { retain: false });
    await runtime.flush();

    expect(debugMessages).toContain("homie/5/source/$state");
    await runtime.stop();
  });

  it("drains both requests generated by pending input before closing the client", async () => {
    const { client, listeners } = createMockClient();
    const next = createMockClient();
    const runtime = new LaboSmartHomeCoordinatorMqtt({
      brokerUrl: "mqtt://localhost",
      systemConfig,
      clientFactory: jest.fn().mockResolvedValueOnce(client).mockResolvedValue(next.client),
    });
    const order: string[] = [];
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    client.publishAsync = async (_topic, payload) => {
      const { p } = JSON.parse(payload.toString()) as { p: number };
      order.push(`start ${p}`);
      await gate;
      order.push(`ack ${p}`);
    };
    client.endAsync = jest.fn(() => {
      order.push("end");
      return Promise.resolve();
    });
    const input = jest.spyOn(runtime.getCoordinator(), "processMqttMessage");
    try {
      await runtime.start();
      const receive = listeners.get("message");
      receive?.("LSH/source/state", Buffer.from('{"p":2,"s":[1]}'), {});
      const stopping = runtime.stop();
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(order).toEqual(["start 10"]);
      receive?.("homie/5/source/$state", Buffer.from("ready"), {});
      release();
      await Promise.all([stopping, runtime.stop()]);
      expect(order).toEqual(["start 10", "ack 10", "start 11", "ack 11", "end"]);
      expect(input).toHaveBeenCalledTimes(1);
      await runtime.start();
      receive?.("homie/5/source/$state", Buffer.from("lost"), {});
      next.listeners.get("message")?.("homie/5/source/$state", Buffer.from("ready"), {});
      await runtime.flush();
      expect(input).toHaveBeenCalledTimes(2);
    } finally {
      release();
      await runtime.stop();
    }
  });

  it("flushes generated outputs in order without blocking later input on a broker ACK", async () => {
    const { client, listeners } = createMockClient();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const publish = jest.spyOn(client, "publishAsync").mockReturnValueOnce(gate);
    const runtime = new LaboSmartHomeCoordinatorMqtt({
      brokerUrl: "mqtt://localhost",
      systemConfig,
      clientFactory: jest.fn().mockResolvedValue(client),
    });
    const input = jest.spyOn(runtime.getCoordinator(), "processMqttMessage");
    try {
      await runtime.start();
      const receive = listeners.get("message");
      receive?.("LSH/source/state", Buffer.from('{"p":2,"s":[1]}'), {});
      receive?.("homie/5/source/$state", Buffer.from("ready"), {});
      const flushed = jest.fn();
      const draining = runtime.flush().then(flushed);
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(input).toHaveBeenCalledTimes(2);
      expect(publish).toHaveBeenCalledTimes(1);
      expect(flushed).not.toHaveBeenCalled();
      release();
      await draining;
      expect(publish).toHaveBeenNthCalledWith(
        2,
        "LSH/source/IN",
        expect.stringContaining('"p":11'),
        expect.any(Object),
      );
    } finally {
      release();
      await runtime.stop();
    }
  });

  it("logs inbound processing failures without breaking the MQTT queue", async () => {
    const { client, listeners } = createMockClient();
    const logger = { error: jest.fn() };
    const runtime = new LaboSmartHomeCoordinatorMqtt({
      brokerUrl: "mqtt://broker.local:1883",
      systemConfig,
      clientFactory: jest.fn().mockResolvedValue(client),
      logger,
    });
    const debugMessages: string[] = [];
    runtime.getCoordinator().on("debug", (message) => {
      if (typeof message.topic === "string") {
        debugMessages.push(message.topic);
      }
    });

    await runtime.start();
    jest
      .spyOn(runtime.getCoordinator(), "processMqttMessage")
      .mockRejectedValueOnce(new Error("synthetic processing failure"));
    listeners.get("message")?.("LSH/source/conf", Buffer.from([1, 2, 3]), {
      retain: false,
    });
    await runtime.flush();

    expect(logger.error).toHaveBeenCalledWith(
      expect.stringContaining("Failed to process MQTT message 'LSH/source/conf'"),
    );

    listeners.get("message")?.("homie/5/source/$state", Buffer.from("ready"), {
      retain: false,
    });
    await runtime.flush();

    expect(debugMessages).toContain("homie/5/source/$state");
    await runtime.stop();
  });

  it("logs outbound publish failures without breaking the MQTT queue", async () => {
    const { client } = createMockClient();
    const logger = { error: jest.fn() };
    client.publishAsync = jest
      .fn()
      .mockRejectedValueOnce(new Error("synthetic publish failure"))
      .mockResolvedValue(undefined);
    const runtime = new LaboSmartHomeCoordinatorMqtt({
      brokerUrl: "mqtt://broker.local:1883",
      systemConfig,
      clientFactory: jest.fn().mockResolvedValue(client),
      logger,
    });

    await runtime.start();
    runtime.getCoordinator().emit("mqtt", {
      topic: "LSH/source/IN",
      payload: { p: 10 },
    });
    runtime.getCoordinator().emit("mqtt", {
      topic: "LSH/source/IN",
      payload: { p: 11 },
    });
    await runtime.flush();

    expect(logger.error).toHaveBeenCalledWith(
      expect.stringContaining("Failed to publish MQTT output: synthetic publish failure"),
    );
    expect(client.publishAsync).toHaveBeenCalledTimes(2);
    expect(client.publishAsync).toHaveBeenLastCalledWith("LSH/source/IN", '{"p":11}', {
      qos: 0,
      retain: false,
    });

    await runtime.stop();
  });

  it("publishes Buffer and string payloads without JSON stringifying them", async () => {
    const { client } = createMockClient();
    const runtime = new LaboSmartHomeCoordinatorMqtt({
      brokerUrl: "mqtt://broker.local:1883",
      systemConfig,
      clientFactory: jest.fn().mockResolvedValue(client),
    });

    await runtime.start();
    runtime.getCoordinator().emit("mqtt", {
      topic: "LSH/source/IN",
      payload: Buffer.from([1, 2, 3]),
    });
    runtime.getCoordinator().emit("mqtt", {
      topic: "LSH/source/text",
      payload: "ready",
    });
    await runtime.flush();

    expect(client.publishAsync).toHaveBeenCalledWith("LSH/source/IN", Buffer.from([1, 2, 3]), {
      qos: 0,
      retain: false,
    });
    expect(client.publishAsync).toHaveBeenCalledWith("LSH/source/text", "ready", {
      qos: 0,
      retain: false,
    });
    await runtime.stop();
  });

  it("keeps adapter lifecycle idempotent", async () => {
    const { client } = createMockClient();
    const factory = jest.fn().mockResolvedValue(client);
    const runtime = new LaboSmartHomeCoordinatorMqtt({
      brokerUrl: "mqtt://broker.local:1883",
      systemConfig,
      clientFactory: factory,
    });

    await runtime.stop();
    await runtime.start();
    await runtime.start();
    await runtime.stop();
    await runtime.stop();

    expect(factory).toHaveBeenCalledTimes(1);
    expect(client.endAsync).toHaveBeenCalledTimes(1);
  });

  it("uses the same reload snapshot for broker subscriptions and the active config", async () => {
    const { client } = createMockClient();
    const runtime = new LaboSmartHomeCoordinatorMqtt({
      brokerUrl: "mqtt://localhost",
      systemConfig,
      clientFactory: jest.fn().mockResolvedValue(client),
    });
    await runtime.start();
    try {
      const next = { devices: [{ name: "target" }] };
      jest.spyOn(client, "subscribeAsync").mockImplementationOnce(() => {
        next.devices[0].name = "changed";
        return Promise.resolve();
      });
      await runtime.reloadSystemConfig(next);
      expect(client.subscribeAsync).toHaveBeenLastCalledWith(
        expect.objectContaining({ "LSH/target/conf": { qos: 2 } }),
      );
      expect(runtime.getCoordinator().getSubscriptions()).toHaveProperty("LSH/target/conf");
    } finally {
      await runtime.stop();
    }
  });

  it("reloads runtime config and reconciles broker subscriptions", async () => {
    const { client } = createMockClient();
    const runtime = new LaboSmartHomeCoordinatorMqtt({
      brokerUrl: "mqtt://broker.local:1883",
      systemConfig,
      clientFactory: jest.fn().mockResolvedValue(client),
    });

    await runtime.start();
    await runtime.reloadSystemConfig({ devices: [{ name: "target" }] });

    expect(client.subscribeAsync).toHaveBeenLastCalledWith(
      expect.objectContaining({
        "LSH/target/conf": { qos: 2 },
        "homie/5/target/$state": { qos: 1 },
      }),
    );
    expect(client.unsubscribeAsync).toHaveBeenCalledWith([
      "LSH/source/bridge",
      "LSH/source/conf",
      "LSH/source/events",
      "LSH/source/state",
      "homie/5/source/$state",
    ]);
    expect(runtime.getCoordinator().getSystemConfig()).toEqual({
      devices: [{ name: "target" }],
    });

    await runtime.stop();
  });

  it.each(["subscribeAsync", "unsubscribeAsync"] as const)(
    "reconciles subscriptions after a partial %s failure",
    async (operation) => {
      const { client } = createMockClient();
      const adapter = new LaboSmartHomeCoordinatorMqtt({
        brokerUrl: "mqtt://localhost",
        systemConfig,
        clientFactory: jest.fn().mockResolvedValue(client),
      });
      const target = { devices: [{ name: "target" }] };
      try {
        await adapter.start();
        jest.spyOn(client, operation).mockRejectedValueOnce(new Error("retry"));
        await expect(
          adapter.reloadSystemConfig({ devices: [{ name: "intermediate" }] }),
        ).rejects.toThrow("retry");
        expect(adapter.getCoordinator().getSystemConfig()).toEqual(systemConfig);
        await adapter.reloadSystemConfig(target);
        expect(client.unsubscribeAsync).toHaveBeenLastCalledWith(
          expect.arrayContaining(["LSH/source/conf", "LSH/intermediate/conf"]),
        );
        await adapter.stop();
        await adapter.start();
        expect(adapter.getCoordinator().getSystemConfig()).toEqual(target);
        expect(client.subscribeAsync).toHaveBeenLastCalledWith(
          expect.objectContaining({ "LSH/target/conf": { qos: 2 } }),
        );
      } finally {
        await adapter.stop();
      }
    },
  );

  it("loads config offline without scheduling MQTT recovery until start", async () => {
    jest.useFakeTimers();
    const { client } = createMockClient();
    const adapter = new LaboSmartHomeCoordinatorMqtt({
      brokerUrl: "mqtt://localhost",
      systemConfig,
      clientFactory: jest.fn().mockResolvedValue(client),
    });
    try {
      await adapter.reloadSystemConfig({ devices: [{ name: "target" }] });
      expect(jest.getTimerCount()).toBe(0);
      await adapter.start();
      expect(client.subscribeAsync).toHaveBeenCalledWith(
        expect.objectContaining({ "LSH/target/conf": { qos: 2 } }),
      );
    } finally {
      await adapter.stop();
      jest.useRealTimers();
    }
  });

  it("rejects conflicting outputs before connecting", async () => {
    const clientFactory = jest.fn();
    const runtime = new LaboSmartHomeCoordinatorMqtt({
      brokerUrl: "mqtt://example.invalid",
      systemConfig,
      clientFactory,
      alertsTopic: "home/output",
      otherActorsTopic: " home/output ",
    });
    await expect(runtime.start()).rejects.toThrow("Duplicate MQTT output");
    expect(clientFactory).not.toHaveBeenCalled();
  });

  it("rejects invalid reload config before changing broker subscriptions", async () => {
    const { client } = createMockClient();
    const runtime = new LaboSmartHomeCoordinatorMqtt({
      brokerUrl: "mqtt://broker.local:1883",
      systemConfig,
      clientFactory: jest.fn().mockResolvedValue(client),
      otherActorsTopic: "LSH/room/IN",
    });

    await runtime.start();
    await expect(runtime.reloadSystemConfig({ devices: [{ name: "room" }] })).rejects.toThrow(
      /overlaps/,
    );
    await expect(runtime.reloadSystemConfig({ devices: [{ name: "bad/name" }] })).rejects.toThrow(
      "Invalid coordinator config",
    );

    expect(client.subscribeAsync).toHaveBeenCalledTimes(1);
    expect(client.unsubscribeAsync).not.toHaveBeenCalled();
    expect(runtime.getCoordinator().getSystemConfig()).toEqual(systemConfig);

    await runtime.stop();
  });

  it("ignores outbound MQTT events that cannot be published", async () => {
    const { client } = createMockClient();
    const runtime = new LaboSmartHomeCoordinatorMqtt({
      brokerUrl: "mqtt://broker.local:1883",
      systemConfig,
      clientFactory: jest.fn().mockResolvedValue(client),
    });

    runtime.getCoordinator().emit("mqtt", { payload: { p: 10 } });
    await runtime.flush();
    expect(client.publishAsync).not.toHaveBeenCalled();

    await runtime.start();
    runtime.getCoordinator().emit("mqtt", { payload: { p: 10 } });
    await runtime.flush();
    expect(client.publishAsync).not.toHaveBeenCalled();

    await runtime.stop();
  });
});

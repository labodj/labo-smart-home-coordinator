import {
  DEFAULT_COORDINATOR_OPTIONS,
  DEFAULT_COORDINATOR_SUBSCRIPTION_QOS,
  normalizeCoordinatorOptions,
} from "../config";
import {
  buildCoordinatorMqttSubscriptions,
  buildNodeRedSubscriptionMessages,
  explainCoordinatorMqttSubscriptions,
} from "../subscriptions";
import type { SystemConfig } from "../types";

const systemConfig: SystemConfig = {
  devices: [{ name: "ingresso" }, { name: "cucina" }],
};

describe("standalone coordinator configuration helpers", () => {
  it("normalizes defaults and trims user-provided MQTT paths", () => {
    expect(
      normalizeCoordinatorOptions({
        homieBasePath: " homie/5/ ",
        lshBasePath: " LSH/ ",
        serviceTopic: " LSH/service ",
        watchdogInterval: 10,
      }),
    ).toMatchObject({
      ...DEFAULT_COORDINATOR_OPTIONS,
      homieBasePath: "homie/5/",
      lshBasePath: "LSH/",
      serviceTopic: "LSH/service",
      watchdogInterval: 10,
    });
  });

  it("rejects wildcard or malformed MQTT path options", () => {
    expect(() => normalizeCoordinatorOptions({ homieBasePath: "   " })).toThrow(
      "Homie Base Path cannot be empty",
    );
    expect(() => normalizeCoordinatorOptions({ homieBasePath: "/" })).toThrow(
      "Homie Base Path must contain at least one non-empty topic segment",
    );
    expect(() => normalizeCoordinatorOptions({ lshBasePath: "LSH/#/" })).toThrow(
      "LSH Base Path must not contain MQTT wildcards",
    );
    expect(() => normalizeCoordinatorOptions({ homieBasePath: "homie/5" })).toThrow(
      "Homie Base Path must end with '/'",
    );
    expect(() => normalizeCoordinatorOptions({ lshBasePath: "LSH\0/" })).toThrow(
      "LSH Base Path must not contain control characters",
    );
    expect(() => normalizeCoordinatorOptions({ lshBasePath: "LSH//" })).toThrow(
      "LSH Base Path must not contain empty MQTT topic segments",
    );
    expect(() => normalizeCoordinatorOptions({ serviceTopic: "/LSH/service" })).toThrow(
      "Service Topic must not contain empty MQTT topic segments",
    );
    expect(() => normalizeCoordinatorOptions({ serviceTopic: "LSH/service/" })).toThrow(
      "Service Topic must not end with '/'",
    );
    expect(() => normalizeCoordinatorOptions({ pingTimeout: 0 })).toThrow(
      "Ping Timeout must be a positive number",
    );
    expect(() => normalizeCoordinatorOptions({ watchdogInterval: -1 })).toThrow(
      "Watchdog Interval must be a positive number",
    );
  });

  it.each(["homie/4/", "building/zone/5/", "Homie/5/", "custom_home/5/"])(
    "requires a Homie 5 root for LSH (%s)",
    (homieBasePath) => {
      expect(() => normalizeCoordinatorOptions({ homieBasePath })).toThrow(/Homie 5/);
    },
  );

  it.each([
    ["lshBasePath", "è".repeat(32_759) + "x/"],
    ["homieBasePath", "h".repeat(65_517) + "/5/"],
  ])("counts the device and suffix in %s", (key, base) => {
    // ingresso plus /events or /$state occupies another 15 bytes.
    const topics = (prefix: string) =>
      buildCoordinatorMqttSubscriptions(
        { ...DEFAULT_COORDINATOR_OPTIONS, [key]: prefix },
        systemConfig,
      );
    expect(() => topics(base)).not.toThrow();
    expect(() => topics("x" + base)).toThrow(/MQTT UTF-8/);
  });

  it.each(["LSH/ingresso/IN", "LSH/cucina/state", "homie/5/cucina/$state"])(
    "keeps the service off device topic %s",
    (serviceTopic) => {
      expect(() =>
        buildCoordinatorMqttSubscriptions(
          { ...DEFAULT_COORDINATOR_OPTIONS, serviceTopic },
          systemConfig,
        ),
      ).toThrow(/overlaps/);
    },
  );

  it("validates the public subscription builder even without starting the coordinator", () => {
    expect(() =>
      buildCoordinatorMqttSubscriptions(
        { ...DEFAULT_COORDINATOR_OPTIONS, homieBasePath: "homie/4/" },
        systemConfig,
      ),
    ).toThrow(/Homie 5/);
    expect(() =>
      buildCoordinatorMqttSubscriptions(DEFAULT_COORDINATOR_OPTIONS, { devices: [{ name: "+" }] }),
    ).toThrow(/device ID/);
  });

  it("rejects timer overflow without capping elapsed-time thresholds", () => {
    const maxSeconds = 2_147_483.647;
    const valid = {
      watchdogInterval: maxSeconds,
      // These durations plus the 500 ms boot delay exactly fill the timer.
      initialStateTimeout: 2_101_127.055,
      pingTimeout: 46_356.092,
      interrogateThreshold: 3_000_000,
    };
    expect(normalizeCoordinatorOptions(valid)).toMatchObject(valid);
    expect(() => normalizeCoordinatorOptions({ clickCleanupInterval: maxSeconds + 1 })).toThrow(
      "timer",
    );
    expect(() => normalizeCoordinatorOptions({ watchdogInterval: 0.0001 })).toThrow("timer");
    expect(() =>
      normalizeCoordinatorOptions({ initialStateTimeout: 2_147_483, pingTimeout: 0.2 }),
    ).toThrow("startup timer");
    expect(() => normalizeCoordinatorOptions({ pingTimeout: true as unknown as number })).toThrow(
      "positive number",
    );
  });

  it("rejects invalid embedded protocol options", () => {
    expect(() =>
      normalizeCoordinatorOptions({
        protocol: "xml" as "json",
      }),
    ).toThrow("Protocol must be json or msgpack");
  });

  it("normalizes and validates subscription QoS policy overrides", () => {
    expect(
      normalizeCoordinatorOptions({
        subscriptionQos: {
          events: 1,
          homieState: 0,
        },
      }).subscriptionQos,
    ).toEqual({
      ...DEFAULT_COORDINATOR_SUBSCRIPTION_QOS,
      events: 1,
      homieState: 0,
    });

    expect(() =>
      normalizeCoordinatorOptions({
        subscriptionQos: { events: 3 as 0 | 1 | 2 },
      }),
    ).toThrow("Events Subscription QoS must be 0, 1 or 2");
  });

  it("builds the exact MQTT subscription set for every configured device", () => {
    const subscriptions = buildCoordinatorMqttSubscriptions(
      { homieBasePath: "homie/5/", lshBasePath: "LSH/" },
      systemConfig,
    );

    expect(subscriptions).toEqual({
      "LSH/ingresso/conf": { qos: 2 },
      "LSH/ingresso/state": { qos: 2 },
      "LSH/ingresso/events": { qos: 2 },
      "LSH/ingresso/bridge": { qos: 2 },
      "homie/5/ingresso/$state": { qos: 1 },
      "LSH/cucina/conf": { qos: 2 },
      "LSH/cucina/state": { qos: 2 },
      "LSH/cucina/events": { qos: 2 },
      "LSH/cucina/bridge": { qos: 2 },
      "homie/5/cucina/$state": { qos: 1 },
    });
  });

  it("applies custom subscription QoS policy to the generated topic set", () => {
    const subscriptions = buildCoordinatorMqttSubscriptions(
      {
        homieBasePath: "homie/5/",
        lshBasePath: "LSH/",
        subscriptionQos: {
          conf: 1,
          state: 1,
          events: 2,
          bridge: 1,
          homieState: 0,
        },
      },
      { devices: [{ name: "ingresso" }] },
    );

    expect(subscriptions).toEqual({
      "LSH/ingresso/conf": { qos: 1 },
      "LSH/ingresso/state": { qos: 1 },
      "LSH/ingresso/events": { qos: 2 },
      "LSH/ingresso/bridge": { qos: 1 },
      "homie/5/ingresso/$state": { qos: 0 },
    });
  });

  it("explains generated subscriptions in a stable CLI-friendly shape", () => {
    expect(
      explainCoordinatorMqttSubscriptions(
        {
          homieBasePath: "homie/5/",
          lshBasePath: "LSH/",
          subscriptionQos: { bridge: 1 },
        },
        { devices: [{ name: "ingresso" }] },
      ),
    ).toEqual([
      {
        topic: "LSH/ingresso/bridge",
        qos: 1,
        device: "ingresso",
        channel: "bridge",
        purpose: "bridge-local diagnostics and service replies",
      },
      {
        topic: "LSH/ingresso/conf",
        qos: 2,
        device: "ingresso",
        channel: "conf",
        purpose: "retained device configuration snapshots",
      },
      {
        topic: "LSH/ingresso/events",
        qos: 2,
        device: "ingresso",
        channel: "events",
        purpose: "controller-backed device events",
      },
      {
        topic: "LSH/ingresso/state",
        qos: 2,
        device: "ingresso",
        channel: "state",
        purpose: "retained and live actuator state snapshots",
      },
      {
        topic: "homie/5/ingresso/$state",
        qos: 1,
        device: "ingresso",
        channel: "homieState",
        purpose: "Homie lifecycle state",
      },
    ]);
  });

  it("groups subscription maps into Node-RED mqtt-in control messages for wrappers", () => {
    expect(
      buildNodeRedSubscriptionMessages({
        "homie/5/ingresso/$state": { qos: 1 },
        "LSH/ingresso/state": { qos: 2 },
        "LSH/ingresso/conf": { qos: 2 },
      }),
    ).toEqual([
      {
        action: "subscribe",
        qos: 1,
        topic: ["homie/5/ingresso/$state"].map((topic) => ({ topic, qos: 1 })),
      },
      {
        action: "subscribe",
        qos: 2,
        topic: ["LSH/ingresso/conf", "LSH/ingresso/state"].map((topic) => ({ topic, qos: 2 })),
      },
    ]);
  });
});

import { LshProtocol, Output } from "../types";
import {
  createAjvError,
  createLoadedServiceHarness,
  createSystemConfig,
  getAlertPayload,
  getOutputMessages,
} from "./helpers/serviceTestUtils";

describe("LshLogicService - Watchdog & Health", () => {
  const START_TIME = 1_000_000;

  const mockNow = () => jest.spyOn(Date, "now");

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it("should request the missing snapshot data and emit a recovery alert on Homie ready", () => {
    const { sendHomieState } = createLoadedServiceHarness();

    const result = sendHomieState("actor1", "ready");
    const messages = getOutputMessages(result, Output.Lsh);
    const payloads = messages.map((message) => message.payload as { p: number });

    expect(result.stateChanged).toBe(true);
    expect(payloads).toEqual([
      { p: LshProtocol.REQUEST_DETAILS },
      { p: LshProtocol.REQUEST_STATE },
    ]);
    expect(getAlertPayload(result).message).toContain("back online");
    expect(getAlertPayload(result).event_type).toBe("device_lifecycle_online");
    expect(getAlertPayload(result).event_source).toBe("homie_lifecycle");
  });

  it("should bridge-probe retained-ready baseline devices instead of leaving them stuck offline", () => {
    const nowSpy = mockNow();
    nowSpy.mockReturnValue(START_TIME);

    const { service, config } = createLoadedServiceHarness({
      systemConfig: createSystemConfig("dev1"),
    });
    service.processMessage("homie/5/dev1/$state", "ready", { retained: true });

    nowSpy.mockReturnValue(START_TIME + 1);
    const result = service.runWatchdogCheck();

    expect(getOutputMessages(result, Output.Lsh)).toEqual([
      expect.objectContaining({
        topic: config.serviceTopic,
        payload: { p: LshProtocol.PING },
      }),
    ]);
    expect(result.logs).toContain(
      "Requesting one bridge-level service ping to distinguish bridge health from controller silence.",
    );
  });

  it("should keep probing a never-seen configured device after the first unreachable alert", () => {
    const nowSpy = mockNow();
    nowSpy.mockReturnValue(START_TIME);

    const { service, config } = createLoadedServiceHarness({
      systemConfig: createSystemConfig("dev1"),
    });

    nowSpy.mockReturnValue(START_TIME + 1);
    const firstResult = service.runWatchdogCheck();
    expect(getOutputMessages(firstResult, Output.Lsh)).toEqual([
      expect.objectContaining({
        topic: config.serviceTopic,
        payload: { p: LshProtocol.PING },
      }),
    ]);
    expect(getAlertPayload(firstResult).event_type).toBe("device_unreachable");
    service.recordDispatchedBridgeProbe(START_TIME + 1);

    nowSpy.mockReturnValue(START_TIME + (config.pingTimeout + 2) * 1000);
    const secondResult = service.runWatchdogCheck();
    expect(getOutputMessages(secondResult, Output.Lsh)).toEqual([
      expect.objectContaining({
        topic: config.serviceTopic,
        payload: { p: LshProtocol.PING },
      }),
    ]);
    expect(secondResult.messages[Output.Alerts]).toBeUndefined();
  });

  it("should rate-limit repeated bridge probes for retained-ready baseline devices", () => {
    const nowSpy = mockNow();
    nowSpy.mockReturnValue(START_TIME);

    const { service } = createLoadedServiceHarness({
      systemConfig: createSystemConfig("dev1"),
    });
    service.processMessage("homie/5/dev1/$state", "ready", { retained: true });

    nowSpy.mockReturnValue(START_TIME + 1);
    const firstResult = service.runWatchdogCheck();
    expect(getOutputMessages(firstResult, Output.Lsh)).toHaveLength(1);

    nowSpy.mockReturnValue(START_TIME + 2);
    const secondResult = service.runWatchdogCheck();
    expect(secondResult.messages[Output.Lsh]).toBeUndefined();
    expect(secondResult.logs).not.toContain(
      "Requesting one bridge-level service ping to distinguish bridge health from controller silence.",
    );
  });

  it("should allow an immediate bridge probe retry when a queued probe is invalidated before dispatch", () => {
    const nowSpy = mockNow();
    nowSpy.mockReturnValue(START_TIME);

    const { service } = createLoadedServiceHarness({
      systemConfig: createSystemConfig("dev1"),
    });
    service.processMessage("homie/5/dev1/$state", "ready", { retained: true });

    nowSpy.mockReturnValue(START_TIME + 1);
    const firstResult = service.runWatchdogCheck();
    expect(getOutputMessages(firstResult, Output.Lsh)).toHaveLength(1);

    service.cancelQueuedBridgeProbe();

    nowSpy.mockReturnValue(START_TIME + 2);
    const secondResult = service.runWatchdogCheck();
    expect(getOutputMessages(secondResult, Output.Lsh)).toHaveLength(1);
  });

  it("should request missing snapshot data when a bridge ping confirms the controller path", () => {
    const { service, sendBridge } = createLoadedServiceHarness({
      systemConfig: createSystemConfig("dev1"),
    });
    service.processMessage("homie/5/dev1/$state", "ready", { retained: true });

    const result = sendBridge("dev1", {
      event: "service_ping_reply",
      controller_connected: true,
      runtime_synchronized: true,
      bootstrap_phase: "synced",
    });
    const payloads = getOutputMessages(result, Output.Lsh).map(
      (message) => message.payload as { p: number },
    );

    expect(payloads).toEqual([
      { p: LshProtocol.REQUEST_DETAILS },
      { p: LshProtocol.REQUEST_STATE },
    ]);
    expect(result.logs).toContain(
      "Bridge 'dev1' confirmed the controller path is up. Requesting the missing authoritative snapshot data.",
    );
  });

  describe("snapshot recovery after a live bridge reply", () => {
    const setup = () => {
      const now = mockNow().mockReturnValue(START_TIME);
      const { service, sendBridge, config } = createLoadedServiceHarness({
        systemConfig: createSystemConfig("dev1"),
      });
      const ready = () =>
        service.processMessage("homie/5/dev1/$state", "ready", { retained: true });
      ready();
      const probe = () => {
        const result = sendBridge("dev1", {
          event: "service_ping_reply",
          controller_connected: true,
          runtime_synchronized: true,
          bootstrap_phase: "synced",
        });
        return result.messages[Output.Lsh]
          ? getOutputMessages(result, Output.Lsh).map((message) => message.payload)
          : [];
      };
      const burst = [{ p: LshProtocol.REQUEST_DETAILS }, { p: LshProtocol.REQUEST_STATE }];
      expect(probe()).toEqual(burst);
      return { now, service, config, ready, probe, burst };
    };

    it.each([0, 1])("can requeue a cancelled two-frame request after %i dispatches", (count) => {
      const { service, probe, burst } = setup();
      if (count === 1) service.recordDispatchedSnapshotRecovery("dev1");
      expect(probe()).toEqual([]);
      service.cancelQueuedSnapshotRecovery("dev1");
      expect(probe()).toEqual(burst);
    });

    it("starts the retry interval when the last queued frame leaves", () => {
      const { now, service, config, probe, burst } = setup();
      const interval = config.pingTimeout * 1000;
      service.recordDispatchedSnapshotRecovery("dev1");
      const lastDispatch = START_TIME + interval + 1;
      now.mockReturnValue(lastDispatch);
      expect(probe()).toEqual([]);
      service.recordDispatchedSnapshotRecovery("dev1");
      now.mockReturnValue(lastDispatch + interval - 1);
      expect(probe()).toEqual([]);
      now.mockReturnValue(lastDispatch + interval);
      expect(probe()).toEqual(burst);
    });

    it("can request a new snapshot when a removed device returns", () => {
      const { service, ready, probe, burst } = setup();
      service.updateSystemConfig(createSystemConfig("other"));
      service.updateSystemConfig(createSystemConfig("dev1"));
      ready();
      expect(probe()).toEqual(burst);
    });
  });

  it("should avoid controller pings after a bridge reports controller_connected=false", () => {
    const nowSpy = mockNow();
    nowSpy.mockReturnValue(START_TIME);

    const { service, sendBridge } = createLoadedServiceHarness({
      systemConfig: createSystemConfig("dev1"),
    });
    service.processMessage("homie/5/dev1/$state", "ready", { retained: true });

    nowSpy.mockReturnValue(START_TIME + 1);
    service.runWatchdogCheck();
    sendBridge("dev1", {
      event: "service_ping_reply",
      controller_connected: false,
      runtime_synchronized: false,
      bootstrap_phase: "waiting_details",
    });

    nowSpy.mockReturnValue(START_TIME + 2);
    const result = service.runWatchdogCheck();
    expect(result.messages[Output.Lsh]).toBeUndefined();
    expect(result.logs).not.toContain(
      "Requesting one bridge-level service ping to distinguish bridge health from controller silence.",
    );
  });

  it("should request only state on Homie ready when details are already known", () => {
    const { sendDeviceDetails, sendHomieState } = createLoadedServiceHarness();
    sendDeviceDetails("actor1", { a: [1, 2] }, { retained: true });

    const result = sendHomieState("actor1", "ready");
    const messages = getOutputMessages(result, Output.Lsh);
    const payloads = messages.map((message) => message.payload as { p: number });

    expect(payloads).toEqual([{ p: LshProtocol.REQUEST_STATE }]);
    expect(result.logs).toContain(
      "Bridge 'actor1' is online. Requesting the missing authoritative snapshot data.",
    );
  });

  it("should emit an unhealthy alert on Homie lost across live and retained-bootstrap paths", () => {
    const cases = [
      {
        setup: ({ sendHomieState }: ReturnType<typeof createLoadedServiceHarness>) => {
          sendHomieState("actor1", "ready");
        },
      },
      {
        setup: ({ sendHomieState }: ReturnType<typeof createLoadedServiceHarness>) => {
          const retainedReadyResult = sendHomieState("actor1", "ready", { retained: true });
          expect(retainedReadyResult.stateChanged).toBe(false);
          expect(retainedReadyResult.messages[Output.Alerts]).toBeUndefined();
        },
        expectedLog:
          "Bridge 'actor1' reported a live Homie transition from retained 'ready' to live 'lost'. Treating it as an offline event.",
      },
    ];

    for (const { setup, expectedLog } of cases) {
      const harness = createLoadedServiceHarness();
      setup(harness);

      const result = harness.sendHomieState("actor1", "lost");

      if (expectedLog) {
        expect(result.logs).toContain(expectedLog);
        expect(getAlertPayload(result).status).toBe("unhealthy");
      } else {
        expect(getAlertPayload(result).message).toContain("Alert");
      }
      expect(getAlertPayload(result).event_type).toBe("device_lifecycle_offline");
      expect(getAlertPayload(result).event_source).toBe("homie_lifecycle");
    }
  });

  it.each([
    { active: [], silent: ["device-sender", "actor1", "device-silent"] },
    { active: ["actor1"], silent: ["device-sender", "device-silent"] },
    { active: ["device-sender", "actor1"], silent: ["device-silent"] },
  ])("pings only silent devices in configuration order ($silent)", ({ active, silent }) => {
    const nowSpy = mockNow();
    nowSpy.mockReturnValue(START_TIME);
    const { setDeviceOnline, sendEvents, service } = createLoadedServiceHarness();
    for (const id of ["device-sender", "actor1", "device-silent"]) setDeviceOnline(id);
    nowSpy.mockReturnValue(START_TIME + 3500);
    for (const id of active) sendEvents(id, { p: LshProtocol.PING });

    nowSpy.mockReturnValue(START_TIME + 4001);
    const result = service.runWatchdogCheck();
    const messages = getOutputMessages(result, Output.Lsh);
    expect(messages.map((m) => m.topic)).toEqual(silent.map((id) => `LSH/${id}/IN`));
    expect(messages.map((m) => (m.payload as { p: number }).p)).toEqual(
      silent.map(() => LshProtocol.PING),
    );
    expect(result.staggerLshMessages).toBe(silent.length > 1 ? true : undefined);
  });

  it("should not mark a device stale before its queued watchdog ping is actually dispatched", () => {
    const nowSpy = mockNow();
    nowSpy.mockReturnValue(START_TIME);

    const { service, setDeviceOnline } = createLoadedServiceHarness({
      systemConfig: createSystemConfig("dev1"),
    });
    setDeviceOnline("dev1");

    nowSpy.mockReturnValue(START_TIME + 4000);
    const firstResult = service.runWatchdogCheck();
    expect(getOutputMessages(firstResult, Output.Lsh)).toHaveLength(1);

    nowSpy.mockReturnValue(START_TIME + 9000);
    const secondResult = service.runWatchdogCheck();
    expect(secondResult.messages[Output.Lsh]).toBeUndefined();
    expect(secondResult.messages[Output.Alerts]).toBeUndefined();
  });

  it("should do nothing when watchdog runs with no configured devices", () => {
    const { service } = createLoadedServiceHarness({
      systemConfig: createSystemConfig(),
    });

    expect(service.runWatchdogCheck()).toEqual({
      messages: {},
      logs: [],
      warnings: [],
      errors: [],
      registryChanged: false,
      stateChanged: false,
    });
  });

  it("alerts once after dispatch and avoids duplicate probes until the retry leaves the queue", () => {
    const nowSpy = mockNow();
    nowSpy.mockReturnValue(START_TIME);

    const { setDeviceOnline, service, config } = createLoadedServiceHarness({
      systemConfig: createSystemConfig("dev1"),
    });
    setDeviceOnline("dev1");

    nowSpy.mockReturnValue(START_TIME + (config.interrogateThreshold + 1) * 1000);
    expect(getOutputMessages(service.runWatchdogCheck(), Output.Lsh)).toHaveLength(1);
    service.recordDispatchedControllerPing(
      "dev1",
      START_TIME + (config.interrogateThreshold + 1) * 1000,
    );

    nowSpy.mockReturnValue(
      START_TIME + (config.interrogateThreshold + config.pingTimeout + 2) * 1000,
    );
    const result = service.runWatchdogCheck();
    const messages = getOutputMessages(result, Output.Lsh);

    expect(getAlertPayload(result).message).toContain("No response to ping");
    expect(getAlertPayload(result).event_type).toBe("device_unreachable");
    expect(getAlertPayload(result).event_source).toBe("watchdog");
    expect(messages).toHaveLength(2);
    expect(messages.map((message) => message.topic)).toEqual([config.serviceTopic, "LSH/dev1/IN"]);
    expect(messages.map((message) => (message.payload as { p: number }).p)).toEqual([
      LshProtocol.PING,
      LshProtocol.PING,
    ]);
    expect(result.staggerLshMessages).toBe(true);

    const staleAt = START_TIME + (config.interrogateThreshold + config.pingTimeout + 2) * 1000;
    for (const delay of [500, 1000, (config.pingTimeout + 2) * 1000]) {
      nowSpy.mockReturnValue(staleAt + delay);
      const queued = service.runWatchdogCheck();
      expect(queued.messages[Output.Alerts]).toBeUndefined();
      expect(queued.messages[Output.Lsh]).toBeUndefined();
    }
  });

  it("should not treat non-liveness traffic as live watchdog activity", () => {
    const cases = [
      ({ service }: ReturnType<typeof createLoadedServiceHarness>) => {
        service.processMessage(
          "homie/5/dev1/$description",
          JSON.stringify({
            homie: "5.0",
            version: 5,
            name: "dev1",
            nodes: {},
          }),
          { retained: true },
        );
      },
      ({ sendBridge }: ReturnType<typeof createLoadedServiceHarness>) => {
        sendBridge("dev1", {
          event: "diagnostic",
          kind: "mqtt_queue_overflow",
          dropped_device_commands: 1,
        });
      },
      ({ service, validators }: ReturnType<typeof createLoadedServiceHarness>) => {
        validators.validateAnyEventsTopic.mockReturnValue(false);
        validators.validateAnyEventsTopic.errors = [createAjvError("must match schema")];
        service.processMessage("LSH/dev1/events", { p: 999 });
      },
    ];

    for (const touch of cases) {
      const nowSpy = mockNow();
      nowSpy.mockReturnValue(START_TIME);

      const harness = createLoadedServiceHarness({
        systemConfig: createSystemConfig("dev1"),
      });
      harness.setDeviceOnline("dev1");

      nowSpy.mockReturnValue(START_TIME + (harness.config.interrogateThreshold + 1) * 1000);
      harness.service.runWatchdogCheck();
      harness.service.recordDispatchedControllerPing(
        "dev1",
        START_TIME + (harness.config.interrogateThreshold + 1) * 1000,
      );

      touch(harness);

      nowSpy.mockReturnValue(
        START_TIME + (harness.config.interrogateThreshold + harness.config.pingTimeout + 2) * 1000,
      );
      const result = harness.service.runWatchdogCheck();

      expect(getAlertPayload(result).message).toContain("No response to ping");
      expect(getOutputMessages(result, Output.Lsh).map((message) => message.topic)).toEqual([
        harness.config.serviceTopic,
        "LSH/dev1/IN",
      ]);

      nowSpy.mockRestore();
    }
  });

  it("should warn about unhandled but valid live events without silently swallowing them", () => {
    const nowSpy = mockNow();
    nowSpy.mockReturnValue(START_TIME);

    const { setDeviceOnline, service, config, validators } = createLoadedServiceHarness({
      systemConfig: createSystemConfig("dev1"),
    });
    setDeviceOnline("dev1");

    nowSpy.mockReturnValue(START_TIME + (config.interrogateThreshold + 1) * 1000);
    service.runWatchdogCheck();
    service.recordDispatchedControllerPing(
      "dev1",
      START_TIME + (config.interrogateThreshold + 1) * 1000,
    );

    validators.validateAnyEventsTopic.mockReturnValue(true);
    const eventResult = service.processMessage("LSH/dev1/events", { p: 999 });

    expect(eventResult.warnings).toContain(
      "Unhandled 'events' payload from dev1: protocol id '999'.",
    );

    nowSpy.mockReturnValue(
      START_TIME + (config.interrogateThreshold + config.pingTimeout + 2) * 1000,
    );
    const result = service.runWatchdogCheck();

    expect(getAlertPayload(result).message).toContain("No response to ping");
    expect(getOutputMessages(result, Output.Lsh).map((message) => message.topic)).toEqual([
      config.serviceTopic,
      "LSH/dev1/IN",
    ]);
  });

  it("should emit only one bridge probe even when multiple devices become stale together", () => {
    const nowSpy = mockNow();
    nowSpy.mockReturnValue(START_TIME);

    const { setDeviceOnline, service, config } = createLoadedServiceHarness({
      systemConfig: createSystemConfig("dev1", "dev2"),
    });
    setDeviceOnline("dev1");
    setDeviceOnline("dev2");

    nowSpy.mockReturnValue(START_TIME + (config.interrogateThreshold + 1) * 1000);
    service.runWatchdogCheck();
    service.recordDispatchedControllerPing(
      "dev1",
      START_TIME + (config.interrogateThreshold + 1) * 1000,
    );
    service.recordDispatchedControllerPing(
      "dev2",
      START_TIME + (config.interrogateThreshold + 1) * 1000,
    );

    nowSpy.mockReturnValue(
      START_TIME + (config.interrogateThreshold + config.pingTimeout + 2) * 1000,
    );
    const result = service.runWatchdogCheck();
    const messages = getOutputMessages(result, Output.Lsh);

    expect(messages).toHaveLength(3);
    expect(messages.map((message) => message.topic)).toEqual([
      config.serviceTopic,
      "LSH/dev1/IN",
      "LSH/dev2/IN",
    ]);
    expect(result.staggerLshMessages).toBe(true);
  });

  it("should not re-mark a recently disconnected device as healthy during watchdog checks", () => {
    const nowSpy = mockNow();
    nowSpy.mockReturnValue(START_TIME);

    const { setDeviceOnline, sendHomieState, service } = createLoadedServiceHarness({
      systemConfig: createSystemConfig("dev1"),
    });
    setDeviceOnline("dev1");
    sendHomieState("dev1", "lost");

    nowSpy.mockReturnValue(START_TIME + 1000);
    const result = service.runWatchdogCheck();

    expect(getOutputMessages(result, Output.Lsh)).toEqual([
      expect.objectContaining({
        topic: "LSH/Node-RED/SRV",
        payload: { p: LshProtocol.PING },
      }),
    ]);
    expect(service.getDeviceRegistry().dev1.connected).toBe(false);
    expect(service.getDeviceRegistry().dev1.isHealthy).toBe(false);
  });

  it("should stop alerting repeatedly once a missing device has already been alerted", () => {
    const { service } = createLoadedServiceHarness({
      systemConfig: createSystemConfig("dev1"),
    });

    const firstResult = service.runWatchdogCheck();
    const secondResult = service.runWatchdogCheck();

    expect(getAlertPayload(firstResult).message).toContain("Never seen");
    expect(getAlertPayload(firstResult).event_type).toBe("device_unreachable");
    expect(getAlertPayload(firstResult).event_source).toBe("watchdog");
    expect(secondResult.messages).toEqual({});
  });

  it("should log redundant ping responses without emitting a recovery alert", () => {
    const nowSpy = mockNow();
    nowSpy.mockReturnValue(START_TIME);

    const { setDeviceOnline, sendEvents } = createLoadedServiceHarness();
    setDeviceOnline("device-sender");

    nowSpy.mockReturnValue(START_TIME + 1000);
    const result = sendEvents("device-sender", { p: LshProtocol.PING });

    expect(result.logs).toContain("Received ping response from 'device-sender'.");
    expect(result.messages[Output.Alerts]).toBeUndefined();
    expect(result.messages[Output.Lsh]).toBeUndefined();
  });

  it("should emit a recovery alert when an unseen device answers a ping", () => {
    const nowSpy = mockNow();
    nowSpy.mockReturnValue(START_TIME);

    const { sendEvents, service } = createLoadedServiceHarness({
      systemConfig: createSystemConfig("dev1"),
    });

    const result = sendEvents("dev1", { p: LshProtocol.PING });

    expect(result.stateChanged).toBe(true);
    expect(result.logs).toContain("Device 'dev1' is now responsive.");
    expect(result.logs).toContain("Device 'dev1' is healthy again after ping response.");
    expect(result.logs).toContain(
      "Device 'dev1' is missing device details. Requesting details and state.",
    );
    expect(getAlertPayload(result).status).toBe("healthy");
    expect(getAlertPayload(result).event_type).toBe("device_recovered");
    expect(getAlertPayload(result).event_source).toBe("watchdog");
    expect(service.getDeviceRegistry().dev1.connected).toBe(true);
    expect(service.getDeviceRegistry().dev1.isHealthy).toBe(true);
    expect(getOutputMessages(result, Output.Lsh).map((message) => message.payload)).toEqual([
      { p: LshProtocol.REQUEST_DETAILS },
      { p: LshProtocol.REQUEST_STATE },
    ]);
  });

  it("should request only state when a ping response arrives after details but before state", () => {
    const { sendDeviceDetails, sendEvents, service } = createLoadedServiceHarness({
      systemConfig: createSystemConfig("dev1"),
    });
    sendDeviceDetails("dev1", { a: [1, 2] });

    const result = sendEvents("dev1", { p: LshProtocol.PING });

    expect(service.getDeviceRegistry().dev1.connected).toBe(true);
    expect(result.logs).toContain(
      "Device 'dev1' is missing an authoritative actuator state. Requesting state.",
    );
    expect(getOutputMessages(result, Output.Lsh).map((message) => message.payload)).toEqual([
      { p: LshProtocol.REQUEST_STATE },
    ]);
  });

  it("should reject a boot payload on the events topic", () => {
    const { config, service, validators } = createLoadedServiceHarness();
    const invalidBootPayload: unknown = {
      p: LshProtocol.BOOT_NOTIFICATION,
    };
    validators.validateAnyEventsTopic.mockReturnValue(false);
    validators.validateAnyEventsTopic.errors = [
      createAjvError("must match exactly one schema in oneOf"),
    ];

    const result = service.processMessage(`${config.lshBasePath}actor1/events`, invalidBootPayload);

    expect(result.warnings[0]).toContain("Invalid 'events' payload from actor1:");
    expect(result.warnings[0]).toContain("must match exactly one schema in oneOf");
    expect(result.stateChanged).toBe(false);
    expect(result.messages).toEqual({});
  });
});

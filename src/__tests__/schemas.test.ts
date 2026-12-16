import { createAppValidators, validateSystemConfigOrThrow } from "../schemas";
import { ClickType, LSH_WIRE_PROTOCOL_MAJOR, LshProtocol } from "../types";

describe("schemas", () => {
  const validators = createAppValidators();
  it("reports the exact secondary actor that contains only whitespace", () => {
    const action = { id: 1, otherActors: ["living room", " \t"] };
    const config = { devices: [{ name: "panel", longClickButtons: [action] }] };
    expect(() => validateSystemConfigOrThrow(config)).toThrow(
      "/devices/0/longClickButtons/0/otherActors/1",
    );
    action.otherActors.pop();
    expect(() => validateSystemConfigOrThrow(config)).not.toThrow();
  });
  const documentedBridgeDiagnosticCounters = [
    "pending_ms",
    "mutation_count",
    "dropped_device_commands",
    "dropped_service_commands",
    "rejected_retained_commands",
    "rejected_oversize_commands",
    "rejected_fragmented_commands",
    "rejected_malformed_commands",
    "rejected_controller_event_commands",
    "rejected_unsupported_forward_commands",
    "rejected_homie_desync_commands",
    "rejected_homie_invalid_payload_commands",
    "rejected_homie_stage_failed_commands",
  ] as const;

  it("accepts up to 32 packed bytes before topology is available", () => {
    for (const count of [0, 1, 32, 33]) {
      expect(validators.validateActuatorStates({ p: 2, s: Array<number>(count).fill(0) })).toBe(
        count <= 32,
      );
    }
  });

  it("rejects duplicate identifiers across config and details payloads", () => {
    const duplicateCases = [
      () =>
        validators.validateSystemConfig({
          devices: [{ name: "c1" }, { name: "c1" }],
        }),
      () =>
        validators.validateSystemConfig({
          devices: [{ name: "Foo" }, { name: "foo" }],
        }),
      () =>
        validators.validateSystemConfig({
          devices: [
            {
              name: "c1",
              longClickButtons: [
                {
                  id: 1,
                  actors: [{ name: "actor-1", allActuators: true, actuators: [] }],
                },
                {
                  id: 1,
                  actors: [{ name: "actor-2", allActuators: true, actuators: [] }],
                },
              ],
            },
            { name: "actor-1" },
            { name: "actor-2" },
          ],
        }),
      () =>
        validators.validateSystemConfig({
          devices: [
            {
              name: "c1",
              longClickButtons: [
                {
                  id: 1,
                  actors: [
                    { name: "actor-1", allActuators: false, actuators: [1] },
                    { name: "actor-1", allActuators: true, actuators: [] },
                  ],
                  otherActors: [],
                },
              ],
            },
            { name: "actor-1" },
          ],
        }),
      () =>
        validators.validateDeviceDetails({
          p: LshProtocol.DEVICE_DETAILS,
          v: LSH_WIRE_PROTOCOL_MAJOR,
          n: "c1",
          a: [1, 1],
          b: [7, 7],
        }),
    ];

    for (const validate of duplicateCases) {
      expect(validate()).toBe(false);
    }
  });

  it("rejects additional properties on LSH payloads", () => {
    const detailsValid = validators.validateDeviceDetails({
      p: LshProtocol.DEVICE_DETAILS,
      v: LSH_WIRE_PROTOCOL_MAJOR,
      n: "c1",
      a: [1],
      b: [7],
      extra: true,
    });

    const eventsValid = validators.validateAnyEventsTopic({
      p: LshProtocol.NETWORK_CLICK_REQUEST,
      c: 1,
      i: 7,
      t: ClickType.Long,
      extra: true,
    });

    expect(detailsValid).toBe(false);
    expect(eventsValid).toBe(false);
  });

  it("rejects details payloads without the handshake protocol major", () => {
    const isValid = validators.validateDeviceDetails({
      p: LshProtocol.DEVICE_DETAILS,
      n: "c1",
      a: [1],
      b: [7],
    });

    expect(isValid).toBe(false);
  });

  it("rejects network click payloads without a correlation ID", () => {
    const isValid = validators.validateAnyEventsTopic({
      p: LshProtocol.NETWORK_CLICK_REQUEST,
      i: 7,
      t: ClickType.Long,
    });

    expect(isValid).toBe(false);
  });

  it("rejects zero-valued IDs in configs and protocol payloads", () => {
    const configValid = validators.validateSystemConfig({
      devices: [
        {
          name: "c1",
          longClickButtons: [
            {
              id: 0,
              actors: [{ name: "actor-1", allActuators: true, actuators: [] }],
            },
          ],
        },
        { name: "actor-1" },
      ],
    });
    const detailsValid = validators.validateDeviceDetails({
      p: LshProtocol.DEVICE_DETAILS,
      v: LSH_WIRE_PROTOCOL_MAJOR,
      n: "c1",
      a: [0],
      b: [7],
    });
    const eventsValid = validators.validateAnyEventsTopic({
      p: LshProtocol.NETWORK_CLICK_REQUEST,
      c: 0,
      i: 7,
      t: ClickType.Long,
    });

    expect(configValid).toBe(false);
    expect(detailsValid).toBe(false);
    expect(eventsValid).toBe(false);
  });

  it("accepts empty bitpacked state payloads for zero-actuator devices", () => {
    const isValid = validators.validateActuatorStates({
      p: LshProtocol.ACTUATORS_STATE,
      s: [],
    });

    expect(isValid).toBe(true);
  });

  it("accepts bridge-local diagnostic payloads on the bridge topic", () => {
    const isValid = validators.validateAnyBridgeTopic({
      event: "diagnostic",
      kind: "mqtt_queue_overflow",
      dropped_device_commands: 2,
      blocked_inflight_dequeues: 3,
      inflight_slots: 1,
      rejected_controller_event_commands: 1,
      rejected_unsupported_forward_commands: 1,
      rejected_homie_desync_commands: 1,
      extra_future_field: true,
    });

    expect(isValid).toBe(true);
  });

  it("rejects negative values for documented bridge diagnostic counters", () => {
    for (const counterName of documentedBridgeDiagnosticCounters) {
      const isValid = validators.validateAnyBridgeTopic({
        event: "diagnostic",
        kind: "mqtt_queue_overflow",
        [counterName]: -1,
      });

      expect(isValid).toBe(false);
    }
  });

  it("accepts service ping replies on the bridge topic", () => {
    const isValid = validators.validateAnyBridgeTopic({
      event: "service_ping_reply",
      controller_connected: true,
      runtime_synchronized: true,
      bootstrap_phase: "runtime_ready",
      extra_future_field: true,
    });

    expect(isValid).toBe(true);
  });

  it("rejects non-array containers for click button configuration", () => {
    expect(
      validators.validateSystemConfig({
        devices: [
          {
            name: "c1",
            longClickButtons: {},
          },
        ],
      }),
    ).toBe(false);
  });

  it("rejects device names that are not valid MQTT topic segments", () => {
    const invalidNames = ["bad/name", "bad+name", "bad#name", "bad name", "bad_name", "Bad"];
    expect(validators.validateSystemConfig({ devices: [{ name: "-hall--lights-" }] })).toBe(true);

    for (const name of invalidNames) {
      const isValid = validators.validateSystemConfig({
        devices: [{ name }],
      });

      expect(isValid).toBe(false);
    }
  });

  it("accepts button actions that omit otherActors when LSH actors are present", () => {
    const isValid = validators.validateSystemConfig({
      devices: [
        {
          name: "c1",
          longClickButtons: [
            {
              id: 1,
              actors: [{ name: "actor-1", allActuators: true, actuators: [] }],
            },
          ],
        },
        { name: "actor-1" },
      ],
    });

    expect(isValid).toBe(true);
  });

  it("rejects button actions with no targets at all", () => {
    const isValid = validators.validateSystemConfig({
      devices: [
        {
          name: "c1",
          longClickButtons: [{ id: 1 }],
        },
      ],
    });

    expect(isValid).toBe(false);
  });

  it("rejects actor references that do not match configured devices exactly", () => {
    const unknownActorValid = validators.validateSystemConfig({
      devices: [
        {
          name: "sender",
          longClickButtons: [
            {
              id: 1,
              actors: [{ name: "ghost", allActuators: true, actuators: [] }],
            },
          ],
        },
      ],
    });

    const wrongCaseActorValid = validators.validateSystemConfig({
      devices: [
        {
          name: "sender",
          longClickButtons: [
            {
              id: 1,
              actors: [{ name: "Actor-1", allActuators: true, actuators: [] }],
            },
          ],
        },
        { name: "actor-1" },
      ],
    });

    expect(unknownActorValid).toBe(false);
    expect(wrongCaseActorValid).toBe(false);
  });

  it("enforces exact actuator targeting semantics for actors", () => {
    const missingActuatorListValid = validators.validateSystemConfig({
      devices: [
        {
          name: "sender",
          longClickButtons: [
            {
              id: 1,
              actors: [{ name: "actor-1", allActuators: false }],
            },
          ],
        },
        { name: "actor-1" },
      ],
    });

    const duplicateActuatorsValid = validators.validateSystemConfig({
      devices: [
        {
          name: "sender",
          longClickButtons: [
            {
              id: 1,
              actors: [{ name: "actor-1", allActuators: false, actuators: [1, 1] }],
            },
          ],
        },
        { name: "actor-1" },
      ],
    });

    const allActuatorsWithListValid = validators.validateSystemConfig({
      devices: [
        {
          name: "sender",
          longClickButtons: [
            {
              id: 1,
              actors: [{ name: "actor-1", allActuators: true, actuators: [1] }],
            },
          ],
        },
        { name: "actor-1" },
      ],
    });

    const explicitSingleActuatorValid = validators.validateSystemConfig({
      devices: [
        {
          name: "sender",
          longClickButtons: [
            {
              id: 1,
              actors: [{ name: "actor-1", allActuators: false, actuators: [1] }],
            },
          ],
        },
        { name: "actor-1" },
      ],
    });

    expect(missingActuatorListValid).toBe(false);
    expect(duplicateActuatorsValid).toBe(false);
    expect(allActuatorsWithListValid).toBe(false);
    expect(explicitSingleActuatorValid).toBe(true);
  });

  it("rejects obsolete Home Assistant discovery overrides in system config", () => {
    const isValid = validators.validateSystemConfig({
      devices: [
        {
          name: "c1",
          haDiscovery: {
            deviceName: "Kitchen Board",
          },
        },
      ],
    });

    expect(isValid).toBe(false);
  });
});

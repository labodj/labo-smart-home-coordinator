# Configuration

The coordinator has one required configuration object: `systemConfig`.

It describes the devices that belong to the LSH installation and the long-click
actions the coordinator should execute. MQTT paths, timing and protocol settings
are runtime options, not part of this file.

Keep this file focused. It is not a general automation language; Home Assistant
entities, dashboards, and presentation details belong in the integration layer.
This file only answers: which LSH devices exist, and what should a long click
mean?

## Mental Model

Think of the config as a small map of the house:

- `devices` says which LSH controllers exist.
- `longClickButtons` says what a normal long click should do.
- `superLongClickButtons` says what a super-long click should do.
- `actors` are LSH targets controlled directly by this coordinator.
- `otherActors` are external targets emitted as generic intents.

The coordinator does not infer actions from device names. It executes the action
map you give it, and it rejects actions when target state is not
authoritative.

## Minimal Valid Config

This is enough to monitor one device:

```json
{
  "devices": [
    {
      "name": "ingresso"
    }
  ]
}
```

The device name must match the MQTT topic segment. With the default `LSH/` base
path, device `ingresso` publishes on topics such as `LSH/ingresso/state`.

At this stage no button controls anything yet. The coordinator will subscribe,
track lifecycle, validate snapshots and run health checks for the device.

## Long-click example

Save this JSON in your system config file. Button 1 on `ingresso` controls
all actuators on `cucina` using `"actuators": "all"`. Both device names must
match their MQTT topic segments. The optional `otherActors` entry emits an
intent for the external lamp.

```json
{
  "devices": [
    {
      "name": "ingresso",
      "longClickButtons": [
        {
          "id": 1,
          "actors": [
            {
              "name": "cucina",
              "actuators": "all"
            }
          ],
          "otherActors": ["zigbee_table_lamp"]
        }
      ]
    },
    {
      "name": "cucina"
    }
  ]
}
```

## Device Entries

Each `devices[]` entry accepts:

| Field                   | Required | Meaning                                         |
| ----------------------- | -------- | ----------------------------------------------- |
| `name`                  | yes      | Device id and MQTT topic segment.               |
| `longClickButtons`      | no       | Actions for long-click events from this device. |
| `superLongClickButtons` | no       | Actions for super-long-click events from it.    |

Device names are intentionally strict. They must be single MQTT topic segments,
using letters, digits, `_` or `-`. Names are checked case-insensitively, so
`Cucina` and `cucina` cannot coexist.

This strictness keeps MQTT topic generation deterministic. A config typo should
fail clearly at startup instead of creating a half-working topic tree.

## Button Actions

A button action accepts:

| Field         | Required | Meaning                                      |
| ------------- | -------- | -------------------------------------------- |
| `id`          | yes      | Physical button id reported by the device.   |
| `actors`      | no       | LSH targets to control.                      |
| `otherActors` | no       | External targets emitted as generic intents. |

At least one target must exist across `actors` and `otherActors`.

## LSH Actors

An `actor` targets another configured LSH device.

```json
{
  "name": "cucina",
  "actuators": [1, 2, 3]
}
```

Rules:

- `name` must match a configured device.
- `actuators` is required. Use `"all"` for every output on the device,
  including outputs protected from a local general shutdown. Use a non-empty
  array of distinct numeric IDs to select specific outputs, for example `[1, 3]`.
- List each LSH device once per button action.

A long press toggles the group using the current states. A super-long press
turns the selected outputs off. A partial selection needs a current snapshot
so the other outputs keep their state. The coordinator checks the targets
again at confirmation.

## Other Actors

`otherActors` are intentionally simple names:

```json
{
  "id": 2,
  "otherActors": ["bedside_lamp", "holiday_tree"]
}
```

When the click runs, the coordinator emits:

```json
{
  "otherActors": ["bedside_lamp", "holiday_tree"],
  "stateToSet": true
}
```

If you use the CLI/MQTT adapter, configure `--other-actors-topic` and the
intent is published there. If you embed the library, listen to the
`otherActors` event and translate the intent to your own integration.

The coordinator can also receive an optional `otherActorStateReader` from
library consumers. That lets it read current external actor state when deciding
toggle direction, without binding this package to Home Assistant, Zigbee2MQTT,
Tasmota, or any other integration.

If you do not provide an external state reader, `otherActors` still work as
one-way intents when the coordinator can derive the desired state from LSH
targets. External-only toggles need state feedback. If a reader throws or
returns an unknown value, the coordinator warns and counts only the other
known states. A super-long press can still send an unconditional OFF.

## Runtime Options

The common runtime options are:

| Option                 | Default            | Meaning                                      |
| ---------------------- | ------------------ | -------------------------------------------- |
| `homieBasePath`        | `homie/5/`         | Single Homie domain followed by `/5/`.       |
| `lshBasePath`          | `LSH/`             | LSH device topic base path.                  |
| `serviceTopic`         | `LSH/Node-RED/SRV` | Bridge-wide service topic.                   |
| `protocol`             | `json`             | LSH command payload protocol.                |
| `otherDevicesPrefix`   | `other_devices`    | Prefix used by external actor state readers. |
| `clickTimeout`         | `2`                | Seconds before a click transaction expires.  |
| `clickCleanupInterval` | `30`               | Seconds between expired-click cleanup runs.  |
| `watchdogInterval`     | `60`               | Seconds between health checks.               |
| `interrogateThreshold` | `120`              | Silence before sending a probe.              |
| `pingTimeout`          | `3`                | Seconds to wait for a ping reply.            |
| `initialStateTimeout`  | `2`                | Startup snapshot replay window.              |

MQTT base paths must end with `/`, contain no empty topic segment and contain no
MQTT wildcards. Publish topics such as `serviceTopic` must be concrete topics
and must not end with `/`.

The runtime generates subscriptions itself, so wildcard base paths are rejected.
That keeps parsing, recovery and diagnostics unambiguous.

## Examples

The package includes two strict JSON examples:

- `examples/system-config.minimal.json`
- `examples/system-config.multi-device.json`

They are intentionally small. Start from them, then add only the actions your
installation really needs.

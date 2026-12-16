# Labo Smart Home · Coordinator

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/labodj/labo-smart-home-coordinator/main/assets/lsh-coordinator-dark.webp">
  <img align="right" width="100" height="100" alt="" src="https://raw.githubusercontent.com/labodj/labo-smart-home-coordinator/main/assets/lsh-coordinator.webp">
</picture>

[![npm](https://img.shields.io/npm/v/labo-smart-home-coordinator.svg)](https://www.npmjs.com/package/labo-smart-home-coordinator)
[![CI](https://github.com/labodj/labo-smart-home-coordinator/actions/workflows/ci.yaml/badge.svg?branch=main)](https://github.com/labodj/labo-smart-home-coordinator/actions/workflows/ci.yaml)
[![Latest Release](https://img.shields.io/github/v/release/labodj/labo-smart-home-coordinator?display_name=tag&sort=semver)](https://github.com/labodj/labo-smart-home-coordinator/releases/latest)

**[Start with Labo Smart Home](https://github.com/labodj/labo-smart-home#quick-start)** · [Command reference](https://github.com/labodj/labo-smart-home/blob/main/COMMANDS.md)

Use the standalone coordinator to let a long press in one room switch a light in another. Skip it for local buttons or if Node-RED already runs LSH logic for these devices.

**Try it offline.** Simulate a long press in the hall and see the kitchen light command. This requires Node.js and the package. It runs in memory with no broker, hardware or configuration files.

```bash
npx labo-smart-home-coordinator --demo
```

**Try a distributed action.** Configure [two rooms and a long press](https://github.com/labodj/labo-smart-home/blob/main/examples/README.md#control-another-room). With Node.js installed, validate the generated file from the installation folder.

```bash
npx labo-smart-home-coordinator --stack generated/lsh-stack-config.json --validate-config
```

To enable actions on a test broker running on this computer, start the service.

```bash
npx labo-smart-home-coordinator --broker mqtt://localhost:1883 --stack generated/lsh-stack-config.json
```

Check that both controllers appear, then hold the hall button and watch the other room's light. For authentication and service options see [Run it from the CLI](#run-it-from-the-cli).

## Why This Exists

LSH devices already publish their configuration, state, Homie lifecycle, and
click events over MQTT. This package adds the focused runtime that coordinates
across devices and rejects actions when the required state is not reliable.

It keeps that responsibility focused:

- the config names the LSH devices and the click actions you want;
- the coordinator checks whether target state is fresh enough to act;
- LSH commands, alerts, and external actor intents stay separate;
- Home Assistant entities, dashboards, and integration-specific commands remain
  outside the core runtime.

You can run it as a CLI process, embed it in a Node.js service, or use it
through the Node-RED wrapper package.

## Install

Install [Node.js LTS](https://nodejs.org/en/download) with npm (the package supports Node.js 18 or newer). Open a
terminal in a new directory and run:

```bash
npm init -y
npm install labo-smart-home-coordinator
```

## Run It from the CLI

For an installation made by the optional [launcher](https://github.com/labodj/labo-smart-home#quick-start),
use `--stack generated/lsh-stack-config.json`. This reads the devices,
actions, topics, timeouts, codec and subscription QoS together. The
deployment file must use `lsh-stack-config/v2`.

To use the Coordinator independently, save this as `system-config.json`
in the directory where you installed the package.

```json
{ "devices": [{ "name": "panel" }] }
```

Check the file offline:

```bash
npx labo-smart-home-coordinator --config ./system-config.json --validate-config
```

A successful check prints `"valid": true`. To start coordination, point the CLI
at the MQTT broker used by your bridges. This example uses a broker running on
the same computer:

```bash
npx labo-smart-home-coordinator --broker mqtt://localhost:1883 --config ./system-config.json
```

Use the names of your own devices before running against an installation. If
Node-RED already runs the coordinator for those devices, use that instance.

For an authenticated broker, set `LSH_COORDINATOR_USERNAME` and
`LSH_COORDINATOR_PASSWORD` in the process environment. For example, with MQTT v5:

```bash
npx labo-smart-home-coordinator \
  --broker mqtt://192.168.1.20:1883 \
  --mqtt-version 5 \
  --config ./system-config.json
```

TLS and mutual TLS are supported:

```bash
npx labo-smart-home-coordinator \
  --broker mqtts://mqtt.example.net:8883 \
  --ca ./certs/ca.pem \
  --cert ./certs/client.crt \
  --key ./certs/client.key \
  --config ./system-config.json
```

## Use It as a Library

Use the transport-agnostic runtime when your application already owns MQTT or
wants to feed messages from another source. In the example below, your app supplies
`systemConfig` (the parsed JSON file), its connected `mqttClient` and the
`routeExternalActors` handler for any non-LSH targets:

```ts
import { LaboSmartHomeCoordinator } from "labo-smart-home-coordinator";

const coordinator = new LaboSmartHomeCoordinator({
  systemConfig,
  homieBasePath: "homie/5/",
  lshBasePath: "LSH/",
});

coordinator.on("mqtt", ({ topic, payload, qos, retain }) => {
  if (!topic) return;
  const data =
    typeof payload === "string" || Buffer.isBuffer(payload) ? payload : JSON.stringify(payload);
  mqttClient.publish(topic, data, { qos: qos ?? 0, retain: retain === true });
});
coordinator.on("alert", (alert) => console.warn(alert.message));
coordinator.on("otherActors", (command) => routeExternalActors(command));

await coordinator.start();
await coordinator.processMqttMessage({
  topic: "LSH/cucina/state",
  payload: { p: 2, s: [1] },
});
```

Use the MQTT adapter when you want the package to own the broker connection:

```ts
import { LaboSmartHomeCoordinatorMqtt } from "labo-smart-home-coordinator/mqtt";

const runtime = new LaboSmartHomeCoordinatorMqtt({
  brokerUrl: "mqtt://localhost:1883",
  systemConfig,
  otherActorsTopic: "home/other-actors/commands",
  alertsTopic: "home/alerts",
});

await runtime.start();
```

## Minimal Config

The one-device file above is enough for monitoring. To coordinate a button across
two devices, add their names and the action to the same file:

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
              "allActuators": true,
              "actuators": []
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

That means: when device `ingresso` reports a long click on button `1`, toggle
all actuators on device `cucina` and also emit an intent for
`zigbee_table_lamp`.

## Runtime Behavior

The coordinator is conservative by design. It reuses retained `conf` and
`state` snapshots, but it does not treat retained lifecycle traffic as proof
that a device is alive right now. A distributed click is confirmed only when the
target state is authoritative, and recovery probes are rate-limited so an
unreachable device does not flood the broker.

It subscribes to `conf`, `state`, `events`, `bridge`, and Homie `$state` topics
for every configured device. It publishes LSH commands to device `IN` topics and
bridge-wide probes to the configured service topic. Keep the service, alert
and external actor topics distinct from each other and from those device
channels. Invalid changes leave the active configuration in place.

Use `--validate-config`, `--print-effective-config`, or
`--explain-subscriptions` to inspect a generated config without connecting to
MQTT. The subscription QoS policy is configurable through `subscriptionQos` in
library mode or the `--qos-*` CLI flags. Send `SIGHUP` to the standalone CLI
process to reload devices and actions without reconnecting MQTT.
Restart to pick up changed stack options such as timing or topic paths.

## Documentation

The full documentation map lives in
[DOCS.md](https://github.com/labodj/labo-smart-home-coordinator/blob/main/DOCS.md).
Start there for configuration, CLI options, embedding, MQTT behavior, and the
lifecycle contract.

The Node-RED sibling is
[`node-red-contrib-lsh-logic`](https://flows.nodered.org/node/node-red-contrib-lsh-logic).
It wraps this runtime with Node-RED editor fields, context access, dynamic MQTT
subscriptions, and physical outputs.

## Maintainer Notes

The local quality gate runs type checking, linting, Markdown checks, formatting
checks, package validation, coverage, and a production dependency audit:

```bash
npm ci
npm run check
```

The standalone suite checks the vendored protocol and wire vectors. Run
`npm run test:contract` to compare the installed protocol snapshots with the Core and Bridge. Place
`lsh-core` and `lsh-bridge` beside this checkout or set `LSH_CORE_ROOT` and
`LSH_BRIDGE_ROOT` to their paths. Tag and manual CI runs pin both
firmware revisions. Ordinary checks use the local protocol snapshot.

## License

Apache-2.0. See
[LICENSE](https://github.com/labodj/labo-smart-home-coordinator/blob/main/LICENSE).

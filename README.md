<h1 align="center">
  <img width="96" height="96" alt=""
    src="https://raw.githubusercontent.com/labodj/labo-smart-home-coordinator/main/assets/lsh-coordinator.svg"><br>
  Labo Smart Home Coordinator
</h1>

<p align="center">
  <a href="https://homieiot.github.io/"><img
    width="147" height="45" alt="Works with MQTT Homie" src="https://homieiot.github.io/img/works-with-homie.svg"></a>
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/labo-smart-home-coordinator"><img
    alt="npm" src="https://img.shields.io/npm/v/labo-smart-home-coordinator.svg"></a>
  <a href="https://github.com/labodj/labo-smart-home-coordinator/actions/workflows/ci.yaml"><img
    alt="CI" src="https://github.com/labodj/labo-smart-home-coordinator/actions/workflows/ci.yaml/badge.svg?branch=main"></a>
  <a href="https://github.com/labodj/labo-smart-home-coordinator/releases/latest"><img
    alt="Latest Release" src="https://img.shields.io/github/v/release/labodj/labo-smart-home-coordinator?display_name=tag&amp;sort=semver"></a>
</p>

**Tap the hall switch for the hall light. Hold it for the kitchen light.**
The Coordinator lets a button on one [Labo Smart Home](https://github.com/labodj/labo-smart-home)
controller operate lights on another. Local controls work even when the network is down.

Run the Coordinator as a service, embed it in a Node.js app or use
[LSH Logic for Node-RED](https://github.com/labodj/node-red-contrib-lsh-logic).
Choose one of these for each group of controllers.

**[Try the demo](#try-it-without-hardware)** ·
[Connect two rooms](#connect-two-rooms) · [Use the library](#use-it-as-a-library)

## Try it without hardware

Install [Node.js LTS](https://nodejs.org/en/download) with npm, then open a
terminal and run the demo. The first run downloads the package.

```bash
npx labo-smart-home-coordinator --demo
```

Look for `Kitchen light command ON`. The demo simulates two controllers and a long
press in the hall. It runs in memory without a broker or configuration files.

## Connect two rooms

For a real installation, each controller needs a network connection, typically
an [ESP32 Bridge](https://github.com/labodj/lsh-bridge). The bridges and the
Coordinator exchange messages through an MQTT broker, a service that delivers
button presses and commands between them.

If you used the setup wizard, follow the
[two-room example](https://github.com/labodj/labo-smart-home/blob/main/examples/README.md#control-another-room)
and check the generated configuration from your project folder.

```bash
npx labo-smart-home-coordinator --stack generated/lsh-stack-config.json --validate-config
```

For a test broker running on your computer, start the service with

```bash
npx labo-smart-home-coordinator --broker mqtt://localhost:1883 --stack generated/lsh-stack-config.json
```

Check that both controllers appear, then hold the hall button and watch the
other room's light. For your own configuration or an authenticated broker,
see [Run it from the CLI](#run-it-from-the-cli).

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
deployment file must use `lsh-stack-config/v3`.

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

Here a long press on button `1` of `ingresso` toggles all outputs on
`cucina` and sends a request for `zigbee_table_lamp` to your integration.

## Runtime Behavior

The controller requests an action, the Coordinator acknowledges it and the
controller confirms. The Coordinator acts as soon as the confirmation arrives
and ignores duplicates. `clickTimeout` sets the maximum time from request to
confirmation, in seconds. The default is 2. A longer window accepts later
confirmations without delaying a normal press.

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

The suite checks the local protocol snapshot and golden wire vectors. Follow
the [protocol guide](https://github.com/labodj/lsh-protocol#consumer-integration)
to import a new revision. Regenerate and check Coordinator files from this
repository's local copy.

```bash
python3 tools/update_lsh_protocol.py --protocol-root vendor/lsh-protocol
python3 tools/update_lsh_protocol.py --protocol-root vendor/lsh-protocol --check
python3 vendor/lsh-protocol/tools/generate_lsh_protocol.py --check
git status --short --untracked-files=all
```

## Verify a download

For an immutable [release](https://github.com/labodj/labo-smart-home-coordinator/releases),
follow **Verify the download** in its notes before using the file.
The commands verify the attached npm tarball against the release, tag,
public commit and publishing workflow. CI also checks the signature and
exact tarball served by npm.

## License

Apache-2.0. See
[LICENSE](https://github.com/labodj/labo-smart-home-coordinator/blob/main/LICENSE).

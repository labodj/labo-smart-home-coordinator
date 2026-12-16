# MQTT and CLI

The CLI is the most direct way to run the coordinator as a standalone service. It
loads a JSON config file, connects to MQTT, subscribes to the generated topic set
and publishes coordinator outputs back to the broker.

If you embed the coordinator in another runtime instead of using the CLI, the
input side does not require a specific MQTT client. The coordinator accepts
object, string, and Buffer payloads for JSON protocol topics, so adapters can
stay thin and predictable.

Use this mode when you want one process dedicated to LSH coordination. If you
already have Node-RED or another orchestration runtime, embedding may be a better
fit.

## Basic Run

Install Node.js with npm. In an empty working directory, download the
[minimal system configuration](../examples/system-config.minimal.json) with
GitHub's **Download raw file** button and save it as `system-config.json`.
Validate this independent configuration before starting MQTT. For a launcher
project skip to [using the generated stack](#use-the-generated-stack).

```bash
npx labo-smart-home-coordinator --config ./system-config.json --validate-config
```

Look for `"valid": true`. Then start the coordinator with your broker address.
The examples below assume the downloaded file and a broker on this computer.

```bash
npx labo-smart-home-coordinator \
  --broker mqtt://localhost:1883 \
  --config ./system-config.json
```

The same setup through environment variables:

```bash
LSH_COORDINATOR_MQTT_URL=mqtt://localhost:1883 \
LSH_COORDINATOR_CONFIG=./system-config.json \
npx labo-smart-home-coordinator
```

## Use the generated stack

The CLI reads the config file at startup. Use `--config` for an independent
system JSON file. When the optional LSH launcher generated your installation,
use one command to validate the deployment offline.

```bash
npx labo-smart-home-coordinator --stack generated/lsh-stack-config.json --print-effective-config --explain-subscriptions
```

The service reads `coordinator.systemConfig` and `coordinator.options` from
a `lsh-stack-config/v2` deployment. Supply broker credentials separately. An explicit
flag overrides an environment setting, then file options and finally built-in
defaults apply. Choose one of `--stack` and `--config`. The latter supplies
devices and actions only.

Use `SIGHUP` to reload devices and actions while keeping the MQTT connection.
The runtime validates the replacement first. An unchanged topic and QoS set
needs no new subscription once confirmed. Restart the service for changes
to the stack's runtime options. Library users can call `updateSystemConfig`.

## MQTT Authentication

Use `--username` and `--password`:

```bash
npx labo-smart-home-coordinator \
  --broker mqtt://192.168.1.20:1883 \
  --username homie \
  --password homie \
  --config ./system-config.json
```

In Bash, replace the example address and credentials with your broker settings.
These assignments apply to the command on the final line:

```bash
LSH_COORDINATOR_MQTT_URL=mqtt://192.168.1.20:1883 \
LSH_COORDINATOR_USERNAME=homie \
LSH_COORDINATOR_PASSWORD=homie \
npx labo-smart-home-coordinator --config ./system-config.json
```

## MQTT v5

MQTT v3.1.1 is the default because it is broadly compatible. MQTT v5 is
available with:

```bash
npx labo-smart-home-coordinator \
  --broker mqtt://localhost:1883 \
  --mqtt-version 5 \
  --config ./system-config.json
```

The coordinator does not depend on MQTT v5 features. Use v5 when your broker and
operational standards already use it; otherwise the default is fine.

## TLS and Mutual TLS

Use `mqtts://` for TLS:

```bash
npx labo-smart-home-coordinator \
  --broker mqtts://mqtt.example.net:8883 \
  --ca ./certs/ca.pem \
  --config ./system-config.json
```

For mutual TLS, pass client certificate and key together:

```bash
npx labo-smart-home-coordinator \
  --broker mqtts://mqtt.example.net:8883 \
  --ca ./certs/ca.pem \
  --cert ./certs/client.crt \
  --key ./certs/client.key \
  --config ./system-config.json
```

If your key is encrypted, add:

```bash
--key-passphrase "changeit"
```

Certificate verification is enabled by default. For a local lab broker with a
self-signed certificate you can disable it explicitly:

```bash
--reject-unauthorized false
```

## Topics Subscribed by the CLI

For every configured device, the runtime subscribes to:

| Topic                     | QoS |
| ------------------------- | --- |
| `LSH/<device>/conf`       | `2` |
| `LSH/<device>/state`      | `2` |
| `LSH/<device>/events`     | `2` |
| `LSH/<device>/bridge`     | `2` |
| `homie/5/<device>/$state` | `1` |

The exact prefixes come from `--lsh-base-path` and `--homie-base-path`.
The QoS values come from the coordinator subscription policy and can be
overridden with `--qos-conf`, `--qos-state`, `--qos-events`, `--qos-bridge`,
and `--qos-homie-state`.

To inspect the generated exact topic set without connecting to MQTT:

```bash
npx labo-smart-home-coordinator \
  --config ./system-config.json \
  --explain-subscriptions
```

## Topics Published by the CLI

Coordinator LSH commands are published to:

```text
LSH/<device>/IN
```

Bridge-wide probes and replay requests are published to:

```text
LSH/Node-RED/SRV
```

That topic name is historical and remains the default for existing LSH
installations. You can change it with `--service-topic`.

Optional external outputs:

| Option                 | Payload                                 |
| ---------------------- | --------------------------------------- |
| `--other-actors-topic` | Generic external actor command intents. |
| `--alerts-topic`       | Structured coordinator alerts.          |

If `--other-actors-topic` is omitted, external actor intents are logged at debug
level and not published. If `--alerts-topic` is omitted, alerts are written to
the logger. Bridge-local diagnostics received on device `bridge` topics are
also emitted as structured alerts with `event_type: "bridge_diagnostic"` while
remaining excluded from controller reachability and click logic.

Messages that do not match the exact generated topic set are logged only for the
first few occurrences per topic and then periodically. This keeps accidental
wildcard subscriptions visible without letting one noisy broker topic dominate
the standalone CLI logs.

## CLI Options

| Option                     | Environment Variable                       |
| -------------------------- | ------------------------------------------ |
| `--broker`                 | `LSH_COORDINATOR_MQTT_URL`                 |
| `--config`                 | `LSH_COORDINATOR_CONFIG`                   |
| `--stack`                  | CLI only                                   |
| `--homie-base-path`        | `LSH_COORDINATOR_HOMIE_BASE_PATH`          |
| `--lsh-base-path`          | `LSH_COORDINATOR_LSH_BASE_PATH`            |
| `--service-topic`          | `LSH_COORDINATOR_SERVICE_TOPIC`            |
| `--protocol`               | `LSH_COORDINATOR_PROTOCOL`                 |
| `--qos-conf`               | `LSH_COORDINATOR_QOS_CONF`                 |
| `--qos-state`              | `LSH_COORDINATOR_QOS_STATE`                |
| `--qos-events`             | `LSH_COORDINATOR_QOS_EVENTS`               |
| `--qos-bridge`             | `LSH_COORDINATOR_QOS_BRIDGE`               |
| `--qos-homie-state`        | `LSH_COORDINATOR_QOS_HOMIE_STATE`          |
| `--other-devices-prefix`   | `LSH_COORDINATOR_OTHER_DEVICES_PREFIX`     |
| `--click-timeout`          | `LSH_COORDINATOR_CLICK_TIMEOUT`            |
| `--click-cleanup`          | `LSH_COORDINATOR_CLICK_CLEANUP_INTERVAL`   |
| `--watchdog-interval`      | `LSH_COORDINATOR_WATCHDOG_INTERVAL`        |
| `--ping-threshold`         | `LSH_COORDINATOR_INTERROGATE_THRESHOLD`    |
| `--ping-timeout`           | `LSH_COORDINATOR_PING_TIMEOUT`             |
| `--initial-state-timeout`  | `LSH_COORDINATOR_INITIAL_STATE_TIMEOUT`    |
| `--other-actors-topic`     | `LSH_COORDINATOR_OTHER_ACTORS_TOPIC`       |
| `--alerts-topic`           | `LSH_COORDINATOR_ALERTS_TOPIC`             |
| `--mqtt-version`           | `LSH_COORDINATOR_MQTT_VERSION`             |
| `--client-id`              | `LSH_COORDINATOR_CLIENT_ID`                |
| `--username`               | `LSH_COORDINATOR_USERNAME`                 |
| `--password`               | `LSH_COORDINATOR_PASSWORD`                 |
| `--ca`                     | `LSH_COORDINATOR_MQTT_CA`                  |
| `--cert`                   | `LSH_COORDINATOR_MQTT_CERT`                |
| `--key`                    | `LSH_COORDINATOR_MQTT_KEY`                 |
| `--key-passphrase`         | `LSH_COORDINATOR_MQTT_KEY_PASSPHRASE`      |
| `--reject-unauthorized`    | `LSH_COORDINATOR_MQTT_REJECT_UNAUTHORIZED` |
| `--log-level`              | `LSH_COORDINATOR_LOG_LEVEL`                |
| `--validate-config`        |                                            |
| `--print-effective-config` |                                            |
| `--explain-subscriptions`  |                                            |

`LSH_COORDINATOR_MQTT_CA` accepts multiple files separated by the platform path
delimiter, for example `:` on Linux and macOS or `;` on Windows.

The dry-run flags validate the system config before producing JSON and exit
without opening an MQTT connection. `--print-effective-config` prints the
normalized coordinator options, including the subscription QoS policy; combine it
with `--explain-subscriptions` when comparing generated TOML stack exports
against a running coordinator command.

## Operational Notes

Run one coordinator instance for the same LSH fleet. Multiple active instances
would all answer the same click events and publish duplicate commands.

When running as a service, use `SIGHUP` after replacing the JSON config file:

```bash
kill -HUP <coordinator-pid>
```

If the new file is invalid, the process logs the reload error and keeps the
previous active config.

Use retained LSH `conf` and `state` messages. The coordinator can reuse retained
snapshots at startup while still requiring live reachability evidence before it
marks devices healthy.

For JSON protocol installations, adapters may deliver payloads as objects,
strings or Buffers. For MsgPack, preserve binary payloads as Buffers all the way
to the coordinator.

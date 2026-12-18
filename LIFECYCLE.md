# Lifecycle Contract

This document describes how `labo-smart-home-coordinator` decides what is
alive, what can be repaired, when alerts are allowed, and how startup, runtime
config changes, watchdog probes, and live traffic interact.

The README is the usage guide. This file is the operational contract.

## Core Principles

The runtime deliberately separates **last known state** from **current
reachability**.

- Retained `conf` and `state` payloads are authoritative topology and actuator
  snapshots.
- Retained Homie `$state=ready` is not proof that the device is alive now.
- Retained `events` and `bridge` payloads are ignored for current reachability.
- Live controller-backed LSH traffic, live Homie lifecycle transitions and live
  bridge service replies are runtime reachability proofs.
- Live Homie `init` and `sleeping` are diagnostics. They refresh diagnostics but
  never mark the bridge or controller path reachable.
- Live Homie `disconnected` and `lost` are offline states.
- An empty Homie `$state` payload is the v5 device-removal signal; the runtime
  removes local device state.
- Recovery uses the lightest repair that can close the observed gap.

Startup can therefore reuse retained snapshots while still waiting for live
evidence before calling a device healthy.

A live `DEVICE_DETAILS` with an incompatible major invalidates the old topology,
actuator state and pending clicks involving that device. Only a compatible live
announcement followed by valid live state restores operations. Retained replays
cannot replace either recovery step. Before the first topology, state triggers
an ordered request for details and state. No actuator count is inferred from its
packed bytes. A controller with buttons only announces `a=[]` and then `s=[]`.

Duplicate requests for a pending click get the same ACK. The deadline and targets
remain those of the first request. A timely confirmation consumes it once. After
the pending transaction expires, v3 permits reuse of its correlation ID.

## Recovery Paths

Every configured device is classified into one recovery path:

| Path                   | Meaning                                                                                        |
| ---------------------- | ---------------------------------------------------------------------------------------------- |
| `controller_reachable` | The controller path is usable. Snapshot repair and controller pings are allowed.               |
| `bridge_only`          | The bridge is alive, but reports `controller_connected=false`. Controller recovery is skipped. |
| `offline`              | No live bridge reachability is known. The runtime probes the bridge path first.                |

Startup verification, watchdog repair and bridge-service recovery all use this
same classification. That keeps behavior consistent across cold boot and normal
runtime.

## Startup

Startup has three phases:

1. Apply and validate `systemConfig`.
2. Optionally request a bridge-local `BOOT` replay, only when at least one
   configured device lacks an authoritative `conf + state` snapshot.
3. Run initial verification:
   - reachable but incomplete devices receive only the missing snapshot
     requests;
   - still-unreachable devices receive direct controller `PING`;
   - bridge-only devices are logged but do not receive controller-directed
     recovery.

During warm-up, normal watchdog recovery alerts are suppressed. Startup
reachability is decided by the dedicated verification path rather than watchdog
alerts racing the initial sync.

Periodic watchdog and cleanup timers start only after a valid configuration has
been applied.

## Runtime Config Update

A successful runtime config update does not restart the process.

Instead, the runtime:

- replaces the active config atomically;
- clears pending click transactions;
- drops stale low-priority startup/watchdog traffic from the previous config
  generation;
- schedules a post-update recovery pass;
- defers that recovery if startup verification is still pending;
- recomputes MQTT subscriptions from the new device set.

The coordinator owns a snapshot of the validated configuration. Changing the
input object afterwards has no effect on subscriptions or button actions.
If validation fails, `updateSystemConfig` throws and the active runtime keeps
its last valid configuration and status.

An invalid first start reports `config_error`. Supply a valid configuration
with `updateSystemConfig`, then call `start()` to begin verification and
start the timers. Repeated starts while running have no effect.

## Watchdog

The watchdog is conservative:

- configured devices that have never reported state may trigger unhealthy alerts
  and bridge probes;
- devices in `bridge_only` state never receive controller-directed pings;
- offline devices are bridge-probed first;
- stale state stays latched until real live activity clears it;
- bridge probes are rate-limited independently from controller ping timestamps;
- bridge probe cooldown follows the actual service-topic broadcast, so it is
  fleet-wide rather than per device;
- controller `PING` timeout accounting starts when the command is actually
  emitted, not when the watchdog merely queues it;
- startup warm-up remains active for `pingTimeout` after the last startup
  verification command is emitted to a controller.

## Snapshot Recovery

A live bridge loss, a disconnected controller, an unsynchronized runtime or a
watchdog failure invalidates the last actuator state. The old values remain
available for diagnostics. A retained replay or a successful ping cannot make
them current again. Only a fresh state from the controller can authorize a
partial update. Retained snapshots still work at startup.

Snapshot repair is rate-limited per device.

- If `conf` details are missing, request both `REQUEST_DETAILS` and
  `REQUEST_STATE`.
- If only `state` is missing, request only `REQUEST_STATE`.
- Bridge replies that report `runtime_synchronized=false` may force immediate
  repair.
- Snapshot recovery cooldown starts only after the planned recovery burst has
  actually been emitted.
- A partial burst invalidated mid-drain does not suppress the replacement retry.
- Once a complete authoritative snapshot exists again, the repair cooldown is
  cleared.

## Distributed Clicks

Distributed long-click actions use a request, ACK and confirm lifecycle.

The runtime validates targets before sending ACK. A click fails early
when a target device is reachable but lacks an authoritative actuator snapshot.
Acting from incomplete state could apply the wrong action, so the coordinator
rejects that user action and waits for the next valid event.

On confirmation, it rechecks the same cached target state before computing the
smart-toggle decision. Targets that went offline, lost synchronization or no
longer expose the requested actuators are skipped with a warning; remaining
valid targets still execute. This check is synchronous and local: it adds no
MQTT messages, recovery requests, timers or handshake steps. There is no late
failover after ACK, and a consumed confirmation cannot execute again after a
target recovers. As with any cached check, a failure not yet reported to the
coordinator cannot be detected this way.

Runtime config updates clear pending click transactions. In-flight distributed
clicks are marked failed deliberately rather than preserved across a config
change.

## Output Ordering

The coordinator serializes immediate outputs through one internal queue.

- High-priority live outputs are emitted in order.
- Low-priority bulk startup/watchdog traffic drains in the background.
- The staggered delay happens outside the send queue, so later high-priority
  live traffic can overtake future low-priority frames.
- Config updates invalidate stale low-priority queued traffic from older config
  generations.

The MQTT adapter publishes in emission order. It can process the next input
while a broker acknowledgement is pending. `flush()` waits for queued inputs
and their outputs. Once disconnection begins, the adapter ignores new broker
input, finishes pending publications and then closes the client.

## Alerts

Alert behavior is designed to avoid notification storms.

- Unhealthy alerts latch through `alertSent`.
- `alertSent` does not block future recovery checks.
- Recovery alerts are suppressed during warm-up.
- A real live recovery signal clears the unhealthy latch.

Alert payloads include structured fields such as `event_type` and
`event_source`, so notification flows can distinguish lifecycle events from true
watchdog outages without parsing formatted text.

## Boundaries

The lifecycle is designed to be idempotent and predictable. It does not try to
preserve every in-flight action across every restart or configuration change.

It deliberately avoids complex cross-restart recovery for in-flight click
transactions and rare startup/update timing races that would add more complexity
than they remove.

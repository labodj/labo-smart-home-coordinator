import { bridgeRecovery } from "../bridgeRecovery";

it.each([
  [false, false, false, "cancel"],
  [false, true, false, "cancel"],
  [true, false, true, "refresh"],
  [true, false, false, "missing"],
  [true, true, false, "missing"],
] as const)(
  "controller connected=%s, synchronized=%s, invalidated=%s → %s",
  (connected, synchronized, invalidated, expected) => {
    expect(bridgeRecovery(connected, synchronized, invalidated)).toBe(expected);
  },
);

import { decodeActuatorStates, requestedActuatorStates } from "../packedState";

const actor = { name: "hall", actuators: "all" } as const;

it.each([0, 1, 7, 8, 9, 15, 16, 17, 254, 255])(
  "packs %i outputs without setting spare bits",
  (count) => {
    const device = {
      actuatorsIDs: Array.from({ length: count }, (_, i) => i + 1),
      actuatorIndexes: {},
      actuatorStates: [],
      lastStateTime: 0,
    };
    for (const on of [true, false]) {
      const packed = requestedActuatorStates(actor, device, on);
      expect(packed).toHaveLength(Math.ceil(count / 8));
      expect(decodeActuatorStates(packed!, count)).toEqual({ states: Array(count).fill(on) });
      if (count % 8) expect(packed!.at(-1)).toBe(on ? 2 ** (count % 8) - 1 : 0);
    }
  },
);

it("updates selected IDs in wire order without changing the last confirmed state", () => {
  const group = { name: "hall", actuators: [100, 4] };
  const device = {
    actuatorsIDs: [91, 4, 33, 5, 6, 8, 7, 9, 100],
    actuatorIndexes: { 4: 1, 100: 8 },
    actuatorStates: [true, false, false, false, false, false, false, true, true],
    lastStateTime: 42,
  };
  expect(requestedActuatorStates(group, device, false)).toEqual([129, 0]);
  expect(requestedActuatorStates(group, device, true)).toEqual([131, 1]);
  expect(decodeActuatorStates([129, 1], 9)).toEqual({ states: device.actuatorStates });
  expect(requestedActuatorStates(group, { ...device, lastStateTime: 0 }, false)).toBeUndefined();
});

// Run on stdin from the isolated installation of the tested tarball.
const assert = require("node:assert/strict");
const { LshCodec } = require("labo-smart-home-coordinator");
const codec = new LshCodec();
const state = { p: 2, s: [1] };
assert.deepEqual(codec.decode(Buffer.from(JSON.stringify(state)), "json"), state);

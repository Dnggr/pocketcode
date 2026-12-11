// Loaded only while building pocketcode-keys on Android (Termux), with NODE_OPTIONS="--require <this file>".
// Android often hides CPU details, so os.cpus() returns an empty list. The packaging tool's secret
// scanner sizes its worker pool from that list and fails on 0. Report one CPU when the list is empty.
const os = require("os");
const cpus = os.cpus;
os.cpus = function () {
  const list = cpus.call(os);
  return list.length > 0 ? list : [{ model: "unknown", speed: 0, times: { user: 0, nice: 0, sys: 0, idle: 0, irq: 0 } }];
};

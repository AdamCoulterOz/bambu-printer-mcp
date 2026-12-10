import test from "node:test";
import assert from "node:assert/strict";
import { amsFeedExtruders, externalTrayExtruder, nozzleLayout, physicalExtruder } from "../dist/printers/nozzle-layout.js";

test("the main nozzle is the model's own fact", () => {
  assert.deepEqual(nozzleLayout("X2D"), [{ index: 0, position: "right", role: "deputy", drive: "bowden" }, { index: 1, position: "left", role: "main", drive: "direct" }]);
  for (const model of ["h2d", "H2D Pro", "h2c"]) assert.deepEqual(nozzleLayout(model).map(entry => [entry.index, entry.position, entry.role]), [[0, "right", "main"], [1, "left", "deputy"]], model);
  for (const model of ["a1", "h2s", "p1s", undefined, ""]) assert.deepEqual(nozzleLayout(model), [{ index: 0, position: "single", role: "main", drive: "direct" }], String(model));
  assert.deepEqual(physicalExtruder("x2d", 1), { index: 1, position: "left", role: "main" });
  assert.equal(physicalExtruder("x2d", 2), null);
  assert.equal(physicalExtruder("a1", 0), null, "a one-nozzle printer has no side to name");
  assert.deepEqual(externalTrayExtruder("h2d", 255), { index: 0, position: "right", role: "main" });
  assert.deepEqual(externalTrayExtruder("x2d", 254), { index: 1, position: "left", role: "main" });
  assert.equal(externalTrayExtruder("x2d", 3), null);
  assert.equal(externalTrayExtruder("a1", 254), null);
});

test("an AMS unit's info word says which nozzle it feeds", () => {
  const report = { ams: { ams: [{ id: "0", info: "11002103" }, { id: "128", info: "10002004" }, { id: "1" }, { id: "2", info: "zz" }, { id: "3", info: "00000F03" }] } };
  assert.deepEqual([...amsFeedExtruders("x2d", report)], [[0, 1], [1, 1], [2, 1], [3, 1], [128, 0]]);
  assert.equal(amsFeedExtruders("a1", report).size, 0);
  assert.equal(amsFeedExtruders("x2d", {}).size, 0);
  assert.equal(amsFeedExtruders("x2d", null).size, 0);
});

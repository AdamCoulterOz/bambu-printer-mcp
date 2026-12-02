import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { DryingController, desiccantVerdict, startCommand, stopCommand } from "../dist/drying/controller.js";
import { absoluteHumidity } from "../dist/drying/humidity.js";
import { dryingPlan, readPrinter } from "../dist/drying/reading.js";
import { DryingStore } from "../dist/drying/store.js";
import { encodeSignedPrint } from "../dist/signing/wire.js";
import { generateKeyPairSync } from "node:crypto";

const tempDir = t => { const dir = fs.mkdtempSync(path.join(os.tmpdir(), "drying-test-")); t.after(() => fs.rmSync(dir, { recursive: true, force: true })); return dir; };
const MIN = 60_000;

const pla = (slot, extra = {}) => ({ id: String(slot), tray_info_idx: "GFA01", tray_type: "PLA", tray_sub_brands: "PLA Matte", tag_uid: "1ADB6FC000000100", ...extra });
function raw({ state = "IDLE", humidity = 40, temp = 25, dryTime = 0, reasons = [], trays = [pla(0), pla(1), pla(2), pla(3)], ht = null } = {}) {
  const units = [{ id: "0", humidity_raw: String(humidity), temp: String(temp), dry_time: dryTime, dry_sf_reason: reasons, tray: trays }];
  if (ht) units.push({ id: "128", humidity_raw: String(ht.humidity), temp: String(ht.temp), dry_time: ht.dryTime ?? 0, dry_sf_reason: [], tray: [{ id: "0", tray_info_idx: "GFS05", tray_type: "PLA-S", tray_sub_brands: "Support for PLA", tag_uid: "8A235FC100000100" }] });
  return { gcode_state: state, ams_status: 0, ams: { tray_now: "255", ams: units } };
}

function harness(t, options = {}) {
  const world = { raw: raw(), now: Date.parse("2026-12-01T00:00:00Z"), sent: [], notes: [], published: [], sendFails: false, ...options };
  const printer = { name: "X2D", serial: "20PTEST", model: "x2d" };
  const store = new DryingStore(tempDir(t));
  const controller = new DryingController(store, {
    printers: () => [printer],
    read: async (_printer, fresh) => { if (world.offline) throw new Error("offline"); return readPrinter(fresh && world.freshRaw ? world.freshRaw : world.raw); },
    send: async (_printer, command) => { if (world.sendFails) throw new Error("broker said no"); world.sent.push(command); },
    publish: async snapshot => { world.published.push(snapshot); },
    notify: async note => { world.notes.push(note); },
    now: () => world.now,
  }, () => {});
  const unit = (id = 0) => store.read().units[`20PTEST/${id}`];
  return { world, controller, store, unit, printer };
}

test("absolute humidity follows temperature and relative humidity", () => {
  assert.ok(Math.abs(absoluteHumidity(25, 30) - 6.9) < 0.1);
  assert.ok(Math.abs(absoluteHumidity(25.6, 30) - 7.2) < 0.1);
  // Warming the same air lowers RH but not absolute humidity.
  assert.ok(absoluteHumidity(45, 10) < absoluteHumidity(25, 30));
});

test("a printer report gives each drying-capable AMS, its trays and the printer's refusal reasons", () => {
  const reading = readPrinter(raw({ ht: { humidity: 25, temp: 23.6 } }));
  assert.equal(reading.state, "IDLE");
  assert.equal(reading.tray_now, 255);
  assert.deepEqual(reading.units.map(unit => [unit.ams_id, unit.model]), [[0, "ams2pro"], [128, "ht"]]);
  assert.equal(reading.units[0].trays.length, 4);
  assert.equal(reading.units[1].trays[0].bambu, true);
  const noTimer = raw(); delete noTimer.ams.ams[0].dry_time;
  assert.deepEqual(readPrinter(noTimer).units, [], "a unit with no drying timer cannot dry");
});

test("the drying plan refuses unknown spools and keeps within the filaments' limits", () => {
  const unit = readPrinter(raw()).units[0];
  const plan = dryingPlan(unit);
  assert.equal(plan.ready, true);
  assert.deepEqual(plan.full, { temp: 45, hours: 12 });
  assert.equal(plan.keep_dry_max_temp, 45);
  const thirdParty = readPrinter(raw({ trays: [pla(0, { tag_uid: "0000000000000000" }), { id: "1" }, { id: "2" }, { id: "3" }] })).units[0];
  assert.match(dryingPlan(thirdParty).reason, /no Bambu RFID tag/);
  const abs = readPrinter(raw({ trays: [pla(0, { tray_info_idx: "GFB00", tray_type: "ABS" }), { id: "1" }, { id: "2" }, { id: "3" }] })).units[0];
  assert.match(dryingPlan(abs).full.refused, /does not list full drying/, "ABS full drying is not listed for the AMS 2 Pro");
  assert.equal(dryingPlan(abs).keep_dry_max_temp, 65, "keep-dry may still run below the ABS recipe temperature");
});

test("keep-dry heats once humid for ten minutes, then stops when dry again", async t => {
  const { world, controller, unit } = harness(t);
  await controller.configure("X2D", 0, { mode: "keep_dry", setpoint_gm3: 5 });
  await controller.tick();
  assert.equal(world.sent.length, 0, "not heated on the first humid reading");
  assert.match(unit().runtime.reason, /making sure it stays humid/);
  world.now += 11 * MIN;
  await controller.tick();
  assert.deepEqual(world.sent, [startCommand(0, 45, 2)]);
  assert.equal(unit().runtime.phase, "heating");

  world.raw = raw({ humidity: 5, temp: 45, dryTime: 100 });
  world.now += 5 * MIN;
  await controller.tick();
  assert.equal(world.sent.length, 1, "no stop before the minimum run time");
  world.now += 20 * MIN;
  await controller.tick();
  assert.deepEqual(world.sent[1], stopCommand(0));
  assert.equal(unit().runtime.phase, "cooling");

  // Once cool, the run is judged: dry, so no desiccant task.
  world.raw = raw({ humidity: 20, temp: 25 });
  world.now += 31 * MIN;
  await controller.tick();
  const run = unit().runtime.cycles.at(-1);
  assert.ok(run.ah_after < 5);
  assert.equal(unit().runtime.desiccant.state, "ok");
  assert.equal(unit().runtime.phase, "idle");
});

test("nothing heats while printing, while the printer refuses, or before a fresh report agrees", async t => {
  const { world, controller } = harness(t);
  await controller.configure("X2D", 0, { mode: "keep_dry" });
  world.raw = raw({ state: "RUNNING" });
  await controller.tick(); world.now += 15 * MIN; await controller.tick();
  assert.equal(world.sent.length, 0);
  world.raw = raw({ reasons: [1] });
  await controller.tick(); world.now += 15 * MIN; await controller.tick();
  assert.equal(world.sent.length, 0);
  assert.match(controller.snapshot({ name: "X2D", serial: "20PTEST", model: "x2d" }).units[0].reason, /not enough power/);
});

test("drying started elsewhere is left alone and a start with no sign of heating is never retried", async t => {
  const { world, controller, unit } = harness(t);
  await controller.configure("X2D", 0, { mode: "keep_dry" });
  await controller.tick();
  world.raw = raw({ dryTime: 300 });
  await controller.tick();
  assert.equal(unit().runtime.phase, "manual");
  assert.equal(world.sent.length, 0);

  world.raw = raw();
  await controller.tick(); // manual ended: cooling
  world.now += 31 * MIN; await controller.tick();
  world.now += 31 * MIN; await controller.tick();
  assert.equal(world.sent.length, 1);
  world.now += 4 * MIN; await controller.tick();
  assert.equal(unit().runtime.phase, "suspended");
  world.now += 60 * MIN; await controller.tick();
  assert.equal(world.sent.length, 1, "a doubtful start is not sent again");
  assert.equal(controller.snapshot({ name: "X2D", serial: "20PTEST", model: "x2d" }).tasks[0].id, "attention-0");
  await controller.verifyTask("X2D", "attention-0");
  assert.equal(unit().runtime.phase, "idle");
});

test("a failed send suspends instead of retrying", async t => {
  const { world, controller, unit } = harness(t, { sendFails: true });
  await controller.configure("X2D", 0, { mode: "keep_dry" });
  await controller.tick(); world.now += 11 * MIN; await controller.tick();
  assert.equal(unit().runtime.phase, "suspended");
  assert.equal(unit().runtime.cycles.length, 0);
  assert.match(world.notes.at(-1).message, /may not have reached/);
});

test("the desiccant verdict flags runs that no longer dry the AMS or no longer last", () => {
  const cycle = (after, held) => ({ kind: "keep_dry", started_at: 0, ended_at: 0, ah_before: 7, ah_after: after, cooled_at: 0, held_hours: held });
  assert.equal(desiccantVerdict([cycle(4, 20), cycle(4, 22)], 5), null);
  assert.match(desiccantVerdict([cycle(4, 20), cycle(6, 0), cycle(6.2, 0)], 5), /still above the set point/);
  assert.match(desiccantVerdict([cycle(4, 20), cycle(4, 24), cycle(4, 22), cycle(4, 5), cycle(4, 4)], 5), /stays dry for about/);
  assert.equal(desiccantVerdict([cycle(4, 20), cycle(4, 5), cycle(4, 4)], 5), null, "too little history to know what usual is");
});

test("replacing the desiccant is checked over two hours", async t => {
  const { world, controller, unit } = harness(t);
  await controller.configure("X2D", 0, { mode: "keep_dry" });
  await controller.store.update(state => { controller.store.unit(state, "20PTEST", 0).runtime.desiccant = { state: "replace", note: "spent", since: world.now, verify_started_at: null, verify_peak: null }; });
  await controller.tick();
  assert.equal(controller.snapshot({ name: "X2D", serial: "20PTEST", model: "x2d" }).tasks[0].id, "desiccant-0");
  await controller.verifyTask("X2D", "desiccant-0");
  world.raw = raw({ humidity: 50 }); // the lid was open
  await controller.tick();
  assert.equal(world.sent.length, 0, "no heating while the new desiccant is checked");
  world.raw = raw({ humidity: 22 });
  world.now += 121 * MIN;
  await controller.tick();
  assert.equal(unit().runtime.desiccant.state, "ok");
  assert.match(world.notes.at(-1).title, /desiccant OK/);

  // A check where nothing improves asks again.
  await controller.verifyTask("X2D", "desiccant-0");
  world.raw = raw({ humidity: 50 }); await controller.tick();
  world.now += 121 * MIN; await controller.tick();
  assert.equal(unit().runtime.desiccant.state, "replace");
  assert.match(unit().runtime.desiccant.note, /has not got drier/);
});

test("turning drying off stops a run this service started", async t => {
  const { world, controller, unit } = harness(t);
  await controller.configure("X2D", 0, { mode: "keep_dry" });
  await controller.tick(); world.now += 11 * MIN; await controller.tick();
  world.raw = raw({ humidity: 30, temp: 45, dryTime: 100 });
  await controller.tick();
  await controller.configure("X2D", 0, { mode: "off" });
  await controller.tick();
  assert.deepEqual(world.sent.at(-1), stopCommand(0));
  assert.equal(unit().runtime.phase, "cooling");
});

test("settings are checked", async t => {
  const { controller } = harness(t);
  await assert.rejects(controller.configure("X2D", 0, { setpoint_gm3: 40 }), /between/);
  await assert.rejects(controller.configure("X2D", 0, { mode: "boil" }), /off, full or keep_dry/);
  await assert.rejects(controller.configure("X2D", 0, { setpoint_gm3: 1, hysteresis_gm3: 2 }), /smaller/);
});

test("the signed wire accepts drying commands only within the AMS limits", () => {
  const app = generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey;
  const device = generateKeyPairSync("rsa", { modulusLength: 2048 }).publicKey;
  const encode = command => encodeSignedPrint({ sequence_id: "1", ...command }, "cert", app, device);
  assert.ok(encode(startCommand(0, 45, 2)).length > 0);
  assert.ok(encode(stopCommand(128)).length > 0);
  assert.ok(encode(startCommand(128, 80, 8)).length > 0);
  assert.throws(() => encode(startCommand(0, 80, 8)), /Invalid AMS drying/, "the AMS 2 Pro tops out at 65 °C");
  assert.throws(() => encode(startCommand(0, 40, 2)), /Invalid AMS drying/);
  assert.throws(() => encode({ ...startCommand(0, 45, 2), extra: 1 }), /Unsupported signed command field/);
});

test("a start is checked against the spools a fresh report shows, not only the earlier report", async t => {
  const abs = slot => pla(slot, { tray_info_idx: "GFB00", tray_type: "ABS", tray_sub_brands: "ABS" });
  const { world, controller, unit } = harness(t, { raw: raw({ trays: [abs(0), abs(1), abs(2), abs(3)] }) });
  await controller.configure("X2D", 0, { mode: "keep_dry", setpoint_gm3: 5, keep_dry_temp_c: 65 });
  await controller.tick();
  world.now += 11 * MIN;
  // The fresh report shows PLA, which keep-dry may heat to 45 °C at most.
  world.freshRaw = raw();
  await controller.tick();
  assert.deepEqual(world.sent, [], "65 °C planned for ABS is never sent for PLA");
  assert.equal(unit().runtime.phase, "idle");
  assert.match(unit().runtime.reason, /Conditions changed/);
  // With both reports agreeing, it plans for PLA and starts at 45 °C.
  world.raw = raw();
  await controller.tick();
  world.now += 11 * MIN;
  await controller.tick();
  assert.deepEqual(world.sent, [startCommand(0, 45, 2)]);
});

test("new desiccant is only judged on time when nothing is heating and the AMS is cool", async t => {
  const { world, controller, unit } = harness(t, { raw: raw({ humidity: 40, dryTime: 120, temp: 50 }) });
  await controller.desiccantReplaced("X2D", 0);
  for (let i = 0; i < 26; i++) { world.now += 5 * MIN; await controller.tick(); }
  assert.equal(unit().runtime.desiccant.state, "verifying", "two hours of someone else's heating prove nothing about the desiccant");
  world.raw = raw({ humidity: 40, temp: 25 });
  await controller.tick();
  world.now += 2 * 60 * MIN + MIN;
  world.raw = raw({ humidity: 18, temp: 25 });
  await controller.tick();
  assert.equal(unit().runtime.desiccant.state, "ok");
});

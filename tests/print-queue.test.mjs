import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import JSZip from "jszip";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { modelCapabilities } from "../dist/queue/capabilities.js";
import { QueueDispatcher, StaleCommandError, queueRevision } from "../dist/queue/dispatcher.js";
import { assertOwned, bedTypeArgument, hardwareSteps, isDue, maintenanceFor, markMaintenanceDone, recordPrint, samePlate } from "../dist/queue/equipment.js";
import { HomeAssistantLink, homeAssistantConfig, notificationAction, parseNotificationAction } from "../dist/queue/home-assistant.js";
import { planSetup, sameColour } from "../dist/queue/setup.js";
import { QueueStore, queueFor, resetJob } from "../dist/queue/store.js";
import { QueueTools } from "../dist/queue/tools.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const tempDir = t => { const dir = fs.mkdtempSync(path.join(os.tmpdir(), "queue-test-")); t.after(() => fs.rmSync(dir, { recursive: true, force: true })); return dir; };

const white = { position: 0, tray_info_idx: "GFG02", type: "PETG", color: "FFFFFF", label: "White PETG HF" };
const black = { position: 1, tray_info_idx: "GFA00", type: "PLA", color: "000000", label: "Black PLA Basic" };
const tray = (slot, idx, type, color, loaded = true) => ({ slot, loaded, tray_info_idx: idx, tray_type: type, tray_color: color, label: `A${slot + 1}`, spool_name: null });

function job(id, overrides = {}) {
  return { id, name: `Part ${id}`, project: "Demo", plate_index: 0, quantity: 1, completed: 0,
    file: { path: `/nowhere/${id}.gcode.3mf`, sha256: "0".repeat(64), size_bytes: 1, filename: `${id}.gcode.3mf` }, project_file: null,
    setup: { model: "a1", nozzle_diameters: [0.4], bed_type: "textured plate", materials: ["PETG"], filaments: [white], estimate: { minutes: 30, grams: 10 } },
    state: "queued", detail: null, steps: [], setup_token: null, saw_running: false, added_at: new Date().toISOString(), notified_at: null, started_at: null, ...overrides };
}

/** A queue over one fake A1 whose state, trays and print results the test controls. */
async function harness(t, jobs, options = {}) {
  const store = new QueueStore(tempDir(t));
  const printer = { name: "A1", serial: "039TEST", model: "a1" };
  const world = { state: "IDLE", trays: [tray(0, "GFG02", "PETG", "FFFFFFFF")], prints: [], notes: [], published: [], now: Date.parse("2026-01-01T00:00:00Z"),
    printResult: { ok: true }, ...options };
  await store.update(state => { queueFor(state, printer.serial).jobs.push(...jobs); });
  const dispatcher = new QueueDispatcher(store, {
    printers: () => [printer],
    status: async () => { await world.onStatus?.(); if (world.state === "OFFLINE") throw new Error("offline"); return { state: world.state, nozzles: world.nozzles ?? null }; },
    trays: async () => world.trays,
    library: async () => world.library ?? null,
    print: async (_printer, queued, slots, signal) => { world.prints.push({ id: queued.id, slots }); world.printSignal = signal; return world.printResult; },
    notify: async note => { world.notes.push(note); },
    publish: async snapshot => { world.published.push(snapshot); return world.publishFails ? false : undefined; },
    now: () => world.now,
  }, () => {});
  const head = () => store.read().printers[printer.serial].jobs[0];
  return { store, dispatcher, world, printer, head };
}

test("colours match within a small tolerance and never across clearly different colours", () => {
  assert.equal(sameColour("#FFFFFF", "FFFFFFFF"), true);
  assert.equal(sameColour("F8F8F8", "FFFFFF"), true);
  assert.equal(sameColour("000000", "FFFFFF"), false);
  assert.equal(sameColour(null, "FFFFFF"), false);
});

test("a setup plan maps loaded filaments and asks for the missing ones", () => {
  const loaded = [tray(0, "GFA00", "PLA", "FFFFFFFF"), tray(1, "GFG02", "PETG", "FFFFFFFF"), tray(2, "GFA00", "PLA", "000000FF", false)];
  const plan = planSetup([white, black], loaded, { library: [{ filament_id: "GFA00", material: "PLA", name: "PLA Basic", color: "000000FF", remaining_g: 640, load_state: "not_loaded" }] });
  assert.equal(plan.ams_slots, null);
  assert.deepEqual(plan.missing, [1]);
  assert.match(plan.steps[0].text, /Load Black PLA Basic\. Your library has 1 reel, about 640 g on it\./);
  assert.match(plan.steps[0].text, /use what is loaded/);
  // The person's choice lets the white PLA stand in for black; the PETG keeps its exact match.
  const substituted = planSetup([white, black], loaded, { useLoaded: true });
  assert.deepEqual(substituted.ams_slots, [1, 0]);
  assert.deepEqual(substituted.matches.map(match => match.exact), [true, false]);
});

test("a different material never stands in, even when the person accepts what is loaded", () => {
  const plan = planSetup([white], [tray(0, "GFA00", "PLA", "FFFFFFFF")], { useLoaded: true });
  assert.equal(plan.ams_slots, null);
  assert.equal(plan.needs_reslice, true);
  assert.equal(plan.steps[0].kind, "reslice");
});

test("two filaments of one product take two different trays", () => {
  const second = { ...white, position: 1 };
  assert.deepEqual(planSetup([white, second], [tray(0, "GFG02", "PETG", "FFFFFF"), tray(3, "GFG02", "PETG", "FFFFFF")]).ams_slots, [0, 3]);
  assert.deepEqual(planSetup([white, second], [tray(0, "GFG02", "PETG", "FFFFFF")]).missing, [1]);
});

test("owned hardware decides what the queue accepts and what it asks to be fitted", () => {
  const equipment = { hotends_mm: [0.4, 0.4, 0.2], installed_hotends_mm: [0.4, 0.4], plates: ["textured_plate", "engineering_plate"], installed_plate: "textured_plate",
    accessories: [{ name: "Bambu liquid glue", installed: false }, { name: "Bambu glue stick", installed: false }] };
  assert.doesNotThrow(() => assertOwned(equipment, "X2D", [0.4, 0.2], "Textured PEI Plate"));
  assert.throws(() => assertOwned(equipment, "X2D", [0.6], null), /no 0\.6 mm hotend/);
  assert.throws(() => assertOwned(equipment, "X2D", [0.2, 0.2], null), /no 0\.2 mm hotend/);
  assert.throws(() => assertOwned(equipment, "X2D", [0.4], "cool_plate"), /no cool plate/);
  assert.doesNotThrow(() => assertOwned(undefined, "X2D", [0.8], "cool_plate"));
  assert.equal(samePlate("Textured PEI Plate", "textured_plate"), true);
  assert.equal(bedTypeArgument("Engineering Plate"), "engineering_plate");
  const wanted = job("j", { setup: { ...job("j").setup, nozzle_diameters: [0.4, 0.2], bed_type: "engineering plate", materials: ["PETG"] } });
  const steps = hardwareSteps(equipment, wanted, null).map(step => step.kind);
  assert.deepEqual(steps, ["fit_hotend", "fit_plate", "apply_glue"]);
  assert.match(hardwareSteps(equipment, wanted, null)[0].text, /0\.2 mm hotend on the left nozzle/);
  assert.deepEqual(hardwareSteps(equipment, job("k"), [0.4]), []);
});

test("maintenance comes due from queue prints and resets when done", () => {
  const state = { version: 1, printers: {}, history: [], equipment: {}, maintenance: {} };
  const tasks = maintenanceFor(state, "S");
  assert.equal(tasks.some(isDue), false);
  for (let print = 0; print < 20; print++) recordPrint(state, "S", 3);
  assert.deepEqual(tasks.filter(isDue).map(task => task.id), ["wash_plate", "clean_nozzle_area"]);
  assert.deepEqual(markMaintenanceDone(state, "S", "due"), ["wash_plate", "clean_nozzle_area"]);
  assert.equal(tasks.some(isDue), false);
  assert.throws(() => markMaintenanceDone(state, "S", ["nope"]), /Unknown maintenance task/);
});

test("model capabilities come from the server's own limits", () => {
  const x2d = modelCapabilities("x2d", size => `Bambu Lab X2D ${size} nozzle`);
  assert.equal(x2d.nozzle_count, 2);
  assert.deepEqual(x2d.build_volume_mm, { x: 256, y: 256, z: 260 });
  assert.equal(x2d.slicer_printer_presets[1], "Bambu Lab X2D 0.4 nozzle");
  assert.equal(modelCapabilities("a1").max_chamber_temperature_c, null);
  assert.equal(modelCapabilities("unknown"), undefined);
});

test("the queue asks, waits for confirmation, prints, and counts a copy only after it ran and finished", async t => {
  const { dispatcher, world, head, store, printer } = await harness(t, [job("a", { quantity: 2 }), job("b")]);
  await dispatcher.tick();
  assert.equal(head().state, "awaiting_setup");
  assert.equal(world.prints.length, 0);
  assert.match(world.notes[0].message, /Next: Part a \(copy 1 of 2\)\.\n1\. Clear the bed/);
  assert.deepEqual(world.notes[0].actions.map(action => action.action), ["ready", "pause"]);
  // A stale token from an older notification is refused.
  await assert.rejects(dispatcher.confirm("A1", { token: "deadbeefdeadbeef" }), /no longer the current one/);
  const started = await dispatcher.confirm("A1", { token: head().setup_token });
  assert.equal(started.started, true);
  assert.deepEqual(world.prints, [{ id: "a", slots: [0] }]);
  assert.equal(head().state, "printing");
  // The printer still shows the previous job's FINISH: that is not this copy finishing.
  world.state = "FINISH";
  await dispatcher.tick();
  assert.equal(head().completed, 0);
  world.state = "RUNNING"; world.now += 60_000;
  await dispatcher.tick();
  world.state = "FINISH"; world.now += 3_600_000;
  await dispatcher.tick();
  assert.equal(head().id, "a");
  assert.equal(head().completed, 1);
  assert.equal(head().state, "awaiting_setup");
  assert.match(world.notes.at(-1).message, /Finished: Part a \(copy 1 of 2\)\.\nNext: Part a \(copy 2 of 2\)/);
  assert.equal(world.prints.length, 1, "the second copy waits for the bed to be cleared");
  assert.ok(store.read().maintenance[printer.serial].every(task => task.prints_since === 1));
  await dispatcher.confirm("A1");
  world.state = "RUNNING"; await dispatcher.tick();
  world.state = "FINISH"; await dispatcher.tick();
  assert.equal(head().id, "b");
  assert.equal(store.read().history[0].outcome, "printed");
  assert.equal(world.published.at(-1).status, "waiting_for_you");
});

test("confirming with a filament missing starts nothing and says what is left", async t => {
  const { dispatcher, world, head } = await harness(t, [job("a")], { trays: [tray(0, "GFA00", "PLA", "FFFFFF")] });
  await dispatcher.tick();
  assert.deepEqual(world.notes[0].actions.map(action => action.action), ["ready", "use_loaded", "pause"]);
  const refused = await dispatcher.confirm("A1");
  assert.equal(refused.started, false);
  assert.match(refused.steps.join("\n"), /Load White PETG HF/);
  assert.equal(world.prints.length, 0);
  const noStandIn = await dispatcher.confirm("A1", { useLoaded: true });
  assert.equal(noStandIn.started, false);
  assert.match(noStandIn.reason, /no stand-in/);
  assert.equal(head().state, "awaiting_setup");
  world.trays = [tray(2, "GFG02", "PETG", "FFFFFF")];
  assert.equal((await dispatcher.confirm("A1")).started, true);
  assert.deepEqual(world.prints, [{ id: "a", slots: [2] }]);
});

test("a busy or unreachable printer is never sent a print", async t => {
  const { dispatcher, world, head } = await harness(t, [job("a")], { state: "RUNNING" });
  await dispatcher.tick();
  assert.equal(head().state, "queued");
  world.state = "IDLE"; await dispatcher.tick();
  world.state = "RUNNING";
  assert.match((await dispatcher.confirm("A1")).reason, /busy/);
  world.state = "OFFLINE";
  assert.match((await dispatcher.confirm("A1")).reason, /could not be reached/);
  assert.equal(world.prints.length, 0);
});

test("a refusal goes back to the person; an uncertain start is held and never repeated", async t => {
  const { dispatcher, world, head } = await harness(t, [job("a")], { printResult: { ok: false, outcome: "not-sent", message: "nozzle 0.6 is fitted; nothing was sent" } });
  await dispatcher.tick();
  const refused = await dispatcher.confirm("A1");
  assert.equal(refused.started, false);
  assert.match(refused.steps.at(-1), /refused the print: nozzle 0\.6 is fitted/);
  assert.equal(head().state, "awaiting_setup");
  world.printResult = { ok: false, outcome: "unknown", message: "helper exited without a receipt" };
  await dispatcher.confirm("A1");
  assert.equal(head().state, "needs_attention");
  await dispatcher.tick(); await dispatcher.tick();
  assert.equal(world.prints.length, 2, "no automatic retry");
  await assert.rejects(dispatcher.confirm("A1"), /needs a decision first/);
  world.state = "RUNNING";
  await dispatcher.control("A1", "mark_started");
  await dispatcher.tick();
  assert.equal(head().state, "printing");
  world.state = "FINISH";
  await dispatcher.tick();
  assert.equal(dispatcher.store.read().history[0].id, "a");
});

test("a failed print and a start that never shows wait for a person", async t => {
  const { dispatcher, world, head } = await harness(t, [job("a"), job("b")]);
  await dispatcher.tick(); await dispatcher.confirm("A1");
  world.state = "RUNNING"; await dispatcher.tick();
  world.state = "FAILED"; await dispatcher.tick();
  assert.equal(head().state, "needs_attention");
  assert.match(head().detail, /stopped this print/);
  await dispatcher.control("A1", "skip");
  assert.equal(head().id, "b");
  await dispatcher.tick(); await dispatcher.confirm("A1");
  world.now += 11 * 60_000;
  await dispatcher.tick();
  assert.match(head().detail, /never showed it running/);
});

test("pausing holds the queue and a restart mid-start is not assumed to have printed", async t => {
  const { dispatcher, world, head, store } = await harness(t, [job("a")]);
  await dispatcher.control("A1", "pause");
  await dispatcher.tick();
  assert.equal(head().state, "queued");
  await assert.rejects(dispatcher.control("A1", "retry"), /does not apply/);
  await dispatcher.control("A1", "resume");
  await dispatcher.tick(); await dispatcher.tick();
  assert.equal(head().state, "awaiting_setup");
  await store.update(state => { state.printers["039TEST"].jobs[0].state = "starting"; });
  await dispatcher.tick();
  assert.equal(head().state, "needs_attention");
  assert.equal(world.prints.length, 0);
});

test("a queue edited while the printer is being checked starts nothing", async t => {
  const { dispatcher, world, head, store } = await harness(t, [job("a"), job("b")]);
  await dispatcher.tick();
  const token = head().setup_token;
  // While confirmation reads the printer, another client moves job b in front of job a.
  world.onStatus = async () => {
    world.onStatus = undefined;
    await store.update(state => { const jobs = state.printers["039TEST"].jobs; jobs.reverse(); resetJob(jobs[1]); });
  };
  await assert.rejects(dispatcher.confirm("A1", { token }), /changed while the printer was being checked/);
  assert.equal(world.prints.length, 0);
  assert.deepEqual(store.read().printers["039TEST"].jobs.map(entry => [entry.id, entry.state]), [["b", "queued"], ["a", "queued"]]);
});

test("a cancelled confirmation sends nothing, and a live one hands its signal to the print", async t => {
  const { dispatcher, world, head } = await harness(t, [job("a")]);
  await dispatcher.tick();
  const cancel = new AbortController();
  world.onStatus = async () => { world.onStatus = undefined; cancel.abort(); };
  await assert.rejects(dispatcher.confirm("A1", { signal: cancel.signal }), /cancelled before anything was sent/);
  assert.equal(world.prints.length, 0);
  assert.equal(head().state, "awaiting_setup");
  const live = new AbortController();
  assert.equal((await dispatcher.confirm("A1", { signal: live.signal })).started, true);
  assert.equal(world.printSignal, live.signal);
});

test("a paused queue still sees its running print finish, and asks for nothing more until resumed", async t => {
  const { dispatcher, world, head, store } = await harness(t, [job("a"), job("b")]);
  await dispatcher.tick();
  await dispatcher.confirm("A1");
  await dispatcher.control("A1", "pause");
  await dispatcher.tick();
  world.state = "RUNNING"; await dispatcher.tick();
  world.state = "FINISH"; await dispatcher.tick();
  assert.equal(store.read().history[0].id, "a");
  assert.equal(head().id, "b");
  assert.equal(head().state, "queued", "the next job is not asked for while paused");
  assert.match(world.notes.at(-1).message, /Finished: Part a\.\nThe queue for A1 is paused/);
  await dispatcher.control("A1", "resume");
  await dispatcher.tick(); await dispatcher.tick();
  assert.equal(head().state, "awaiting_setup");
  assert.equal(world.prints.length, 1);
});

test("an external spool is only matched to a filament sliced for the nozzle it feeds", () => {
  const external = (slot, nozzle) => ({ ...tray(slot, "GFG02", "PETG", "FFFFFFFF"), label: `External ${slot}`, nozzle });
  const trays = [external(254, 1), external(255, 0)];
  assert.deepEqual(planSetup([{ ...white, nozzle: 0 }], trays).ams_slots, [255]);
  assert.deepEqual(planSetup([{ ...white, nozzle: 1 }], trays).ams_slots, [254]);
  // Only the wrong side is loaded: the job is not matched, and the person is told which side.
  const wrongSide = planSetup([{ ...white, nozzle: 0 }], [external(254, 1)], { useLoaded: true });
  assert.equal(wrongSide.ams_slots, null);
  assert.match(planSetup([{ ...white, nozzle: 0 }], [external(254, 1)]).steps[0].text, /right nozzle/);
  // A filament with no known nozzle never takes a spool that feeds only one.
  assert.equal(planSetup([white], trays).ams_slots, null);
  // AMS trays are not tied to a side here.
  assert.deepEqual(planSetup([{ ...white, nozzle: 0 }], [tray(2, "GFG02", "PETG", "FFFFFFFF")]).ams_slots, [2]);
});

test("lowering a job's quantity to what is already printed finishes it", async t => {
  const { dispatcher, world, head, store } = await harness(t, [job("a", { quantity: 2, completed: 1 }), job("b")]);
  await dispatcher.tick();
  assert.equal(head().state, "awaiting_setup");
  const tools = new QueueTools(dispatcher, {}, () => [{ name: "A1", serial: "039TEST", model: "a1" }]);
  const edited = await tools.handle("queue_edit", { job_id: "a", quantity: 1 });
  assert.equal(edited.finished.printed, 1);
  await dispatcher.tick();
  assert.equal(head().id, "b");
  assert.deepEqual([store.read().history[0].id, store.read().history[0].outcome], ["a", "printed"]);
  assert.equal(world.prints.length, 0);
});

test("a print the queue did not start shows as the printer being busy", async t => {
  const { dispatcher, world, printer, store } = await harness(t, [], { state: "RUNNING" });
  await dispatcher.tick();
  assert.deepEqual([world.published.at(-1).status, world.published.at(-1).printer_state], ["printer_busy", "RUNNING"]);
  world.state = "FINISH"; await dispatcher.tick();
  assert.deepEqual([world.published.at(-1).status, world.published.at(-1).printer_state], ["empty", "FINISH"]);
  // A queued job waits for the other print, and the snapshot still says what the printer is doing.
  world.state = "RUNNING";
  await store.update(state => { queueFor(state, printer.serial).jobs.push(job("a")); });
  await dispatcher.tick();
  assert.deepEqual([dispatcher.snapshot(printer).status, dispatcher.snapshot(printer).printer_state], ["waiting_for_printer", "RUNNING"]);
  assert.equal(world.notes.length, 0);
  world.state = "OFFLINE"; await dispatcher.tick();
  assert.equal(dispatcher.snapshot(printer).printer_state, null);
});

test("phone buttons and Home Assistant commands drive the queue", async t => {
  const { dispatcher, world, head } = await harness(t, [job("a")]);
  await dispatcher.tick();
  await dispatcher.command({ source: "notification", action: "ready", token: "0000000000000000" });
  assert.equal(world.prints.length, 0, "an unknown token does nothing");
  await dispatcher.command({ source: "notification", action: "ready", token: head().setup_token });
  assert.equal(world.prints.length, 1);
  const event = (action, revision = world.published.at(-1).revision) => dispatcher.command({ source: "event", action, serial: "039TEST", data: { serial: "039TEST", action, revision } });
  await event("confirm_ready");
  assert.match(world.notes.at(-1).message, /already printing/);
  await event("pause");
  assert.equal(dispatcher.store.read().printers["039TEST"].paused, true);
});

test("a Home Assistant command must name the view of the queue it answers", async t => {
  const { dispatcher, world, head, store, printer } = await harness(t, [job("a"), job("b")]);
  const event = (action, revision) => dispatcher.command({ source: "event", action, serial: "039TEST", data: { serial: "039TEST", action, ...(revision === undefined ? {} : { revision }) } });
  const shown = () => world.published.at(-1).revision;
  await dispatcher.tick();
  assert.equal(head().state, "awaiting_setup");
  assert.match(shown(), /^[0-9a-f]{32}$/);
  // Every queued job is published in order, for a view of all printers together.
  assert.deepEqual(world.published.at(-1).job_list, [
    { id: "a", name: "Part a", project: "Demo", quantity: 1, completed: 0, state: "awaiting_setup" },
    { id: "b", name: "Part b", project: "Demo", quantity: 1, completed: 0, state: "queued" }]);
  assert.equal(shown(), dispatcher.snapshot(printer).revision);

  // No identity, or a malformed one: refused for every action, and the person is told. Nothing is sent to the printer.
  for (const [action, revision] of [["confirm_ready", undefined], ["use_loaded", undefined], ["pause", undefined], ["skip", undefined], ["confirm_ready", 5], ["confirm_ready", "not-hex"], ["confirm_ready", ""]]) {
    await event(action, revision);
    assert.match(world.notes.at(-1).message, /did not say which view/);
  }
  assert.equal(world.prints.length, 0);
  assert.deepEqual([head().id, head().state, store.read().printers["039TEST"].paused], ["a", "awaiting_setup", false]);
  await assert.rejects(dispatcher.confirm("A1", { view: { revision: undefined } }), error => error instanceof StaleCommandError && error.kind === "missing");

  // A view this service never sent.
  await assert.rejects(dispatcher.control("A1", "pause", { revision: "f".repeat(32) }), error => error instanceof StaleCommandError && error.kind === "unknown");
  assert.equal(store.read().printers["039TEST"].paused, false);

  // Stale backend snapshot: the queue is edited and Home Assistant has not been sent the change yet,
  // so the person pressed Ready on exactly what they were last given. Nothing starts and the new view is sent.
  const before = shown(), sent = world.published.length;
  await store.update(state => { const queue = queueFor(state, "039TEST"); const first = queue.jobs.shift(); resetJob(first); queue.jobs.push(first); });
  await assert.rejects(dispatcher.confirm("A1", { view: { revision: before } }), error => error instanceof StaleCommandError && error.kind === "backend_snapshot_stale" && /changed after Home Assistant was last updated/.test(error.message));
  assert.equal(world.prints.length, 0);
  assert.equal(world.published.length, sent + 1, "the current view was sent again");
  assert.notEqual(shown(), before);
  assert.equal(world.published.at(-1).current.id, "b");

  // Stale dashboard: the backend has already delivered a newer view, and the command still names the old one.
  await assert.rejects(dispatcher.confirm("A1", { view: { revision: before } }), error => error instanceof StaleCommandError && error.kind === "dashboard_stale" && /earlier view/.test(error.message));
  await event("skip", before);
  assert.match(world.notes.at(-1).message, /earlier view/);
  assert.equal(head().id, "b");
  assert.equal(world.prints.length, 0);

  // The current view is accepted, and still goes through the printer checks: a busy printer starts nothing.
  await dispatcher.tick();
  assert.equal(head().state, "awaiting_setup");
  world.state = "RUNNING";
  const refused = await dispatcher.confirm("A1", { view: { revision: shown() } });
  assert.equal(refused.started, false);
  assert.equal(world.prints.length, 0);
  // That refusal asked again, which is a new request: the view from before it is now an earlier one.
  const old = world.published.at(-2).revision;
  world.state = "IDLE";
  await assert.rejects(dispatcher.confirm("A1", { view: { revision: old } }), error => error instanceof StaleCommandError && error.kind === "dashboard_stale");
  const started = await dispatcher.confirm("A1", { view: { revision: shown() } });
  assert.deepEqual([started.started, started.job_id, world.prints.length], [true, "b", 1]);
  // Ready pressed twice: the second press names the view from before the start.
  await event("confirm_ready", old);
  assert.equal(world.prints.length, 1);
});

test("a view Home Assistant never received does not count as the one it is showing", async t => {
  const { dispatcher, world, head, store } = await harness(t, [job("a"), job("b")]);
  await dispatcher.tick();
  const delivered = world.published.at(-1).revision;
  // The next publish fails, so Home Assistant still shows the delivered view while the queue has moved on.
  world.publishFails = true;
  await dispatcher.control("A1", "skip");
  await dispatcher.tick();
  assert.equal(head().id, "b");
  const undelivered = world.published.at(-1).revision;
  assert.notEqual(undelivered, delivered);
  world.publishFails = false;
  await assert.rejects(dispatcher.confirm("A1", { view: { revision: delivered } }), error => error instanceof StaleCommandError && error.kind === "backend_snapshot_stale");
  assert.equal(world.prints.length, 0);
  const started = await dispatcher.confirm("A1", { view: { revision: world.published.at(-1).revision } });
  assert.deepEqual([started.started, started.job_id], [true, "b"]);
  assert.equal(store.read().printers["039TEST"].jobs[1].state, "queued");
});

test("a queue edit that lands between the revision check and the action stops the command", async t => {
  const { dispatcher, world, head, store, printer } = await harness(t, [job("a"), job("b"), job("c")]);
  await dispatcher.tick();
  const revision = dispatcher.snapshot(printer).revision;
  // A queue tool removes the front job without the dispatcher's lock, just as the command arrives.
  const removal = store.update(state => { queueFor(state, "039TEST").jobs.shift(); });
  await assert.rejects(dispatcher.control("A1", "skip", { revision }), error => error instanceof StaleCommandError && /nothing was done/.test(error.message));
  await removal;
  assert.deepEqual(store.read().printers["039TEST"].jobs.map(entry => entry.id), ["b", "c"], "the other job was not moved");
  // The same for Ready: the job the person answered for is gone, so nothing starts.
  await dispatcher.tick();
  assert.equal(head().id, "b");
  const ready = dispatcher.snapshot(printer).revision;
  world.onStatus = async () => { world.onStatus = undefined; await store.update(state => { queueFor(state, "039TEST").jobs.pop(); }); };
  await assert.rejects(dispatcher.confirm("A1", { view: { revision: ready } }), /changed while the printer was being checked/);
  assert.equal(world.prints.length, 0);
});

test("the revision follows what a command could act on, not the printer's own state", async t => {
  const queue = { paused: false, jobs: [job("a", { state: "awaiting_setup", setup_token: "1".repeat(16) }), job("b")] };
  const base = queueRevision("S", queue, []);
  assert.equal(base, queueRevision("S", structuredClone(queue), []));
  const changed = change => { const copy = structuredClone(queue); change(copy); return queueRevision("S", copy, []); };
  for (const change of [q => { q.paused = true; }, q => { q.jobs[0].setup_token = "2".repeat(16); }, q => { q.jobs[0].state = "starting"; }, q => { q.jobs.reverse(); },
    q => { q.jobs.pop(); }, q => { q.jobs[1].quantity = 3; }, q => { q.jobs[0].completed = 1; }]) assert.notEqual(changed(change), base);
  assert.notEqual(queueRevision("T", queue, []), base);
  assert.notEqual(queueRevision("S", queue, ["Wash the build plate"]), base);
  assert.equal(changed(q => { q.jobs[0].detail = "x"; q.jobs[0].saw_running = true; }), base);
  const { dispatcher, world, printer } = await harness(t, [job("a")]);
  await dispatcher.tick();
  const revision = dispatcher.snapshot(printer).revision;
  world.state = "FINISH"; await dispatcher.tick();
  assert.equal(dispatcher.snapshot(printer).revision, revision);
});

test("a replaced notification's button starts nothing and says so", async t => {
  const { dispatcher, world, head } = await harness(t, [job("a")]);
  await dispatcher.tick();
  const first = head().setup_token;
  world.state = "RUNNING";
  await dispatcher.confirm("A1", { token: first });
  assert.notEqual(head().setup_token, first);
  world.state = "IDLE";
  const notes = world.notes.length;
  await dispatcher.command({ source: "notification", action: "ready", token: first });
  assert.equal(world.prints.length, 0);
  assert.equal(world.notes.length, notes + 1);
  assert.match(world.notes.at(-1).message, /no longer the current request/);
});

test("the Home Assistant link notifies, publishes and turns events into commands", async t => {
  const dir = tempDir(t);
  fs.writeFileSync(path.join(dir, "token"), "secret-token\n");
  const env = { BAMBU_QUEUE_HA_URL: "http://ha.local:8123/", BAMBU_QUEUE_HA_TOKEN_FILE: path.join(dir, "token"), BAMBU_QUEUE_HA_NOTIFY: "notify.mobile_app_phone, mobile_app_tablet" };
  const config = homeAssistantConfig(env);
  assert.deepEqual(config, { url: "http://ha.local:8123", token: "secret-token", notify: ["mobile_app_phone", "mobile_app_tablet"] });
  assert.equal(homeAssistantConfig({}), undefined);
  assert.throws(() => homeAssistantConfig({ BAMBU_QUEUE_HA_URL: "http://ha.local" }), /TOKEN_FILE/);
  assert.deepEqual(parseNotificationAction(notificationAction("use_loaded", "0123456789abcdef")), { action: "use_loaded", token: "0123456789abcdef" });
  assert.equal(parseNotificationAction("OTHER_APP_READY_0123456789abcdef"), undefined);

  const requests = [];
  const http = async (url, init) => { requests.push({ url, body: JSON.parse(init.body), auth: init.headers.Authorization }); return { ok: !url.includes("tablet"), status: 500 }; };
  const sockets = [];
  const openSocket = url => {
    const listeners = {};
    const socket = { url, sent: [], addEventListener: (type, fn) => { listeners[type] = fn; }, send: data => socket.sent.push(JSON.parse(data)), close: () => listeners.close?.(), emit: (type, data) => listeners[type]?.(data) };
    sockets.push(socket);
    return socket;
  };
  const commands = [];
  let connected = 0;
  const link = new HomeAssistantLink(config, command => commands.push(command), () => {}, http, openSocket, () => { connected++; });
  t.after(() => link.stop());
  assert.deepEqual(await link.notify({ title: "T", message: "M", tag: "tag", token: "0123456789abcdef", actions: [{ action: "ready", title: "Ready" }] }), { sent: 1, failed: 1 });
  assert.equal(requests[0].url, "http://ha.local:8123/api/services/notify/mobile_app_phone");
  assert.equal(requests[0].auth, "Bearer secret-token");
  assert.deepEqual(requests[0].body.data.actions, [{ action: "BAMBUQ_READY_0123456789abcdef", title: "Ready" }]);
  await link.publish({ serial: "S" });
  assert.equal(requests.at(-1).url, "http://ha.local:8123/api/events/bambu_lab_print_queue");

  link.listen();
  const socket = sockets[0];
  assert.equal(socket.url, "ws://ha.local:8123/api/websocket");
  const message = body => socket.emit("message", { data: JSON.stringify(body) });
  message({ type: "auth_required" });
  assert.deepEqual(socket.sent[0], { type: "auth", access_token: "secret-token" });
  message({ type: "auth_ok" });
  assert.deepEqual(socket.sent.slice(1).map(sent => sent.event_type), ["mobile_app_notification_action", "bambu_lab_print_queue_command"]);
  assert.equal(connected, 1);
  message({ type: "event", event: { event_type: "mobile_app_notification_action", data: { action: "BAMBUQ_READY_0123456789abcdef" } } });
  message({ type: "event", event: { event_type: "mobile_app_notification_action", data: { action: "SOMETHING_ELSE" } } });
  message({ type: "event", event: { event_type: "bambu_lab_print_queue_command", data: { serial: "039test", action: "pause", revision: "ab".repeat(16) } } });
  assert.deepEqual(commands, [{ source: "notification", action: "ready", token: "0123456789abcdef" }, { source: "event", action: "pause", serial: "039TEST", data: { serial: "039test", action: "pause", revision: "ab".repeat(16) } }]);
});

test("the server offers the queue tools, keeps equipment and refuses a file that is not a checked slice", async t => {
  const dir = tempDir(t);
  const queueDir = path.join(dir, "queue");
  fs.writeFileSync(path.join(dir, "not-sliced.3mf"), "not a zip");
  const transport = new StdioClientTransport({
    command: process.execPath, args: [path.join(root, "dist", "index.js")], stderr: "pipe", cwd: dir,
    env: { ...process.env, MCP_TRANSPORT: "stdio", BAMBU_QUEUE_DIR: queueDir, BAMBU_QUEUE_HA_URL: "", BAMBU_QUEUE_POLL_SECONDS: "3600", BAMBU_PRINTERS: "", BAMBU_PRINTERS_FILE: "",
      BAMBU_PRINTER_HOST: "127.0.0.1", BAMBU_PRINTER_SERIAL: "039TEST", BAMBU_SERIAL: "", BAMBU_PRINTER_ACCESS_TOKEN: "dummy", BAMBU_PRINTER_MODEL: "a1", BAMBU_MODEL: "", BAMBU_PRINTER_NAME: "A1" },
  });
  const client = new Client({ name: "print-queue-test", version: "1.0.0" });
  await client.connect(transport);
  t.after(() => client.close());
  const call = async (name, args = {}) => { const result = await client.callTool({ name, arguments: args }); return { error: result.isError === true, text: result.content[0].text, body: result.isError ? undefined : JSON.parse(result.content[0].text) }; };
  const { tools } = await client.listTools();
  for (const name of ["get_print_capabilities", "printer_equipment", "printer_maintenance", "queue_add", "queue_list", "queue_edit", "queue_confirm_ready", "queue_control"]) {
    assert.ok(tools.some(tool => tool.name === name), name);
  }
  const listed = await call("queue_list");
  assert.deepEqual(listed.body.queues.map(queue => [queue.printer, queue.status, queue.jobs]), [["A1", "empty", 0]]);
  const set = await call("printer_equipment", { action: "set", hotends_mm: [0.4], plates: ["textured_plate"], accessories: [{ name: "Bambu glue stick" }] });
  assert.deepEqual(set.body.owned.hotends_mm, [0.4]);
  const capabilities = await call("get_print_capabilities", { include_live: false, include_library: false });
  assert.equal(capabilities.body.printers[0].capabilities.build_volume_mm.x, 256);
  assert.deepEqual(capabilities.body.printers[0].owned.plates, ["textured_plate"]);
  const maintenance = await call("printer_maintenance", { action: "set", task: { id: "grease_z", title: "Grease the Z screws", every_hours: 200 } });
  assert.ok(maintenance.body.tasks.some(task => task.id === "grease_z" && task.due === false));
  const refused = await call("queue_add", { jobs: [{ file_path: path.join(dir, "not-sliced.3mf") }] });
  assert.equal(refused.error, true);
  assert.match(refused.text, /was refused for A1/);
  assert.deepEqual(fs.readdirSync(path.join(queueDir, "files")), [], "a refused job keeps no file");
  // A real sliced plate for this model is checked, copied into the queue and waits there; nothing is printed.
  const zip = new JSZip();
  const gcode = model => `; printer_model = Bambu Lab ${model}\n; nozzle_diameter = 0.4\n; filament_type = PLA\n; curr_bed_type = Textured PEI Plate\nM104 S220\nM140 S60\nG1 X20 Y20 E1\n`;
  zip.file("Metadata/plate_1.gcode", gcode("A1"));
  zip.file("Metadata/plate_1.json", JSON.stringify({ filament_ids: [0] }));
  zip.file("Metadata/slice_info.config", `<?xml version="1.0"?><config><plate><metadata key="index" value="1"/><filament id="1" tray_info_idx="GFA00" type="PLA" color="#FFFFFF"/></plate></config>`);
  const sliced = path.join(dir, "bracket.gcode.3mf");
  fs.writeFileSync(sliced, await zip.generateAsync({ type: "nodebuffer" }));
  const added = await call("queue_add", { jobs: [{ file_path: sliced, quantity: 3, name: "Bracket", project: "Shelf" }] });
  assert.equal(added.error, false, added.text);
  const [queued] = added.body.added;
  assert.deepEqual([queued.name, queued.quantity, queued.state, queued.setup.nozzle_diameters_mm, queued.setup.materials], ["Bracket", 3, "queued", [0.4], ["PLA"]]);
  assert.deepEqual(queued.setup.filaments.map(filament => [filament.position, filament.filament_id, filament.color]), [[0, "GFA00", "FFFFFF"]]);
  fs.rmSync(sliced);
  assert.equal(fs.readdirSync(path.join(queueDir, "files", queued.id)).length, 1, "the queue keeps its own copy");
  // The same plate sliced for another model is refused for this printer.
  const wrong = new JSZip();
  wrong.file("Metadata/plate_1.gcode", gcode("P1S")); wrong.file("Metadata/plate_1.json", JSON.stringify({ filament_ids: [0] }));
  fs.writeFileSync(path.join(dir, "wrong.gcode.3mf"), await wrong.generateAsync({ type: "nodebuffer" }));
  assert.match((await call("queue_add", { jobs: [{ file_path: path.join(dir, "wrong.gcode.3mf") }] })).text, /was refused for A1/);
  const edited = await call("queue_edit", { job_id: queued.id, quantity: 5 });
  assert.equal(edited.body.job.quantity, 5);
  assert.equal((await call("queue_list")).body.queues[0].copies_remaining, 5);
  const removed = await call("queue_edit", { job_id: queued.id, remove: true });
  assert.equal(removed.body.queue.jobs, 0);
  assert.equal(fs.existsSync(path.join(queueDir, "files", queued.id)), false);
  assert.equal((await call("queue_list", { include_history: true })).body.history[0].outcome, "removed");
  assert.equal((await call("queue_confirm_ready")).error, true);
  assert.equal(JSON.parse(fs.readFileSync(path.join(queueDir, "queue.json"), "utf8")).equipment["039TEST"].accessories[0].name, "Bambu glue stick");
});

test("a job sliced for a nozzle the printer does not have fitted is refused when it is added", async t => {
  const { assertNozzlesFit } = await import("../dist/queue/tools.js");
  const x2d = [{ index: 0, diameter: 0.4, type: "stainlesssteel", flow: "standard" }, { index: 1, diameter: 0.4, type: "hardenedsteel", flow: "standard" }];
  const job = extra => ({ nozzle_diameters: [0.4, 0.4], used_nozzles: [0, 1], ...extra });
  assert.doesNotThrow(() => assertNozzlesFit("X2D", job({ nozzle_types: ["stainless_steel", "hardened_steel"], nozzle_flows: ["Standard", "Standard"] }), x2d));
  assert.throws(() => assertNozzlesFit("X2D", job({ nozzle_types: ["hardened_steel", "hardened_steel"] }), x2d), /sliced for a hardened steel 0\.4 mm nozzle, but X2D's right nozzle reports stainless steel/);
  assert.throws(() => assertNozzlesFit("X2D", job({ nozzle_flows: ["Standard", "High Flow"] }), x2d), /sliced for a high flow nozzle, but X2D's left nozzle reports standard flow/);
  // A nozzle whose type the printer does not report cannot be confirmed, exactly as at print time.
  assert.throws(() => assertNozzlesFit("A1", { nozzle_diameters: [0.4], nozzle_types: ["stainless_steel"] }, [{ index: 0, diameter: 0.4 }]), /A1's nozzle reports unknown/);
  // Another size is the hotend swap step's business; its material is checked once it is fitted.
  assert.doesNotThrow(() => assertNozzlesFit("A1", { nozzle_diameters: [0.6], nozzle_types: ["hardened_steel"] }, [{ index: 0, diameter: 0.4, type: "stainlesssteel" }]));
  // One declared nozzle on a two-nozzle printer has to match both, as print_3mf requires.
  assert.throws(() => assertNozzlesFit("X2D", { nozzle_diameters: [0.4], nozzle_types: ["stainless_steel"] }, x2d), /left nozzle reports hardened steel/);

  const { dispatcher, store } = await harness(t, []);
  const dir = tempDir(t);
  const file = path.join(dir, "part.gcode.3mf"); fs.writeFileSync(file, "sliced");
  let fitted = async () => [{ index: 0, diameter: 0.4, type: "stainlesssteel", flow: "standard" }];
  const tools = new QueueTools(dispatcher, {
    inspect: async () => ({ sha256: "a".repeat(64), nozzle_diameters: [0.4], materials: ["PLA"], bed_type: "Textured PEI Plate", minutes: 10, grams: 5, filament_nozzles: null, nozzle_types: ["hardened_steel"], nozzle_flows: ["Standard"], used_nozzles: [0] }),
    filaments: async () => [{ position: 0, tray_info_idx: "GFA00", type: "PLA", color: "FFFFFF" }], filamentLabel: () => "PLA", fitted: printer => fitted(printer),
  }, () => [{ name: "A1", serial: "039TEST", model: "a1" }]);
  await assert.rejects(tools.handle("queue_add", { jobs: [{ file_path: file }] }), /was refused for A1: It was sliced for a hardened steel 0\.4 mm nozzle/);
  fitted = async () => { throw new Error("offline"); };
  await assert.rejects(tools.handle("queue_add", { jobs: [{ file_path: file }] }), /A1 could not be read, so the job could not be checked/);
  assert.equal(store.read().printers["039TEST"]?.jobs.length ?? 0, 0, "nothing unchecked is queued");
  fitted = async () => [{ index: 0, diameter: 0.4, type: "hardenedsteel", flow: "standard" }];
  assert.equal((await tools.handle("queue_add", { jobs: [{ file_path: file }] })).added.length, 1);
});

test("a ticked task is checked against the printer, and ticking every step confirms like Ready", async t => {
  const { dispatcher, world, head, store, printer } = await harness(t, [job("a")], { trays: [tray(0, "GFA00", "PLA", "000000")] });
  world.reports = [];
  await dispatcher.tick();
  const steps = head().steps;
  const load = steps.find(step => step.kind === "load_filament");
  const bed = steps.find(step => step.kind === "clear_bed");
  const notYet = await dispatcher.verifyTask("A1", { kind: "setup", text: load.text, uid: "u1" });
  assert.equal(notYet.outcome, "not_done");
  assert.match(notYet.detail, /does not show White PETG HF loaded/);
  assert.equal((await dispatcher.verifyTask("A1", { kind: "setup", text: bed.text })).outcome, "person");
  assert.equal((await dispatcher.verifyTask("A1", { kind: "setup", text: "Something it never asked" })).outcome, "gone");
  world.trays = [tray(1, "GFG02", "PETG", "FFFFFF")];
  assert.equal((await dispatcher.verifyTask("A1", { kind: "setup", text: load.text })).outcome, "done");
  assert.equal(world.prints.length, 0, "a single tick never starts a print");
  // The last tick, with every step ticked, confirms against the view the ticks were made on.
  const revision = world.published.at(-1).revision;
  const last = await dispatcher.verifyTask("A1", { kind: "setup", text: bed.text, revision, allTicked: true });
  assert.equal(last.outcome, "person");
  assert.deepEqual(world.prints, [{ id: "a", slots: [1] }]);

  // Ticked maintenance is marked done.
  await store.update(state => { for (const task of maintenanceFor(state, printer.serial)) task.prints_since = 10_000; });
  const due = store.read().maintenance[printer.serial][0];
  assert.equal((await dispatcher.verifyTask("A1", { kind: "maintenance", text: due.title })).outcome, "done");
  assert.equal(store.read().maintenance[printer.serial][0].prints_since, 0);
});

test("a printer check step stays ticked, and ticking every step tries the print again", async t => {
  const { dispatcher, world, head } = await harness(t, [job("a")]);
  await dispatcher.tick();
  world.state = "OFFLINE";
  await dispatcher.confirm("A1", { view: { revision: world.published.at(-1).revision } }).catch(() => {});
  const check = head().steps.find(step => step.kind === "printer_check");
  assert.ok(check, "an unreachable printer adds a printer check step");
  world.state = "IDLE";
  const single = await dispatcher.verifyTask("A1", { kind: "setup", text: check.text });
  assert.equal(single.outcome, "person");
  assert.equal(world.prints.length, 0);
  await dispatcher.tick();
  const all = await dispatcher.verifyTask("A1", { kind: "setup", text: check.text, revision: world.published.at(-1).revision, allTicked: true });
  assert.equal(all.outcome, "person");
  assert.equal(world.prints.length, 1, "the printer is back, so ticking every step starts the print");
});

test("ticking every step on a view that has moved on starts nothing", async t => {
  const { dispatcher, world, head } = await harness(t, [job("a")]);
  await dispatcher.tick();
  const bed = head().steps.find(step => step.kind === "clear_bed");
  const result = await dispatcher.verifyTask("A1", { kind: "setup", text: bed.text, revision: "ab".repeat(16), allTicked: true });
  assert.equal(result.outcome, "not_done");
  assert.match(result.detail, /did not start/);
  assert.equal(world.prints.length, 0);
});

test("the Home Assistant link also carries other services' events", async t => {
  const dir = tempDir(t);
  fs.writeFileSync(path.join(dir, "token"), "secret-token\n");
  const config = homeAssistantConfig({ BAMBU_QUEUE_HA_URL: "http://ha.local:8123", BAMBU_QUEUE_HA_TOKEN_FILE: path.join(dir, "token") });
  const requests = [];
  const sockets = [];
  const openSocket = url => { const listeners = {}; const socket = { url, sent: [], addEventListener: (type, fn) => { listeners[type] = fn; }, send: data => socket.sent.push(JSON.parse(data)), close: () => {}, emit: (type, data) => listeners[type]?.(data) }; sockets.push(socket); return socket; };
  const link = new HomeAssistantLink(config, () => {}, () => {}, async (url, init) => { requests.push({ url, body: JSON.parse(init.body) }); return { ok: true }; }, openSocket);
  t.after(() => link.stop());
  const drying = [];
  link.on("bambu_lab_ams_drying_command", data => drying.push(data));
  assert.throws(() => link.on("Bad Type", () => {}), /lower case/);
  assert.equal(await link.fire("bambu_lab_ams_drying", { serial: "S" }), true);
  assert.equal(requests[0].url, "http://ha.local:8123/api/events/bambu_lab_ams_drying");
  link.listen();
  const message = body => sockets[0].emit("message", { data: JSON.stringify(body) });
  message({ type: "auth_ok" });
  assert.ok(sockets[0].sent.some(sent => sent.event_type === "bambu_lab_ams_drying_command"));
  message({ type: "event", event: { event_type: "bambu_lab_ams_drying_command", data: { serial: "S", action: "resume", ams_id: 0 } } });
  assert.deepEqual(drying, [{ serial: "S", action: "resume", ams_id: 0 }]);
});

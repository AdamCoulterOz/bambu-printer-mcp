import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";
import { AccountPrinterSync, accountPrinterModel, accountPrintersEnabled, hostFromReport, mergeAccountPrinters, readHostFromCloud } from "../dist/printers/account-printers.js";
import { applyPrinterSelection, describePrinters, loadPrinterRegistry, PrinterSelectionError } from "../dist/printers/registry.js";

const MODELS = ["a1", "a1mini", "x2d", "p1s", "x1c"];
const NO_DEFAULT = { host: "", serial: "", token: "", model: "" };
const X2D = { serial: "20PTEST", name: "X2D", model: "X2D", modelCode: "", accessCode: "x2d-code" };
const A1 = { serial: "039TEST", name: "A1", model: "A1", modelCode: "N2S", accessCode: "a1-code" };
const ip = host => host.split(".").reduceRight((n, octet) => n * 256 + Number(octet), 0);

test("account models come from the product name, the model id, then the serial", () => {
  assert.equal(accountPrinterModel({ model: "X1 Carbon", modelCode: "", serial: "x" }, MODELS), "x1c");
  assert.equal(accountPrinterModel({ model: "", modelCode: "N1", serial: "x" }, MODELS), "a1mini");
  assert.equal(accountPrinterModel({ model: "", modelCode: "", serial: "039ABC" }, MODELS), "a1");
  assert.equal(accountPrinterModel({ model: "Ender 3", modelCode: "", serial: "zzz" }, MODELS), "");
});

test("the LAN address is read from net.info and must be private", () => {
  assert.equal(hostFromReport({ print: { net: { info: [{ ip: 0 }, { ip: ip("192.168.0.171") }] } } }), "192.168.0.171");
  assert.equal(hostFromReport({ print: { net: { info: [{ ip: ip("8.8.8.8") }] } } }), undefined);
  assert.equal(hostFromReport({ print: {} }), undefined);
});

test("account printers join an empty registry and the first becomes the default", () => {
  const registry = loadPrinterRegistry({}, NO_DEFAULT, MODELS);
  mergeAccountPrinters(registry, [X2D, A1], new Map([["20PTEST", "10.0.0.2"]]), MODELS);
  assert.deepEqual(registry.map(p => [p.name, p.model, p.host, p.isDefault, p.source]),
    [["X2D", "x2d", "10.0.0.2", true, "account"], ["A1", "a1", "", false, "account"]]);
  assert.equal(JSON.stringify(describePrinters(registry)).includes("code"), true, "only the access_code_configured flag");
  assert.equal(JSON.stringify(describePrinters(registry)).includes("x2d-code"), false, "access codes are never listed");

  // With no printer argument the account default is routed with its per-model route.
  assert.deepEqual(applyPrinterSelection({ detail: "full" }, registry), {
    detail: "full", bambu_serial: "20PTEST", host: "10.0.0.2", bambu_token: "x2d-code", bambu_model: "x2d", connection_mode: "bambu_native", dev_id: "20PTEST" });
  // A printer without a known address is refused clearly rather than dialled at "".
  assert.throws(() => applyPrinterSelection({ printer: "A1" }, registry), PrinterSelectionError);
  assert.deepEqual(applyPrinterSelection({ printer: "A1", host: "10.0.0.9" }, registry, new Set(["printer", "host", "bambu_serial", "bambu_model"])),
    { host: "10.0.0.9", bambu_serial: "039TEST", bambu_model: "a1" });
});

test("BAMBU_PRINTER_NAME picks the account default", () => {
  const registry = loadPrinterRegistry({}, NO_DEFAULT, MODELS);
  mergeAccountPrinters(registry, [X2D, A1], new Map(), MODELS, "a1");
  assert.deepEqual(registry.map(p => p.isDefault), [false, true]);
});

test("configured printers keep their values; the account only fills what is missing", () => {
  const registry = loadPrinterRegistry({ BAMBU_PRINTERS: JSON.stringify([{ name: "Office A1", serial: "039test", host: "10.0.0.3", model: "a1" }]) },
    { name: "X2D", host: "10.0.0.2", serial: "20PTEST", token: "env-code", model: "x2d" }, MODELS);
  mergeAccountPrinters(registry, [X2D, A1, { serial: "01PNEW", name: "A1", model: "P1S", modelCode: "", accessCode: "p1s-code" }], new Map([["01PNEW", "10.0.0.4"]]), MODELS);
  assert.deepEqual(registry.map(p => [p.name, p.token, p.host, p.isDefault, p.source]), [
    ["X2D", "env-code", "10.0.0.2", true, "configured"],
    ["Office A1", "a1-code", "10.0.0.3", false, "configured"],
    ["A1", "p1s-code", "10.0.0.4", false, "account"],
  ]);
  // With a configured default, a call without a printer keeps its existing behaviour.
  assert.deepEqual(applyPrinterSelection({ detail: "full" }, registry), { detail: "full" });

  // A printer removed from the account leaves; configured ones stay.
  mergeAccountPrinters(registry, [X2D], new Map(), MODELS);
  assert.deepEqual(registry.map(p => p.name), ["X2D", "Office A1"]);
});

test("a name already taken gets the serial's last four characters", () => {
  const registry = loadPrinterRegistry({}, NO_DEFAULT, MODELS);
  mergeAccountPrinters(registry, [A1, { ...A1, serial: "039OTHER" }], new Map(), MODELS);
  assert.deepEqual(registry.map(p => p.name), ["A1", "A1 THER"]);
});

test("the sync looks up unknown addresses once and keeps failures for listing", async () => {
  const registry = loadPrinterRegistry({}, NO_DEFAULT, MODELS);
  const lookups = [];
  let fail = false;
  const account = {
    async listPrinterRoutes() { if (fail) throw new Error("offline"); return [X2D, A1]; },
    async getCloudMqttCredentials(serial) { return { url: "mqtts://example.invalid", username: "u_1", password: serial }; },
  };
  const sync = new AccountPrinterSync(registry, account, MODELS, { maxAgeMs: 0, readHost: async (_c, serial) => { lookups.push(serial); return serial === "20PTEST" ? "10.0.0.2" : undefined; } });
  await sync.refresh();
  assert.deepEqual(registry.map(p => [p.name, p.host]), [["X2D", "10.0.0.2"], ["A1", ""]]);
  await sync.refresh();
  assert.deepEqual(lookups, ["20PTEST", "039TEST", "039TEST"], "a known address is not looked up again");
  fail = true;
  await sync.refresh();
  assert.match(sync.lastError, /Account printer list unavailable: offline/);
  assert.equal(registry.length, 2, "a failed refresh keeps the last list");
});

test("addresses are read again when old or on a forced refresh; account names follow the account", async () => {
  const registry = loadPrinterRegistry({}, NO_DEFAULT, MODELS);
  let name = "Office", address = "10.0.0.2";
  const lookups = [];
  const account = {
    async listPrinterRoutes() { return [{ ...X2D, name }]; },
    async getCloudMqttCredentials() { return { url: "mqtts://example.invalid", username: "u_1", password: "t" }; },
  };
  const sync = new AccountPrinterSync(registry, account, MODELS, { maxAgeMs: 0, hostMaxAgeMs: 60_000, readHost: async () => { lookups.push(address); return address; } });
  await sync.refresh();
  address = "10.0.0.7"; name = "Workshop";
  await sync.refresh();
  assert.deepEqual(registry.map(p => [p.name, p.host]), [["Workshop", "10.0.0.2"]], "a fresh address is kept; the new name is used");
  await sync.refresh(true);
  assert.deepEqual(registry.map(p => p.host), ["10.0.0.7"]);
  assert.equal(lookups.length, 2);
});

test("a call with no arguments reaches the account default", () => {
  const registry = loadPrinterRegistry({}, NO_DEFAULT, MODELS);
  assert.equal(applyPrinterSelection(undefined, registry), undefined);
  mergeAccountPrinters(registry, [X2D], new Map([["20PTEST", "10.0.0.2"]]), MODELS);
  assert.equal(applyPrinterSelection(undefined, registry).bambu_serial, "20PTEST");
});

test("readHostFromCloud subscribes, asks for a full report and returns the address", async () => {
  const published = [];
  const client = new EventEmitter();
  client.subscribe = (topic, _opts, cb) => cb(null, [{ topic, qos: 0 }]);
  client.publish = (topic, payload) => {
    published.push([topic, JSON.parse(payload)]);
    setImmediate(() => client.emit("message", "device/039TEST/report", Buffer.from(JSON.stringify({ print: { net: { info: [{ ip: ip("192.168.0.171") }] } } }))));
  };
  client.end = () => {};
  const connect = () => { setImmediate(() => client.emit("connect")); return client; };
  const host = await readHostFromCloud({ url: "mqtts://example.invalid", username: "u_1", password: "t" }, "039TEST", { connect, timeoutMs: 1000 });
  assert.equal(host, "192.168.0.171");
  assert.equal(published[0][0], "device/039TEST/request");
  assert.equal(published[0][1].pushing.command, "pushall");
});

test("BAMBU_ACCOUNT_PRINTERS=false turns account printers off", () => {
  assert.equal(accountPrintersEnabled({}), true);
  assert.equal(accountPrintersEnabled({ BAMBU_ACCOUNT_PRINTERS: "false" }), false);
});

test("the account default follows the server-wide route once one is chosen", () => {
  const registry = loadPrinterRegistry({}, NO_DEFAULT, MODELS);
  mergeAccountPrinters(registry, [X2D, A1], new Map([["20PTEST", "10.0.0.2"]]), MODELS);
  const routed = applyPrinterSelection({}, registry, undefined, { mode: "bambu_network", type: "cloud" });
  assert.equal(routed.connection_mode, undefined, "the server route applies, not the per-model one");
  assert.equal(routed.dev_id, "20PTEST");
  // Another printer keeps its own route whatever the server-wide one is.
  assert.equal(applyPrinterSelection({ printer: "A1", host: "10.0.0.9" }, registry, undefined, { mode: "bambu_network" }).connection_mode, "lan_mqtt_ftps");
});

test("a printer with no known address can still be reached over a cloud route", () => {
  const registry = loadPrinterRegistry({}, NO_DEFAULT, MODELS);
  mergeAccountPrinters(registry, [X2D, A1], new Map(), MODELS);
  assert.throws(() => applyPrinterSelection({ printer: "A1" }, registry), PrinterSelectionError);
  const cloud = applyPrinterSelection({ printer: "A1", connection_mode: "bambu_network", connection_type: "cloud" }, registry);
  assert.equal(cloud.bambu_serial, "039TEST");
  assert.ok(!cloud.host);
  // The default printer on a server-wide cloud route.
  assert.equal(applyPrinterSelection({}, registry, undefined, { mode: "bambu_network", type: "cloud" }).bambu_serial, "20PTEST");
  assert.throws(() => applyPrinterSelection({}, registry, undefined, { mode: "bambu_network", type: "lan" }), PrinterSelectionError);
});

test("a call naming another model is not sent to the account default", () => {
  const registry = loadPrinterRegistry({}, NO_DEFAULT, MODELS);
  mergeAccountPrinters(registry, [X2D], new Map([["20PTEST", "10.0.0.2"]]), MODELS);
  assert.deepEqual(applyPrinterSelection({ file_path: "/x.3mf", bambu_model: "a1" }, registry), { file_path: "/x.3mf", bambu_model: "a1" });
  assert.equal(applyPrinterSelection({ bambu_model: "x2d" }, registry).bambu_serial, "20PTEST");
});

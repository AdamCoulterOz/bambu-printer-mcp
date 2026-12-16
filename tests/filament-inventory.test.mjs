import {trackedMkdtemp} from './support/temp.mjs';
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "./support/stdio.mjs";

const serverEntry = fileURLToPath(new URL("../dist/index.js", import.meta.url));
const printerModule = new URL("../dist/printers/bambu.js", import.meta.url).href;

const ONE_TRAY = { connected: true, model: "P2S", status: "IDLE",
  ams: { tray_now: "255", ams: [{ id: "0", tray: [{ id: "0", state: 11, tray_info_idx: "GFL99", tray_type: "PLA", tray_color: "FFFFFFFF", remain: -1 }] }] } };

async function inventoryFixture(t, { binary, profiles, slicerType = "bambustudio", override = false, missing = false, invalidDirectory = false, status = ONE_TRAY, colourCodes, tool = "get_printer_filaments", args = {}, library, extraFiles, bambuModel = "p2s" }) {
  const root = await trackedMkdtemp(path.join(os.tmpdir(), "bambu-filament-inventory-"));
  const client = new Client({ name: "filament-inventory-test", version: "1" });
  t.after(async () => {
    await client.close();
    await fs.rm(root, { recursive: true, force: true });
  });
  const executable = path.join(root, binary);
  const profilesRoot = path.join(root, profiles);
  const filamentDir = path.join(profilesRoot, "BBL", "filament");
  await fs.mkdir(path.dirname(executable), { recursive: true });
  await fs.writeFile(executable, "fixture executable; must never be launched");
  await fs.mkdir(path.join(profilesRoot, "BBL", "machine"), { recursive: true });
  await fs.mkdir(filamentDir, { recursive: true });
  if (colourCodes) await fs.writeFile(path.join(filamentDir, "filaments_color_codes.json"), JSON.stringify({ data: colourCodes }));
  if (extraFiles) {
    for (const [relativePath, content] of Object.entries(extraFiles)) {
      const target = path.join(filamentDir, relativePath);
      await fs.mkdir(path.dirname(target), { recursive: true });
      await fs.writeFile(target, JSON.stringify(content));
    }
  } else {
    await fs.writeFile(path.join(filamentDir, "Generic PLA @base.json"), JSON.stringify({ name: "Generic PLA @base", filament_id: "GFL99" }));
    const expectedProfile = path.join(filamentDir, "Generic PLA @BBL P2S.json");
    await fs.writeFile(expectedProfile, JSON.stringify({ name: "Generic PLA @BBL P2S", inherits: "Generic PLA @base" }));
  }
  const expectedProfile = path.join(filamentDir, "Generic PLA @BBL P2S.json");
  if (invalidDirectory) {
    await fs.rm(filamentDir, { recursive: true });
    await fs.writeFile(filamentDir, "not a profile directory");
  }
  const preload = `
    import { BambuImplementation } from ${JSON.stringify(printerModule)};
    BambuImplementation.prototype.getStatus = async () => (${JSON.stringify(status)});
    ${library === undefined ? '' : `
      const { AccountManager } = await import(${JSON.stringify(new URL("../dist/account/index.js", import.meta.url).href)});
      AccountManager.prototype.listFilamentInventory = async () => ${library === 'error' ? `Promise.reject(new Error('private upstream error'))` : `(${JSON.stringify(library)})`};
    `}
  `;
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ["--import", `data:text/javascript;base64,${Buffer.from(preload).toString("base64")}`, serverEntry],
    cwd: root,
    env: {
      ...process.env,
      MCP_TRANSPORT: "stdio",
      PRINTER_HOST: "127.0.0.1", BAMBU_PRINTER_HOST: "127.0.0.1",
      BAMBU_SERIAL: "TEST_SERIAL", BAMBU_PRINTER_SERIAL: "TEST_SERIAL",
      BAMBU_TOKEN: "TEST_TOKEN", BAMBU_PRINTER_ACCESS_TOKEN: "TEST_TOKEN",
      BAMBU_MODEL: bambuModel, BAMBU_PRINTER_MODEL: bambuModel,
      SLICER_TYPE: slicerType, SLICER_PATH: executable, BAMBU_STUDIO_PATH: "",
      BAMBU_PROFILES_ROOT: missing ? path.join(root, "missing-profiles") : override ? profilesRoot : "",
    },
    stderr: "pipe",
  });
  await client.connect(transport);
  const result = await client.callTool({ name: tool, arguments: args });
  assert.notEqual(result.isError, true, result.content?.[0]?.text);
  return { inventory: JSON.parse(result.content[0].text), expectedProfile, filamentDir };
}

for (const [name, options] of [
  ["Windows installation", { binary: "Bambu Studio/bambu-studio.exe", profiles: "Bambu Studio/resources/profiles" }],
  ["macOS bundle", { binary: "BambuStudio.app/Contents/MacOS/BambuStudio", profiles: "BambuStudio.app/Contents/Resources/profiles" }],
  ["Linux installation", { binary: "prefix/bin/bambu-studio", profiles: "prefix/share/BambuStudio/profiles" }],
  ["selected Orca installation", { binary: "OrcaSlicer/OrcaSlicer.exe", profiles: "OrcaSlicer/resources/profiles", slicerType: "orcaslicer" }],
  ["explicit profile root", { binary: "selected/bambu-studio.exe", profiles: "custom profiles", override: true }],
]) {
  test(`filament inventory resolves profiles from the ${name}`, async t => {
    const { inventory, expectedProfile } = await inventoryFixture(t, options);
    assert.equal(inventory.summary.loaded_slots, 1);
    assert.equal(inventory.summary.resolved_profile_slots, 1);
    assert.equal(await fs.realpath(inventory.trays[0].resolved_profile_path), await fs.realpath(expectedProfile));
    assert.equal(inventory.trays[0].profile_resolution, "model");
    assert.equal(inventory.trays[0].tray_color, "FFFFFFFF");
    assert.equal(inventory.recommended.load_filaments, inventory.trays[0].resolved_profile_path);
  });
}

test("H3C inventory prefers the active dock or unload over a stale local tray", async t => {
  const tray = id => ({ id, state: 11, tray_info_idx: "GFL99", tray_type: "PLA" });
  const ams = { tray_now: "8", ams: [{ id: "32", tray: [tray("8"), tray("0")] }] };
  for (const [snow, expected] of [[8192, 28], [0xffff, null], [undefined, 36]]) {
    const raw = { ams, device: { extruder: { state: 2, info: [{ id: 0, snow }] } } };
    const { inventory } = await inventoryFixture(t, {
      binary: "Bambu Studio/bambu-studio.exe", profiles: "Bambu Studio/resources/profiles",
      bambuModel: "h3c", status: { connected: true, model: "H3C", status: "IDLE", raw },
    });
    assert.equal(inventory.current_slot, expected);
    assert.deepEqual(inventory.trays.map(tray => tray.slot), [36, 28]);
  }
});

test("filament inventory does not borrow profiles when its explicit root is missing", async t => {
  const { inventory } = await inventoryFixture(t, {
    binary: "Bambu Studio/bambu-studio.exe", profiles: "Bambu Studio/resources/profiles", missing: true,
  });
  assert.equal(inventory.summary.loaded_slots, 1);
  assert.equal(inventory.summary.resolved_profile_slots, 0);
  assert.equal(inventory.trays[0].resolved_profile_path, null);
  assert.equal(inventory.recommended, null);
});

test("filament inventory remains available when slicer configuration is invalid", async t => {
  const { inventory } = await inventoryFixture(t, {
    binary: "Bambu Studio/bambu-studio.exe", profiles: "Bambu Studio/resources/profiles", slicerType: "invalid-slicer",
  });
  assert.equal(inventory.summary.loaded_slots, 1);
  assert.equal(inventory.summary.resolved_profile_slots, 0);
  assert.equal(inventory.trays[0].resolved_profile_path, null);
});

test("filament inventory remains available when the profile directory cannot be read", async t => {
  const { inventory } = await inventoryFixture(t, {
    binary: "Bambu Studio/bambu-studio.exe", profiles: "Bambu Studio/resources/profiles", invalidDirectory: true,
  });
  assert.equal(inventory.summary.loaded_slots, 1);
  assert.equal(inventory.summary.resolved_profile_slots, 0);
  assert.equal(inventory.trays[0].resolved_profile_path, null);
  assert.equal(inventory.recommended, null);
});

test("counterpart_propose_filaments reads the live AMS once: Studio's colour names, tray labels, and an AMS-HT as print_3mf numbers it", async t => {
  const status = { connected: true, model: "P2S", status: "IDLE", ams: { ams: [
    { id: "0", tray: [{ id: "0", state: 11, tray_info_idx: "GFL99", tray_type: "PLA", tray_color: "000000FF" }, { id: "1", state: 11, tray_info_idx: "GFL99", tray_type: "PLA", tray_color: "FEC600FF" }] },
    { id: "128", tray: [{ id: "0", state: 11, tray_info_idx: "GFL99", tray_type: "PLA", tray_color: "FFFFFFFF" }] }] } };
  const colourCodes = [{ fila_id: "GFL99", fila_color: ["#FEC600FF"], fila_color_name: { en: "Sunflower Yellow" } }, { fila_id: "GFL99", fila_color: ["#FFFFFFFF"], fila_color_name: { en: "Jade White" } },
    { fila_id: "GFA05", fila_color: ["#FFFFFFFF"], fila_color_name: { en: "White" } }];
  const { inventory: proposal } = await inventoryFixture(t, { binary: "Bambu Studio/bambu-studio.exe", profiles: "Bambu Studio/resources/profiles", status, colourCodes,
    tool: "counterpart_propose_filaments", args: { filaments: [{ index: 1, colour: "#000000", material: "PLA" }, { index: 2, colour: "#FFFFFF", material: "PLA" }] } });
  assert.deepEqual(proposal.trays.map(tray => [tray.slot, tray.label, tray.name]),
    [[0, "A1", "PLA"], [1, "A2", "Sunflower Yellow PLA"], [128, "AMS HT A", "Jade White PLA"]], "128, never 512: print_3mf takes the AMS-HT unit id");
  assert.deepEqual(proposal.mapping, [{ index: 1, slot: 0 }, { index: 2, slot: 128 }]);
  assert.ok(proposal.trays.every(tray => tray.profile), "each spool carries the profile slice_stl takes");
});

test("inventory reports AMS HT and both external holders without conflating rolls", async t => {
  const status = { connected: false, model: "X2D", raw: { ams: { tray_now: "255", ams: [
    { id: "1", tray: [{ id: "2", tray_type: "PLA", tag_uid: "AABB", tray_uuid: "0123456789abcdef0123456789abcdef", tray_info_idx: "GFL99", tray_color: "FFFFFFFF", remain: 0, tray_weight: "1000", remain_g: 0 }] },
    { id: "128", tray: [{ id: "0", tray_type: "PLA", tag_uid: "CCDD", tray_uuid: "fedcba9876543210fedcba9876543210", tray_info_idx: "GFL99", tray_color: "FFFFFFFF", remain: 101, tray_weight: -1, remain_g: "invalid" }] },
  ] }, vir_slot: [{ id: "255", tray_type: "PETG" }, { id: "254", tray_type: "PLA" }] } };
  const { inventory } = await inventoryFixture(t, { binary: "Bambu Studio/bambu-studio.exe", profiles: "Bambu Studio/resources/profiles", status, args: { bambu_model: "x2d" } });
  assert.deepEqual(inventory.trays.map(x => x.slot), [6, 128, 255, 254]);
  assert.deepEqual(inventory.trays.map(x => x.source), ["ams", "ams", "external", "external"]);
  // On the X2D the left nozzle is the main one; the tray numbers still follow the printer's nozzle numbers.
  assert.deepEqual(inventory.trays.slice(2).map(x => x.physical_extruder), [{ index: 0, position: "right", role: "deputy" }, { index: 1, position: "left", role: "main" }]);
  assert.deepEqual(inventory.trays.slice(0, 2).map(x => x.physical_extruder), [null, null], "a unit that does not say where it is plugged in feeds no known nozzle");
  const plugged = structuredClone(status);
  plugged.raw.ams.ams[0].info = "11002103"; plugged.raw.ams.ams[1].info = "10002004";
  const { inventory: wired } = await inventoryFixture(t, { binary: "Bambu Studio/bambu-studio.exe", profiles: "Bambu Studio/resources/profiles", status: plugged, args: { bambu_model: "x2d" } });
  assert.deepEqual(wired.trays.slice(0, 2).map(x => x.physical_extruder), [{ index: 1, position: "left", role: "main" }, { index: 0, position: "right", role: "deputy" }]);
  const { inventory: h2d } = await inventoryFixture(t, { binary: "Bambu Studio/bambu-studio.exe", profiles: "Bambu Studio/resources/profiles", status: { ...plugged, model: "H2D" }, args: { bambu_model: "h2d" } });
  assert.deepEqual(h2d.trays.map(x => x.physical_extruder?.role), ["deputy", "main", "main", "deputy"]);
  assert.deepEqual(inventory.trays.slice(0, 2).map(x => x.tray_uuid), ["0123456789abcdef0123456789abcdef", "fedcba9876543210fedcba9876543210"]);
  assert.equal(inventory.trays[0].remain_percent, 0);
  assert.equal(inventory.trays[0].remaining_weight_g, 0);
  assert.equal(inventory.trays[0].nominal_weight_g, 1000);
  assert.equal(inventory.trays[1].remain_percent, null);
  assert.equal(inventory.trays[1].nominal_weight_g, null);
  assert.equal(inventory.trays[1].remaining_weight_g, null);
  assert.equal(inventory.trays[0].weight_provenance.remaining, "remain_g");
  assert.equal(inventory.summary.loaded_slots, 4);
  assert.equal(inventory.current_source, null);
});

test("legacy external holder is one report and absent data remains unknown", async t => {
  const status = { connected: false, model: "P2S", raw: { ams: { tray_now: "254", ams: [
    { id: "0", tray: [{ id: "0", tag_uid: "00000000", remain: -1 }, { id: "1" }, { id: "2", tray_type: "PLA" }] },
    { id: "1", tray: [{ id: "0" }] },
  ] }, vt_tray: { id: "254", tray_type: "TPU", tray_weight: "1000" } } };
  const { inventory } = await inventoryFixture(t, { binary: "Bambu Studio/bambu-studio.exe", profiles: "Bambu Studio/resources/profiles", status });
  assert.deepEqual(inventory.trays.map(x => x.occupancy), ["unknown", "unknown", "reported_loaded", "unknown", "reported_loaded"]);
  assert.equal(inventory.summary.empty_slots, 0);
  assert.equal(inventory.summary.unknown_slots, 3);
  assert.equal(inventory.current_source, "external");
  assert.equal(inventory.trays.at(-1).physical_extruder, null);
  assert.equal(inventory.trays.at(-1).remaining_weight_g, null);
  assert.equal(inventory.trays[0].tag_uid, null);
});

test("dual external holders are retained when one is active and legacy metadata is also present", async t => {
  const status = { connected: false, model: "X2D", raw: { ams: { tray_now: "254" }, vt_tray: { id: "254", tray_type: "PLA" }, vir_slot: [{ id: 255, tray_type: "PLA" }, { id: 254, tray_type: "PETG" }] } };
  const { inventory } = await inventoryFixture(t, { binary: "Bambu Studio/bambu-studio.exe", profiles: "Bambu Studio/resources/profiles", status, args: { bambu_model: "x2d" } });
  assert.deepEqual(inventory.trays.map(x => x.slot), [255, 254]);
  assert.equal(inventory.current_source, "external");
});


test("aggregate inventory preserves printer slots on cloud error and never reveals error details", async t => {
  const {inventory} = await inventoryFixture(t, {binary:'bin/studio', profiles:'share/profiles', tool:'get_filament_inventory', library:'error'});
  assert.equal(inventory.printer.trays.length, 1);
  assert.equal(inventory.printer.observation.freshness, 'not_guaranteed');
  assert.equal(inventory.library.status, 'unavailable');
  assert.equal(inventory.matches, null);
  assert.equal(inventory.coverage.library_records, null);
  assert.equal(inventory.unidentified_loaded_slots.length, 1);
  assert.doesNotMatch(JSON.stringify(inventory), /private upstream error/);
});

test("aggregate inventory matches unique tray UUID only and retains all cloud records", async t => {
  const uuid = '1234567890ABCDEF1234567890ABCDEF';
  const status = {connected:true, model:'P2S', raw:{ams:{ams:[{id:'0',tray:[{id:'0',state:11,tray_info_idx:'GFL99',tray_type:'PLA',tray_uuid:uuid}]}]}}};
  const library = {source:'bambu_account_cloud', fetched_at:'2026-01-01T00:00:00.000Z', retrieval_complete:true, retrieval_mode:'single_catalogue_response', reported_total:null, consistency:'not_guaranteed', spools:[{id:'10',rfid:uuid},{id:'11',rfid:null}]};
  const {inventory} = await inventoryFixture(t, {binary:'bin/studio', profiles:'share/profiles', tool:'get_filament_inventory', status, library});
  assert.equal(inventory.library.spools.length, 2);
  assert.equal(inventory.spools.length, 2);
  assert.equal(inventory.spools[0].load_state, 'loaded');
  assert.equal(inventory.spools[1].load_state, 'unknown');
  assert.deepEqual(inventory.matches, [{status:'matched',spool_id:'10'}]);
});

test("aggregate inventory can omit account access", async t => {
  const {inventory} = await inventoryFixture(t, {binary:'bin/studio', profiles:'share/profiles', tool:'get_filament_inventory', args:{include_library:false}, library:'error'});
  assert.equal(inventory.library.status, 'not_requested');
});

test('MCP cancellation aborts the account page and does not request the next page', async t => {
  const root = await trackedMkdtemp(path.join(os.tmpdir(), 'bambu-filament-cancel-'));
  const marker = path.join(root, 'calls');
  const accountModule = new URL('../dist/account/index.js', import.meta.url).href;
  const preload = `
    import { appendFileSync } from 'node:fs';
    import { AccountManager } from ${JSON.stringify(accountModule)};
    const original = AccountManager.prototype.listFilamentInventory;
    AccountManager.prototype.listFilamentInventory = function(env, signal) {
      this.vendor = {request: async (_region, _path, _body, _token, requestSignal) => {
        appendFileSync(${JSON.stringify(marker)}, 'page\\n');
        await new Promise(resolve => requestSignal.addEventListener('abort', resolve, {once:true}));
        appendFileSync(${JSON.stringify(marker)}, 'aborted\\n');
        return {total:21,hits:Array.from({length:20},(_,i)=>({id:i}))};
      }};
      return original.call(this, env, signal);
    };`;
  const client = new Client({name:'filament-cancel-test', version:'1'});
  t.after(async () => { await client.close(); await fs.rm(root, {recursive:true,force:true}); });
  const transport = new StdioClientTransport({command:process.execPath, args:['--import', `data:text/javascript;base64,${Buffer.from(preload).toString('base64')}`,serverEntry], cwd:root,
    env:{...process.env,MCP_TRANSPORT:'stdio',BAMBU_SIGNED_CLOUD_BROKER:'mqtts://us.mqtt.bambulab.com:8883',BAMBU_SIGNED_CLOUD_USERNAME:'u_123',BAMBU_SIGNED_CLOUD_TOKEN:'fixture-token'}, stderr:'pipe'});
  await client.connect(transport);
  const controller = new AbortController();
  const request = client.callTool({name:'account_list_filament_inventory',arguments:{}}, undefined, {signal:controller.signal});
  const rejected = assert.rejects(request);
  for (let i=0;i<100;i++) { try { await fs.access(marker); break; } catch { await new Promise(r => setTimeout(r,10)); } }
  assert.match(await fs.readFile(marker,'utf8'), /page/);
  controller.abort(); await rejected;
  for (let i=0;i<100;i++) { if ((await fs.readFile(marker,'utf8')).includes('aborted')) break; await new Promise(r => setTimeout(r,10)); }
  assert.equal(await fs.readFile(marker,'utf8'), 'page\naborted\n');
});

test("filament inventory resolves P1S shared X1C/nozzle profiles via compatible_printers instead of uninstantiable @base (#198)", async t => {
  const status = {
    connected: true, model: "P1S", status: "IDLE",
    ams: {
      tray_now: "0",
      ams: [{
        id: "0",
        tray: [
          { id: "0", state: 11, tray_info_idx: "GFG60", tray_type: "PETG", tray_sub_brands: "PolyLite PETG", tray_color: "FFFFFFFF" },
          { id: "1", state: 11, tray_info_idx: "GFL99", tray_type: "PLA", tray_color: "000000FF" },
          { id: "2", state: 11, tray_info_idx: "GFL00", tray_type: "PLA", tray_sub_brands: "PolyLite PLA", tray_color: "FF0000FF" },
          { id: "3", state: 11, tray_info_idx: "GFB61", tray_type: "ASA", tray_sub_brands: "PolyLite ASA", tray_color: "0000FFFF" },
        ],
      }],
    },
  };
  const extraFiles = {
    "PolyLite PETG @base.json": { name: "PolyLite PETG @base", filament_id: "GFG60", instantiation: "false" },
    "PolyLite PETG @BBL X1C.json": {
      name: "PolyLite PETG @BBL X1C", inherits: "PolyLite PETG @base", instantiation: "true",
      filament_max_volumetric_speed: ["11.5"],
      compatible_printers: ["Bambu Lab X1 Carbon 0.4 nozzle", "Bambu Lab P1S 0.4 nozzle", "Bambu Lab P1S 0.6 nozzle", "Bambu Lab P1S 0.8 nozzle"],
    },
    "PolyLite PETG @BBL X1C 0.2 nozzle.json": {
      name: "PolyLite PETG @BBL X1C 0.2 nozzle", inherits: "PolyLite PETG @BBL X1C", instantiation: "true",
      compatible_printers: ["Bambu Lab X1 Carbon 0.2 nozzle", "Bambu Lab P1S 0.2 nozzle"],
    },
    "PolyLite PETG @BBL P1P.json": {
      name: "PolyLite PETG @BBL P1P", inherits: "PolyLite PETG @base", instantiation: "true",
      compatible_printers: ["Bambu Lab P1P 0.4 nozzle", "Bambu Lab P1P 0.6 nozzle"],
    },
    "Generic PLA @base.json": { name: "Generic PLA @base", filament_id: "GFL99", instantiation: "false" },
    "Generic PLA.json": {
      name: "Generic PLA", inherits: "Generic PLA @base", instantiation: "true",
      compatible_printers: ["Bambu Lab X1 Carbon 0.4 nozzle", "Bambu Lab P1S 0.4 nozzle", "Bambu Lab P1S 0.6 nozzle"],
    },
    "Generic PLA @0.2 nozzle.json": {
      name: "Generic PLA @0.2 nozzle", inherits: "Generic PLA @base", instantiation: "true",
      compatible_printers: ["Bambu Lab X1 Carbon 0.2 nozzle", "Bambu Lab P1S 0.2 nozzle"],
    },
    "PolyLite PLA @base.json": { name: "PolyLite PLA @base", filament_id: "GFL00", instantiation: "false" },
    "PolyLite PLA @BBL X1C.json": {
      name: "PolyLite PLA @BBL X1C", inherits: "PolyLite PLA @base", instantiation: "true",
      compatible_printers: ["Bambu Lab X1 Carbon 0.4 nozzle", "Bambu Lab P1S 0.4 nozzle", "Bambu Lab P1S 0.6 nozzle"],
    },
    "PolyLite ASA @base.json": { name: "PolyLite ASA @base", filament_id: "GFB61", instantiation: "false" },
    "PolyLite ASA @BBL X1C.json": {
      name: "PolyLite ASA @BBL X1C", inherits: "PolyLite ASA @base", instantiation: "true",
      compatible_printers: ["Bambu Lab X1 Carbon 0.4 nozzle", "Bambu Lab P1S 0.4 nozzle", "Bambu Lab P1S 0.6 nozzle"],
    },
  };

  const { inventory } = await inventoryFixture(t, {
    binary: "Bambu Studio/bambu-studio.exe",
    profiles: "Bambu Studio/resources/profiles",
    bambuModel: "p1s",
    status,
    extraFiles,
    args: { bambu_model: "p1s", nozzle_diameter: "0.6" },
  });

  assert.deepEqual(
    inventory.trays.map(tray => path.basename(tray.resolved_profile_path)),
    [
      "PolyLite PETG @BBL X1C.json",
      "Generic PLA.json",
      "PolyLite PLA @BBL X1C.json",
      "PolyLite ASA @BBL X1C.json",
    ]
  );
  for (const tray of inventory.trays) {
    assert.equal(tray.profile_resolution, "exact-model-nozzle");
    assert.equal(tray.match_confidence, "high");
    assert.ok(tray.profile_candidates.every(p => !p.endsWith("@base.json")), `no @base candidate for ${tray.tray_info_idx}`);
  }
  assert.equal(path.basename(inventory.recommended.load_filaments), "PolyLite PETG @BBL X1C.json");

  // 0.2 mm nozzle must follow multi-hop inheritance and choose nozzle-compatible profiles over bare "Generic PLA".
  const { inventory: inventory02 } = await inventoryFixture(t, {
    binary: "Bambu Studio/bambu-studio.exe",
    profiles: "Bambu Studio/resources/profiles",
    bambuModel: "p1s",
    status,
    extraFiles,
    args: { bambu_model: "p1s", nozzle_diameter: "0.2" },
  });
  assert.equal(path.basename(inventory02.trays[0].resolved_profile_path), "PolyLite PETG @BBL X1C 0.2 nozzle.json");
  assert.equal(path.basename(inventory02.trays[1].resolved_profile_path), "Generic PLA @0.2 nozzle.json");
});

test("filament inventory ranks multiple compatible_printers matches by model code, nozzle, and shortest name, including subdirectories", async t => {
  const status = {
    connected: true, model: "P1S", status: "IDLE",
    ams: {
      tray_now: "0",
      ams: [{
        id: "0",
        tray: [
          { id: "0", state: 11, tray_info_idx: "GFM01", tray_type: "PLA", tray_color: "FFFFFFFF" },
          { id: "1", state: 11, tray_info_idx: "GFP01", tray_type: "PA", tray_color: "000000FF" },
          { id: "2", state: 11, tray_info_idx: "GFS01", tray_type: "PLA", tray_color: "FF0000FF" },
        ],
      }],
    },
  };
  const extraFiles = {
    "Test Brand PLA @base.json": { name: "Test Brand PLA @base", filament_id: "GFM01", instantiation: "false" },
    "Test Brand PLA @BBL X1C.json": {
      name: "Test Brand PLA @BBL X1C", inherits: "Test Brand PLA @base", instantiation: "true",
      compatible_printers: ["Bambu Lab P1S 0.6 nozzle"],
    },
    "Test Brand PLA @BBL P1S.json": {
      name: "Test Brand PLA @BBL P1S", inherits: "Test Brand PLA @base", instantiation: "true",
      compatible_printers: ["Bambu Lab P1S 0.6 nozzle"],
    },
    "Polymaker/Fiberon PA6-GF @base.json": { name: "Fiberon PA6-GF @base", filament_id: "GFP01", instantiation: "false" },
    "Polymaker/Fiberon PA6-GF @BBL X1C.json": {
      name: "Fiberon PA6-GF @BBL X1C", inherits: "Fiberon PA6-GF @base", instantiation: "true",
      compatible_printers: ["Bambu Lab P1S 0.6 nozzle"],
    },
    "Short Name PLA @base.json": { name: "Short Name PLA @base", filament_id: "GFS01", instantiation: "false" },
    "Short Name PLA Silk @BBL X1C.json": {
      name: "Short Name PLA Silk @BBL X1C", inherits: "Short Name PLA @base", instantiation: "true",
      compatible_printers: ["Bambu Lab P1S 0.6 nozzle"],
    },
    "Short Name PLA @BBL X1C.json": {
      name: "Short Name PLA @BBL X1C", inherits: "Short Name PLA @base", instantiation: "true",
      compatible_printers: ["Bambu Lab P1S 0.6 nozzle"],
    },
  };

  const { inventory } = await inventoryFixture(t, {
    binary: "Bambu Studio/bambu-studio.exe",
    profiles: "Bambu Studio/resources/profiles",
    bambuModel: "p1s",
    status,
    extraFiles,
    args: { bambu_model: "p1s", nozzle_diameter: "0.60" },
  });

  assert.deepEqual(
    inventory.trays.map(tray => path.basename(tray.resolved_profile_path)),
    [
      "Test Brand PLA @BBL P1S.json",
      "Fiberon PA6-GF @BBL X1C.json",
      "Short Name PLA @BBL X1C.json",
    ]
  );
});

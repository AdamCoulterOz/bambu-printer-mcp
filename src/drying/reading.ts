import { DRYING_CATALOG } from "./catalog.js";

/**
 * What one printer report says about its drying-capable AMS units, read from
 * the raw MQTT status. Pure: it decides nothing.
 */
export type AmsModel = "ams2pro" | "ht";

export interface AmsTray {
  slot: number;
  empty: boolean;
  filament_id: string | null;
  type: string | null;
  name: string | null;
  /** The AMS read a Bambu RFID tag on this spool. */
  bambu: boolean;
}

export interface AmsReading {
  ams_id: number;
  model: AmsModel;
  humidity: number;
  temperature: number;
  remaining_minutes: number;
  /** The printer's own reasons drying cannot start now; null when it did not say. */
  refusal_reasons: number[] | null;
  trays: AmsTray[];
}

export interface PrinterReading {
  /** gcode_state, upper case (IDLE, RUNNING, FINISH, ...), or null. */
  state: string | null;
  ams_status: number | null;
  /** The tray feeding now; 255 when none. */
  tray_now: number | null;
  units: AmsReading[];
}

const integer = (value: unknown, low: number, high: number): number | null => {
  if (typeof value === "boolean" || (typeof value !== "number" && typeof value !== "string") || value === "") return null;
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed >= low && parsed <= high ? parsed : null;
};
const decimal = (value: unknown, low: number, high: number): number | null => {
  if (typeof value === "boolean" || (typeof value !== "number" && typeof value !== "string") || value === "") return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= low && parsed <= high ? parsed : null;
};

export function unitName(amsId: number): string {
  return amsId >= 128 ? (amsId === 128 ? "AMS HT" : `AMS HT ${amsId - 127}`) : `AMS ${amsId + 1}`;
}

/**
 * Units without a drying timer (`dry_time`) or humidity reading are left out: they cannot dry.
 * Ids 128 and up are AMS HT units (one tray); the rest are AMS 2 Pro units (four trays).
 */
export function readPrinter(raw: Record<string, any> | null | undefined): PrinterReading {
  const state = typeof raw?.gcode_state === "string" && /^[A-Za-z_]{1,32}$/.test(raw.gcode_state) ? raw.gcode_state.toUpperCase() : null;
  const ams = raw?.ams && typeof raw.ams === "object" ? raw.ams : {};
  const units: AmsReading[] = [];
  const seen = new Set<number>();
  for (const unit of Array.isArray(ams.ams) ? ams.ams : []) {
    const id = integer(unit?.id, 0, 255);
    if (id === null || seen.has(id)) continue;
    seen.add(id);
    const humidity = integer(unit.humidity_raw, 1, 100);
    const temperature = decimal(unit.temp, -20, 100);
    const remaining = integer(unit.dry_time, 0, 1440);
    if (humidity === null || temperature === null || remaining === null) continue;
    const reasons = Array.isArray(unit.dry_sf_reason) && unit.dry_sf_reason.length <= 64 && unit.dry_sf_reason.every((reason: unknown) => integer(reason, 0, 2147483647) !== null)
      ? unit.dry_sf_reason.map(Number) : null;
    const count = id >= 128 ? 1 : 4;
    const trays: AmsTray[] = [];
    for (let slot = 0; slot < count; slot++) {
      const tray = (Array.isArray(unit.tray) ? unit.tray : []).find((entry: any) => integer(entry?.id, 0, 15) === slot);
      const type = typeof tray?.tray_type === "string" && tray.tray_type ? tray.tray_type : null;
      const filamentId = typeof tray?.tray_info_idx === "string" && /^[A-Z0-9]{3,12}$/.test(tray.tray_info_idx) ? tray.tray_info_idx : null;
      const tag = typeof tray?.tag_uid === "string" ? tray.tag_uid : "";
      trays.push({ slot, empty: !type && !filamentId, filament_id: filamentId, type,
        name: typeof tray?.tray_sub_brands === "string" && tray.tray_sub_brands ? tray.tray_sub_brands : null,
        bambu: /^[0-9A-F]{8,32}$/i.test(tag) && !/^0+$/.test(tag) });
    }
    units.push({ ams_id: id, model: id >= 128 ? "ht" : "ams2pro", humidity, temperature, remaining_minutes: remaining, refusal_reasons: reasons, trays });
  }
  return { state, ams_status: integer(raw?.ams_status, 0, 4294967295), tray_now: integer(ams.tray_now, 0, 65535), units };
}

const MAX_TEMP: Record<AmsModel, number> = { ams2pro: 65, ht: 85 };

export const REFUSAL_REASONS: Record<number, string> = {
  0: "the printer is busy", 1: "there is not enough power", 2: "the AMS is busy", 3: "filament is at the AMS outlet",
  4: "drying is starting", 5: "drying is unavailable in this printer mode", 6: "drying is already running",
  7: "the printer or AMS is updating", 8: "an external power connection is needed", 9: "drying is stopping",
  10: "filament at the AMS outlet needs unloading by hand",
};

export type DryingPlan =
  | { ready: true; full: { temp: number; hours: number } | { refused: string }; keep_dry_max_temp: number; names: string[] }
  | { ready: false; reason: string };

/**
 * Which temperatures are safe for what is loaded. Every loaded spool must be a Bambu RFID spool with a
 * known recipe; anything else is never heated automatically. A full dry uses the lowest recipe temperature
 * among the loaded filaments, and is refused when Bambu does not list full drying of one of them in this
 * kind of AMS. Keep-dry runs cooler, so it only needs every recipe to be known.
 */
export function dryingPlan(unit: AmsReading): DryingPlan {
  const loaded = unit.trays.filter(tray => !tray.empty);
  if (!loaded.length) return { ready: false, reason: "Nothing is loaded." };
  const recipes = [];
  for (const tray of loaded) {
    const label = `Slot ${tray.slot + 1} (${tray.name ?? tray.type ?? "unknown filament"})`;
    if (!tray.bambu || !tray.filament_id) return { ready: false, reason: `${label} has no Bambu RFID tag, so its safe drying temperature is unknown.` };
    const recipe = DRYING_CATALOG[tray.filament_id];
    if (!recipe) return { ready: false, reason: `${label} has no known drying recipe.` };
    recipes.push(recipe);
  }
  const distortion = Math.min(...recipes.map(recipe => recipe.distortion));
  const lowest = Math.min(...recipes.map(recipe => recipe.temp));
  const keepDryMax = Math.min(lowest, distortion, MAX_TEMP[unit.model]);
  if (keepDryMax < 45) return { ready: false, reason: "The loaded filaments cannot be heated to the AMS minimum of 45 °C." };
  const names = recipes.map(recipe => recipe.name);
  const listed = fullDryListed(unit);
  const full = listed ? { refused: listed }
    : lowest > distortion || lowest > MAX_TEMP[unit.model] ? { refused: `The recipe temperature of ${lowest} °C is above what the loaded filaments or this AMS allow.` }
    : { temp: lowest, hours: Math.max(...recipes.filter(recipe => recipe.temp === lowest).map(recipe => recipe.hours)) };
  return { ready: true, full, keep_dry_max_temp: keepDryMax, names };
}

/** Whether Bambu lists full drying of everything loaded in this kind of AMS. */
export function fullDryListed(unit: AmsReading): string | null {
  for (const tray of unit.trays) {
    if (tray.empty || !tray.filament_id) continue;
    const recipe = DRYING_CATALOG[tray.filament_id];
    if (recipe && !(unit.model === "ht" ? recipe.ht : recipe.ams2pro)) return `Bambu does not list full drying of ${recipe.name} in this AMS.`;
  }
  return null;
}

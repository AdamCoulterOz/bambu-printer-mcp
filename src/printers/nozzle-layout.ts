/**
 * How each printer model lays out its nozzles and what its report says about filament paths.
 *
 * The printer numbers its nozzles (physical extruders). Which side each number is on, which one
 * is the main nozzle and how it is driven are facts of the model, taken from the slicer's machine
 * preset for it (`extruder_type`, `master_extruder_id` and `physical_extruder_map`). Nozzle 0 is on
 * the right and nozzle 1 on the left on every two-nozzle model. The main nozzle is the right one
 * on the H2D family and the left, direct-drive one on the X2D, whose right nozzle is a Bowden
 * auxiliary. A model not listed has one nozzle.
 */
export type NozzlePosition = 'left' | 'right' | 'single';
export type NozzleRole = 'main' | 'deputy';
export type NozzleDrive = 'direct' | 'bowden';
export interface NozzleLayoutEntry { index: number; position: NozzlePosition; role: NozzleRole; drive: NozzleDrive }
/** A tray's nozzle on a two-nozzle printer, as status and inventory report it. */
export interface PhysicalExtruder { index: number; position: 'left' | 'right'; role: NozzleRole }

const RIGHT_MAIN: readonly NozzleLayoutEntry[] = [
  { index: 0, position: 'right', role: 'main', drive: 'direct' },
  { index: 1, position: 'left', role: 'deputy', drive: 'direct' },
];
const LEFT_MAIN_BOWDEN_RIGHT: readonly NozzleLayoutEntry[] = [
  { index: 0, position: 'right', role: 'deputy', drive: 'bowden' },
  { index: 1, position: 'left', role: 'main', drive: 'direct' },
];
const ONE_NOZZLE: readonly NozzleLayoutEntry[] = [{ index: 0, position: 'single', role: 'main', drive: 'direct' }];
const LAYOUTS: Readonly<Record<string, readonly NozzleLayoutEntry[]>> = {
  h2d: RIGHT_MAIN, h2dpro: RIGHT_MAIN, h2c: RIGHT_MAIN, x2d: LEFT_MAIN_BOWDEN_RIGHT,
};
const modelKey = (model: unknown): string => typeof model === 'string' ? model.trim().toLowerCase().replace(/[\s_-]/g, '') : '';

/** The model's nozzles by the printer's own numbers, nozzle 0 first. */
export function nozzleLayout(model: unknown): readonly NozzleLayoutEntry[] {
  return LAYOUTS[modelKey(model)] ?? ONE_NOZZLE;
}

/** Nozzle `index` of a two-nozzle model; null for a one-nozzle model or a number it does not have. */
export function physicalExtruder(model: unknown, index: number): PhysicalExtruder | null {
  const layout = nozzleLayout(model);
  const entry = layout.length > 1 ? layout.find(candidate => candidate.index === index) : undefined;
  return entry && entry.position !== 'single' ? { index: entry.index, position: entry.position, role: entry.role } : null;
}

/** The nozzle an external holder feeds: on a two-nozzle model tray 255 feeds nozzle 0 and tray 254 nozzle 1. */
export function externalTrayExtruder(model: unknown, tray: number): PhysicalExtruder | null {
  return tray === 255 ? physicalExtruder(model, 0) : tray === 254 ? physicalExtruder(model, 1) : null;
}

/**
 * The one nozzle each AMS tray feeds on a two-nozzle printer, as the printer's nozzle number by
 * absolute tray number (unit × 4 + tray, or the unit id of an AMS HT). Bits 8 to 11 of a unit's
 * `info` word in the raw report say which nozzle it is plugged into. Empty for a one-nozzle model,
 * and without an entry for a unit whose report does not say.
 */
export function amsFeedExtruders(model: unknown, report: unknown): Map<number, number> {
  const feeds = new Map<number, number>();
  const layout = nozzleLayout(model);
  if (layout.length < 2) return feeds;
  const units = (report as { ams?: { ams?: unknown } } | null | undefined)?.ams?.ams;
  for (const unit of Array.isArray(units) ? units as Array<{ id?: unknown; info?: unknown }> : []) {
    const text = typeof unit?.info === 'string' || typeof unit?.info === 'number' ? String(unit.info).trim() : '';
    const unitText = typeof unit?.id === 'string' || typeof unit?.id === 'number' ? String(unit.id).trim() : '';
    if (!/^[0-9a-f]{1,8}$/i.test(text) || !/^\d{1,3}$/.test(unitText)) continue;
    const unitId = Number(unitText);
    const nozzle = (Number.parseInt(text, 16) >> 8) & 0xf;
    if (!layout.some(entry => entry.index === nozzle)) continue;
    if (unitId >= 128) feeds.set(unitId, nozzle);
    else if (unitId < 4) for (let tray = 0; tray < 4; tray += 1) feeds.set(unitId * 4 + tray, nozzle);
  }
  return feeds;
}

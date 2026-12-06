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
export interface NozzleLayoutEntry {
    index: number;
    position: NozzlePosition;
    role: NozzleRole;
    drive: NozzleDrive;
}
/** A tray's nozzle on a two-nozzle printer, as status and inventory report it. */
export interface PhysicalExtruder {
    index: number;
    position: 'left' | 'right';
    role: NozzleRole;
}
/** The model's nozzles by the printer's own numbers, nozzle 0 first. */
export declare function nozzleLayout(model: unknown): readonly NozzleLayoutEntry[];
/** Nozzle `index` of a two-nozzle model; null for a one-nozzle model or a number it does not have. */
export declare function physicalExtruder(model: unknown, index: number): PhysicalExtruder | null;
/** The nozzle an external holder feeds: on a two-nozzle model tray 255 feeds nozzle 0 and tray 254 nozzle 1. */
export declare function externalTrayExtruder(model: unknown, tray: number): PhysicalExtruder | null;
/**
 * The one nozzle each AMS tray feeds on a two-nozzle printer, as the printer's nozzle number by
 * absolute tray number (unit × 4 + tray, or the unit id of an AMS HT). Bits 8 to 11 of a unit's
 * `info` word in the raw report say which nozzle it is plugged into. Empty for a one-nozzle model,
 * and without an entry for a unit whose report does not say.
 */
export declare function amsFeedExtruders(model: unknown, report: unknown): Map<number, number>;

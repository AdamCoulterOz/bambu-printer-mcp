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
export declare function unitName(amsId: number): string;
/**
 * Units without a drying timer (`dry_time`) or humidity reading are left out: they cannot dry.
 * Ids 128 and up are AMS HT units (one tray); the rest are AMS 2 Pro units (four trays).
 */
export declare function readPrinter(raw: Record<string, any> | null | undefined): PrinterReading;
export declare const REFUSAL_REASONS: Record<number, string>;
export type DryingPlan = {
    ready: true;
    full: {
        temp: number;
        hours: number;
    } | {
        refused: string;
    };
    keep_dry_max_temp: number;
    names: string[];
} | {
    ready: false;
    reason: string;
};
/**
 * Which temperatures are safe for what is loaded. Every loaded spool must be a Bambu RFID spool with a
 * known recipe; anything else is never heated automatically. A full dry uses the lowest recipe temperature
 * among the loaded filaments, and is refused when Bambu does not list full drying of one of them in this
 * kind of AMS. Keep-dry runs cooler, so it only needs every recipe to be known.
 */
export declare function dryingPlan(unit: AmsReading): DryingPlan;
/** Whether Bambu lists full drying of everything loaded in this kind of AMS. */
export declare function fullDryListed(unit: AmsReading): string | null;

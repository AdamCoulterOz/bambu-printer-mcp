/**
 * Durable drying settings and progress, one JSON file replaced atomically on
 * every change. Keyed by `<printer serial>/<ams id>`.
 */
export type DryingMode = "off" | "full" | "keep_dry";
export interface AmsDryingConfig {
    mode: DryingMode;
    /** Heat when the air in the AMS holds more water than this (g/m³). */
    setpoint_gm3: number;
    /** Keep-dry stops heating once absolute humidity is this far below the set point. */
    hysteresis_gm3: number;
    /** Keep-dry heater temperature; never above what the loaded filaments allow. */
    keep_dry_temp_c: number;
    /** The longest one keep-dry run may last. The printer ends it by itself at this limit. */
    keep_dry_max_hours: number;
}
export declare const DEFAULT_CONFIG: AmsDryingConfig;
export declare const CONFIG_LIMITS: {
    readonly setpoint_gm3: readonly [1, 15];
    readonly hysteresis_gm3: readonly [0.1, 3];
    readonly keep_dry_temp_c: readonly [45, 85];
    readonly keep_dry_max_hours: readonly [1, 12];
};
export type Phase = 
/** Watching; nothing to do, or waiting for a condition named in `reason`. */
"idle"
/** This service started heating and is watching the run. */
 | "heating"
/** A run ended; waiting for the AMS to cool before judging how dry it got. */
 | "cooling"
/** Drying someone else started (printer screen, Bambu Handy, Studio). Left alone. */
 | "manual"
/** Stopped until a person looks. Nothing is sent until they resume. */
 | "suspended";
export interface DryingCycle {
    kind: "keep_dry" | "full";
    started_at: number;
    ended_at: number | null;
    /** Absolute humidity when heating started. */
    ah_before: number;
    /** Absolute humidity once the AMS had cooled after the run. */
    ah_after: number | null;
    cooled_at: number | null;
    /** Hours from cooling until it was humid again; null while it still holds. */
    held_hours: number | null;
}
export interface DesiccantState {
    state: "ok" | "replace" | "verifying";
    note: string | null;
    since: number | null;
    verify_started_at: number | null;
    /** Highest absolute humidity seen early in the check, after the lid was opened. */
    verify_peak: number | null;
}
export interface AmsRuntime {
    phase: Phase;
    reason: string;
    /** For a run this service started. */
    run: {
        kind: "keep_dry" | "full";
        temp: number;
        hours: number;
        started_at: number;
        acknowledged: boolean;
    } | null;
    ended_at: number | null;
    humid_since: number | null;
    last_full_end: number | null;
    cycles: DryingCycle[];
    desiccant: DesiccantState;
}
export interface AmsUnitState {
    config: AmsDryingConfig;
    runtime: AmsRuntime;
}
export interface DryingState {
    version: 1;
    units: Record<string, AmsUnitState>;
}
export declare const CYCLE_HISTORY = 12;
export declare function newRuntime(): AmsRuntime;
export declare const unitKey: (serial: string, amsId: number) => string;
export declare class DryingError extends Error {
}
export declare class DryingStore {
    readonly dir: string;
    private state;
    private chain;
    constructor(dir: string);
    private get file();
    private load;
    read(): DryingState;
    unit(state: DryingState, serial: string, amsId: number): AmsUnitState;
    update<T>(change: (state: DryingState) => T | Promise<T>): Promise<T>;
}

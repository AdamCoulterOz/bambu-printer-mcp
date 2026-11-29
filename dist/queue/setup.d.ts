import type { QueueFilament, SetupStep } from "./store.js";
/**
 * Works out what a person must do before a queued job can print: which of the
 * job's filaments are already loaded, and which have to be loaded first. Pure:
 * it reads a printer report and decides nothing about safety. print_3mf checks
 * the printer again, fresh, before anything is sent.
 */
export interface LoadedTray {
    /** Absolute tray index print_3mf takes in ams_slots (254/255 for external spools). */
    slot: number | null;
    loaded: boolean;
    tray_info_idx: string | null;
    tray_type: string | null;
    tray_color: string | null;
    label: string | null;
    spool_name?: string | null;
    /** For an external spool on a two-nozzle printer, the one nozzle it can feed (0 right/main, 1 left/deputy). */
    nozzle?: number | null;
}
export interface LibraryReel {
    filament_id: string | null;
    material: string | null;
    name: string | null;
    color: string | null;
    remaining_g: number | null;
    load_state: string;
}
export interface SetupPlan {
    /** One tray per job filament, in the job's order; null while anything is missing. */
    ams_slots: number[] | null;
    /** Filaments that still have to be loaded, by position. */
    missing: number[];
    /** True when nothing loaded could stand in for a missing filament, even with use_loaded. */
    needs_reslice: boolean;
    steps: SetupStep[];
    /** What each matched filament prints from, for the person to check. */
    matches: Array<{
        position: number;
        slot: number;
        tray: string;
        exact: boolean;
    }>;
}
export declare function rgb(color: string | null | undefined): string | null;
export declare function sameColour(a: string | null | undefined, b: string | null | undefined): boolean;
/**
 * `useLoaded` is the person's choice to print with what is in the printer: a
 * filament of the same product in another colour, or the same material from
 * another product, then stands in. A different material never does.
 */
export declare function planSetup(filaments: QueueFilament[], trays: LoadedTray[], options?: {
    useLoaded?: boolean;
    library?: LibraryReel[] | null;
}): SetupPlan;
export declare const CLEAR_BED_STEP: SetupStep;
/** The numbered list a person reads on their phone. */
export declare function stepsText(steps: SetupStep[]): string;

export declare const NOZZLE_DIAMETERS: readonly [0.2, 0.4, 0.6, 0.8];
export interface ModelCapabilities {
    model: string;
    build_volume_mm: {
        x: number;
        y: number;
        z: number;
    };
    nozzle_count: 1 | 2;
    nozzle_diameters_mm: readonly number[];
    max_nozzle_temperature_c: number;
    max_bed_temperature_c: number;
    /** Null when the model has no chamber heater. */
    max_chamber_temperature_c: number | null;
    enclosed: boolean | null;
    ams_types: string | null;
    /** External spool holders: one per nozzle. */
    external_spools: number;
    slicer_printer_presets: string[];
}
export declare function modelCapabilities(model: string, presetName?: (nozzle: string) => string): ModelCapabilities | undefined;
/** The account library, trimmed to what choosing a filament for a slice needs. */
export declare function librarySummary(spools: Array<Record<string, any>>): Array<Record<string, unknown>>;
export declare const CAPABILITIES_GUIDANCE: string;

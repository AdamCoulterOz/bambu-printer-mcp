import { MACHINE_LIMITS, isDualNozzleModel } from "../safety/limits.js";

/**
 * What each printer model can do, for planning a slice before the printer is set
 * up for it. Sizes and temperature ceilings are this server's own safety limits
 * (safety/limits.ts); the rest is the model's hardware. This describes what a
 * printer could be set up to print, not what is installed or loaded now.
 */
const HARDWARE: Readonly<Record<string, { enclosed: boolean; ams: string }>> = {
  a1: { enclosed: false, ams: "AMS lite" },
  a1mini: { enclosed: false, ams: "AMS lite" },
  p1p: { enclosed: false, ams: "AMS" },
  p1s: { enclosed: true, ams: "AMS" },
  p2s: { enclosed: true, ams: "AMS 2 Pro, AMS HT" },
  x1c: { enclosed: true, ams: "AMS" },
  x1e: { enclosed: true, ams: "AMS" },
  h2d: { enclosed: true, ams: "AMS 2 Pro, AMS HT" },
  h2dpro: { enclosed: true, ams: "AMS 2 Pro, AMS HT" },
  h2s: { enclosed: true, ams: "AMS 2 Pro, AMS HT" },
  h2c: { enclosed: true, ams: "AMS 2 Pro, AMS HT" },
  x2d: { enclosed: true, ams: "AMS 2 Pro, AMS HT" },
};

export const NOZZLE_DIAMETERS = [0.2, 0.4, 0.6, 0.8] as const;

export interface ModelCapabilities {
  model: string;
  build_volume_mm: { x: number; y: number; z: number };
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

export function modelCapabilities(model: string, presetName?: (nozzle: string) => string): ModelCapabilities | undefined {
  const limits = MACHINE_LIMITS[model];
  if (!limits) return undefined;
  const hardware = HARDWARE[model];
  const dual = isDualNozzleModel(model);
  return {
    model,
    build_volume_mm: { x: limits.volume[0], y: limits.volume[1], z: limits.volume[2] },
    nozzle_count: dual ? 2 : 1,
    nozzle_diameters_mm: NOZZLE_DIAMETERS,
    max_nozzle_temperature_c: limits.nozzle,
    max_bed_temperature_c: limits.bed,
    max_chamber_temperature_c: limits.chamber > 0 ? limits.chamber : null,
    enclosed: hardware?.enclosed ?? null,
    ams_types: hardware?.ams ?? null,
    external_spools: dual ? 2 : 1,
    slicer_printer_presets: presetName ? NOZZLE_DIAMETERS.map(size => presetName(String(size))) : [],
  };
}

/** The account library, trimmed to what choosing a filament for a slice needs. */
export function librarySummary(spools: Array<Record<string, any>>): Array<Record<string, unknown>> {
  return spools.map(spool => ({
    spool_id: spool.id ?? null,
    filament_id: spool.filament_id ?? null,
    brand: spool.brand ?? null,
    material: spool.material ?? null,
    name: spool.name ?? null,
    color: spool.color ?? null,
    remaining_g: spool.quantities?.printer?.remaining_weight_g ?? spool.net_weight_g ?? null,
    load_state: spool.load_state ?? "unknown",
    location: spool.location?.label ?? spool.location?.device_name ?? null,
  }));
}

export const CAPABILITIES_GUIDANCE =
  "Slice for any setup the chosen printer could be given: pick its slicer_printer_presets entry for the nozzle you want and " +
  "filaments from library (what the person owns) rather than only what is loaded now. Queue the sliced plate with queue_add; " +
  "the queue asks the person to load what is missing when the job reaches the front. Library rows are account reports: " +
  "weights are estimates and load_state can be stale.";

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
  matches: Array<{ position: number; slot: number; tray: string; exact: boolean }>;
}

export function rgb(color: string | null | undefined): string | null {
  if (!color) return null;
  const hex = color.replace(/^#/, "").toUpperCase();
  return /^[0-9A-F]{6}([0-9A-F]{2})?$/.test(hex) ? hex.slice(0, 6) : null;
}

/** AMS-reported and slicer colours for the same reel can differ by a few steps. */
const COLOUR_TOLERANCE = 24;
export function sameColour(a: string | null | undefined, b: string | null | undefined): boolean {
  const left = rgb(a), right = rgb(b);
  if (!left || !right) return left === right;
  const channel = (hex: string, at: number) => Number.parseInt(hex.slice(at, at + 2), 16);
  return Math.hypot(channel(left, 0) - channel(right, 0), channel(left, 2) - channel(right, 2), channel(left, 4) - channel(right, 4)) <= COLOUR_TOLERANCE;
}

const sameMaterial = (a: string | null, b: string | null) => !!a && !!b && a.trim().toUpperCase() === b.trim().toUpperCase();
const trayName = (tray: LoadedTray) => `${tray.label ?? `tray ${tray.slot}`}${tray.spool_name ? ` (${tray.spool_name})` : tray.tray_type ? ` (${tray.tray_type})` : ""}`;

/**
 * `useLoaded` is the person's choice to print with what is in the printer: a
 * filament of the same product in another colour, or the same material from
 * another product, then stands in. A different material never does.
 */
export function planSetup(filaments: QueueFilament[], trays: LoadedTray[], options: { useLoaded?: boolean; library?: LibraryReel[] | null } = {}): SetupPlan {
  const claimed = new Set<number>();
  const free = () => trays.filter(tray => tray.loaded && tray.slot !== null && !claimed.has(tray.slot));
  // An external spool on a two-nozzle printer feeds one nozzle only; it can print a filament sliced for that nozzle and no other.
  const usable = (filament: QueueFilament) => free().filter(tray => tray.nozzle == null || tray.nozzle === filament.nozzle);
  const chosen = new Map<number, { tray: LoadedTray; exact: boolean }>();
  const claim = (filament: QueueFilament, tray: LoadedTray | undefined, exact: boolean) => {
    if (!tray || tray.slot === null || chosen.has(filament.position)) return;
    claimed.add(tray.slot);
    chosen.set(filament.position, { tray, exact });
  };
  const sameProduct = (filament: QueueFilament, tray: LoadedTray) =>
    filament.tray_info_idx ? tray.tray_info_idx === filament.tray_info_idx : sameMaterial(filament.type, tray.tray_type);
  // Exact matches first, so a stand-in never takes the reel another filament needs.
  for (const filament of filaments) {
    claim(filament, usable(filament).find(tray => sameProduct(filament, tray) && (filament.color === null || sameColour(filament.color, tray.tray_color))), true);
  }
  if (options.useLoaded) {
    for (const filament of filaments) claim(filament, usable(filament).find(tray => sameProduct(filament, tray)), false);
    for (const filament of filaments) claim(filament, usable(filament).find(tray => sameMaterial(filament.type, tray.tray_type)), false);
  }

  const steps: SetupStep[] = [];
  const missing: number[] = [];
  let needsReslice = false;
  for (const filament of filaments) {
    if (chosen.has(filament.position)) continue;
    missing.push(filament.position);
    const standIn = usable(filament).find(tray => sameProduct(filament, tray)) ?? usable(filament).find(tray => sameMaterial(filament.type, tray.tray_type));
    if (options.useLoaded) {
      needsReslice = true;
      steps.push({ kind: "reslice", position: filament.position,
        text: `Nothing loaded can stand in for ${filament.label}. Load it, or have this job sliced again for a filament that is loaded.` });
      continue;
    }
    const owned = (options.library ?? []).filter(reel =>
      (filament.tray_info_idx ? reel.filament_id === filament.tray_info_idx : sameMaterial(filament.type, reel.material)) &&
      (filament.color === null || sameColour(filament.color, reel.color)));
    const stock = options.library == null ? ""
      : owned.length === 0 ? " It is not in your filament library."
      : ` Your library has ${owned.length === 1 ? "1 reel" : `${owned.length} reels`}${owned[0].remaining_g != null ? `, about ${Math.round(owned[0].remaining_g)} g on ${owned.length === 1 ? "it" : "the first"}` : ""}.`;
    const alternative = standIn ? ` ${trayName(standIn)} is the closest loaded; choose "use what is loaded" to print with it instead.` : "";
    const side = trays.some(tray => tray.nozzle != null) && filament.nozzle != null
      ? ` It prints from the ${filament.nozzle === 0 ? "right" : "left"} nozzle, so an external spool has to go on that side.` : "";
    steps.push({ kind: "load_filament", position: filament.position, text: `Load ${filament.label}.${side}${stock}${alternative}` });
  }
  const matches = filaments.flatMap(filament => {
    const match = chosen.get(filament.position);
    return match ? [{ position: filament.position, slot: match.tray.slot as number, tray: trayName(match.tray), exact: match.exact }] : [];
  });
  return {
    ams_slots: missing.length === 0 ? filaments.map(filament => chosen.get(filament.position)!.tray.slot as number) : null,
    missing, needs_reslice: needsReslice, steps, matches,
  };
}

export const CLEAR_BED_STEP: SetupStep = { kind: "clear_bed", text: "Clear the bed and make sure the plate is clean and seated." };

/** The numbered list a person reads on their phone. */
export function stepsText(steps: SetupStep[]): string {
  return steps.map((step, index) => `${index + 1}. ${step.text}`).join("\n");
}

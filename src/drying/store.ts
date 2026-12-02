import fs from "node:fs";
import path from "node:path";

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

export const DEFAULT_CONFIG: AmsDryingConfig = { mode: "off", setpoint_gm3: 5, hysteresis_gm3: 0.5, keep_dry_temp_c: 45, keep_dry_max_hours: 2 };

export const CONFIG_LIMITS = {
  setpoint_gm3: [1, 15],
  hysteresis_gm3: [0.1, 3],
  keep_dry_temp_c: [45, 85],
  keep_dry_max_hours: [1, 12],
} as const;

export type Phase =
  /** Watching; nothing to do, or waiting for a condition named in `reason`. */
  | "idle"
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
  run: { kind: "keep_dry" | "full"; temp: number; hours: number; started_at: number; acknowledged: boolean } | null;
  ended_at: number | null;
  humid_since: number | null;
  last_full_end: number | null;
  cycles: DryingCycle[];
  desiccant: DesiccantState;
}

export interface AmsUnitState { config: AmsDryingConfig; runtime: AmsRuntime }

export interface DryingState { version: 1; units: Record<string, AmsUnitState> }

export const CYCLE_HISTORY = 12;

export function newRuntime(): AmsRuntime {
  return { phase: "idle", reason: "Waiting for the first reading.", run: null, ended_at: null, humid_since: null, last_full_end: null, cycles: [],
    desiccant: { state: "ok", note: null, since: null, verify_started_at: null, verify_peak: null } };
}

export const unitKey = (serial: string, amsId: number) => `${serial}/${amsId}`;

export class DryingError extends Error {}

export class DryingStore {
  private state: DryingState | undefined;
  private chain: Promise<unknown> = Promise.resolve();

  constructor(readonly dir: string) {}

  private get file(): string { return path.join(this.dir, "drying.json"); }

  private load(): DryingState {
    if (this.state) return this.state;
    fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    let state: DryingState = { version: 1, units: {} };
    if (fs.existsSync(this.file)) {
      const parsed = JSON.parse(fs.readFileSync(this.file, "utf8")) as DryingState;
      if (parsed?.version !== 1 || typeof parsed.units !== "object") throw new DryingError("The drying state file is not one this server wrote. Move it aside to start again.");
      state = parsed;
    }
    return (this.state = state);
  }

  read(): DryingState { return structuredClone(this.load()); }

  unit(state: DryingState, serial: string, amsId: number): AmsUnitState {
    return (state.units[unitKey(serial, amsId)] ??= { config: { ...DEFAULT_CONFIG }, runtime: newRuntime() });
  }

  update<T>(change: (state: DryingState) => T | Promise<T>): Promise<T> {
    const run = this.chain.then(async () => {
      const draft = structuredClone(this.load());
      const result = await change(draft);
      const temporary = `${this.file}.${process.pid}.tmp`;
      fs.writeFileSync(temporary, JSON.stringify(draft, null, 2), { mode: 0o600 });
      fs.renameSync(temporary, this.file);
      this.state = draft;
      return result;
    });
    this.chain = run.catch(() => {});
    return run;
  }
}

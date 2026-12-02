import { absoluteHumidity, round1 } from "./humidity.js";
import { REFUSAL_REASONS, dryingPlan, unitName, type AmsReading, type PrinterReading } from "./reading.js";
import { CONFIG_LIMITS, CYCLE_HISTORY, DryingError, DryingStore, type AmsDryingConfig, type AmsUnitState, type DryingCycle, type DryingMode, type DryingState } from "./store.js";

/**
 * Looks after the drying-capable AMS units (AMS 2 Pro and AMS HT) of every printer.
 *
 * Each unit has a mode:
 * - off: nothing is sent.
 * - full: once the AMS has stayed humid for half an hour, a full drying cycle runs at the recipe
 *   temperature of the loaded filaments, at most once a day.
 * - keep_dry: whenever absolute humidity rises above the set point, the heater runs at a low
 *   temperature until humidity is back below it (minus a small margin), then stops.
 *
 * Humidity is judged as absolute humidity (g/m³), which does not fall just because the air warms.
 *
 * It only heats while the printer is idle or finished, the AMS is not feeding, the printer itself
 * reports no reason drying cannot start, and every loaded spool is a known Bambu RFID filament. It
 * re-reads the printer fresh before each start, never retries a start it is unsure of, and never
 * stops drying that someone else started.
 *
 * After each run it records how dry the AMS got once cool, and how long it then stayed dry. When
 * runs stop drying it out, or it goes humid again much sooner than it used to, it asks the person
 * to replace the desiccant, and checks the AMS afterwards to confirm the new desiccant works.
 */
export interface DryingPrinter { name: string; serial: string; model: string }

export interface DryingNotification { title: string; message: string; tag: string }

export interface DryingPorts {
  printers(): DryingPrinter[];
  /** The printer's current report; `fresh` asks for a new one from the printer. */
  read(printer: DryingPrinter, fresh: boolean): Promise<PrinterReading>;
  /** Sends one print command; resolves once the printer's broker accepted it. */
  send(printer: DryingPrinter, command: Record<string, unknown>): Promise<void>;
  publish?(snapshot: Record<string, unknown>): Promise<unknown>;
  notify?(notification: DryingNotification): Promise<unknown>;
  now?(): number;
}

const MINUTE = 60_000, HOUR = 60 * MINUTE;
const FREE_STATES = new Set(["IDLE", "FINISH", "FAILED"]);
/** Above this the AMS is still warm from a run or the room, and humidity is not judged. */
const COOL_C = 35;
const COOL_WAIT = 30 * MINUTE;
const ACK_WAIT = 3 * MINUTE;
const KEEP_DRY_HUMID_FOR = 10 * MINUTE;
const FULL_HUMID_FOR = 30 * MINUTE;
const KEEP_DRY_MIN_ON = 20 * MINUTE;
const KEEP_DRY_MIN_OFF = 30 * MINUTE;
const FULL_REST = 24 * HOUR;
const VERIFY_FOR = 2 * HOUR;
const VERIFY_PEAK_WINDOW = 20 * MINUTE;
const REPUBLISH = 5 * MINUTE;

const clock = (at: number) => new Date(at).toISOString().slice(11, 16) + " UTC";
const median = (values: number[]) => { const sorted = [...values].sort((a, b) => a - b); const middle = Math.floor(sorted.length / 2); return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2; };

export function startCommand(amsId: number, temp: number, hours: number): Record<string, unknown> {
  return { command: "ams_filament_drying", ams_id: amsId, temp, cooling_temp: 45, duration: hours, humidity: 0, mode: 1, rotate_tray: false, filament: "", close_power_conflict: false };
}
export function stopCommand(amsId: number): Record<string, unknown> {
  return { command: "ams_filament_drying", ams_id: amsId, temp: 0, cooling_temp: 0, duration: 0, humidity: 0, mode: 0, rotate_tray: false, filament: "", close_power_conflict: false };
}

/**
 * Whether the desiccant looks spent, from the finished runs, oldest first. Two runs in a row that
 * leave the cooled AMS above the set point, or two runs in a row after which it stays dry for under
 * a third of its usual time (needs at least three earlier runs to know what usual is).
 */
export function desiccantVerdict(cycles: DryingCycle[], setpoint: number): string | null {
  const judged = cycles.filter(cycle => cycle.ah_after !== null);
  const lastTwo = judged.slice(-2);
  if (lastTwo.length === 2 && lastTwo.every(cycle => cycle.ah_after! > setpoint)) {
    return `After the last two heating runs it was still above the set point once cool (${lastTwo.map(cycle => round1(cycle.ah_after!)).join(" and ")} g/m³, set point ${setpoint}).`;
  }
  const held = judged.filter(cycle => cycle.held_hours !== null);
  if (held.length >= 5) {
    const usual = median(held.slice(0, -2).map(cycle => cycle.held_hours!));
    const recent = held.slice(-2).map(cycle => cycle.held_hours!);
    if (usual > 0 && recent.every(hours => hours < usual / 3)) {
      return `It now stays dry for about ${round1(median(recent))} h after heating, where it used to last about ${round1(usual)} h.`;
    }
  }
  return null;
}

export class DryingController {
  private readonly locks = new Map<string, Promise<unknown>>();
  private readonly latest = new Map<string, PrinterReading>();
  private readonly published = new Map<string, { body: string; at: number }>();
  private timer: ReturnType<typeof setInterval> | undefined;
  private ticking: Promise<void> | undefined;

  constructor(readonly store: DryingStore, private readonly ports: DryingPorts, private readonly log: (message: string) => void = message => console.error(message)) {}

  private now(): number { return this.ports.now?.() ?? Date.now(); }

  private locked<T>(serial: string, run: () => Promise<T>): Promise<T> {
    const next = (this.locks.get(serial) ?? Promise.resolve()).then(run, run);
    this.locks.set(serial, next.catch(() => {}));
    return next;
  }

  printer(wanted: string | undefined): DryingPrinter {
    const printers = this.ports.printers();
    if (wanted === undefined) {
      if (printers.length === 1) return printers[0];
      throw new DryingError(`Say which printer: ${printers.map(p => p.name).join(", ") || "none are configured"}.`);
    }
    const key = wanted.trim().toLowerCase();
    const found = printers.find(p => p.name.toLowerCase() === key) ?? printers.find(p => p.serial.toLowerCase() === key);
    if (!found) throw new DryingError(`Unknown printer "${wanted}".`);
    return found;
  }

  start(pollSeconds: number): void {
    if (this.timer) return;
    this.timer = setInterval(() => { void this.tick(); }, Math.max(15, pollSeconds) * 1000);
    this.timer.unref?.();
    void this.tick();
  }

  stop(): void { if (this.timer) clearInterval(this.timer); this.timer = undefined; }

  tick(): Promise<void> {
    return (this.ticking ??= Promise.all(this.ports.printers().map(printer => this.locked(printer.serial, () => this.tickPrinter(printer))
      .catch(error => this.log(`[AMS drying] ${printer.name}: ${error instanceof Error ? error.message : "tick failed"}`))))
      .then(() => {}).finally(() => { this.ticking = undefined; }));
  }

  private async tickPrinter(printer: DryingPrinter): Promise<void> {
    let reading: PrinterReading;
    try { reading = await this.ports.read(printer, false); }
    catch {
      // Nothing is decided without a reading. A run this service started ends by itself at its time limit.
      await this.store.update(state => {
        for (const [key, unit] of Object.entries(state.units)) if (key.startsWith(`${printer.serial}/`) && unit.runtime.phase !== "suspended") unit.runtime.reason = "The printer could not be read.";
      });
      return this.publish(printer);
    }
    this.latest.set(printer.serial, reading);
    for (const unit of reading.units) await this.tickUnit(printer, reading, unit);
    return this.publish(printer);
  }

  private async tickUnit(printer: DryingPrinter, reading: PrinterReading, ams: AmsReading): Promise<void> {
    const now = this.now();
    const ah = absoluteHumidity(ams.temperature, ams.humidity);
    const notes: DryingNotification[] = [];
    const sends: Array<{ command: Record<string, unknown>; after: (ok: boolean, error?: string) => Promise<void> }> = [];
    const name = unitName(ams.ams_id);
    await this.store.update(state => {
      const { config, runtime } = this.store.unit(state, printer.serial, ams.ams_id);
      const desiccant = runtime.desiccant;

      // Checking new desiccant runs in every mode: it only watches.
      if (desiccant.state === "verifying" && desiccant.verify_started_at !== null) {
        // Heat dries the AMS by itself, so the 2 hours only count while nothing is heating and the AMS is cool.
        // Any heating, or a warm AMS, starts the window again.
        if (ams.remaining_minutes > 0 || runtime.phase === "heating" || runtime.phase === "manual" || ams.temperature > COOL_C) {
          desiccant.verify_started_at = now; desiccant.verify_peak = null;
        }
        if (now - desiccant.verify_started_at <= VERIFY_PEAK_WINDOW) desiccant.verify_peak = Math.max(desiccant.verify_peak ?? ah, ah);
        if (now - desiccant.verify_started_at >= VERIFY_FOR) {
          const peak = desiccant.verify_peak ?? ah;
          if (ah <= config.setpoint_gm3 || ah <= peak * 0.8) {
            Object.assign(desiccant, { state: "ok", note: null, since: now, verify_started_at: null, verify_peak: null });
            runtime.cycles = []; // new desiccant: learn what "usual" is again
            notes.push({ title: `${printer.name}: ${name} desiccant OK`, tag: `bambu-drying-${printer.serial}-${ams.ams_id}`,
              message: `${name} has dried from ${round1(peak)} to ${round1(ah)} g/m³ since you replaced the desiccant.` });
          } else {
            Object.assign(desiccant, { state: "replace", since: now, verify_started_at: null, verify_peak: null,
              note: `${name} has not got drier in the 2 hours since the desiccant was marked replaced (${round1(peak)} → ${round1(ah)} g/m³). Check the desiccant is fresh and the lid is shut.` });
            notes.push({ title: `${printer.name}: ${name} desiccant`, tag: `bambu-drying-${printer.serial}-${ams.ams_id}`, message: desiccant.note! });
          }
        }
      }

      const mine = runtime.phase === "heating" && runtime.run !== null;

      if (config.mode === "off") {
        if (mine && ams.remaining_minutes > 0) {
          sends.push({ command: stopCommand(ams.ams_id), after: ok => this.ended(printer, ams, ok ? "Stopped because drying was turned off." : "Drying was turned off, but the stop was not confirmed; the run ends by itself at its time limit.") });
        } else if (mine && (runtime.run!.acknowledged || now - runtime.run!.started_at > ACK_WAIT)) {
          this.finishRun(runtime, now, ah, "Automatic drying is off.");
        } else if (!mine && runtime.phase !== "suspended") { runtime.phase = "idle"; runtime.reason = "Automatic drying is off."; }
        return;
      }

      // Drying that someone else started is theirs: watch it, never stop it.
      if (ams.remaining_minutes > 0 && !mine) {
        if (runtime.phase !== "suspended") { runtime.phase = "manual"; runtime.reason = `Drying started outside this service; ${ams.remaining_minutes} min left. Leaving it alone.`; }
        return;
      }
      if (runtime.phase === "manual") {
        runtime.phase = "cooling"; runtime.ended_at = now; runtime.last_full_end = now;
        runtime.reason = "A drying run started elsewhere has ended; waiting for the AMS to cool.";
        return;
      }

      if (mine) {
        const run = runtime.run!;
        if (!run.acknowledged) {
          if (ams.remaining_minutes > 0) run.acknowledged = true;
          else if (now - run.started_at > ACK_WAIT) {
            this.suspend(runtime, `The AMS showed no drying within ${ACK_WAIT / MINUTE} minutes of the start command. It is not retried; check the AMS, then resume.`);
            notes.push({ title: `${printer.name}: ${name} drying needs you`, tag: `bambu-drying-${printer.serial}-${ams.ams_id}`, message: runtime.reason });
            return;
          } else return;
        }
        if (ams.remaining_minutes === 0) {
          this.finishRun(runtime, now, ah, "The heating run has ended; waiting for the AMS to cool.");
          return;
        }
        runtime.reason = `Heating at ${run.temp} °C (${run.kind === "keep_dry" ? "keep dry" : "full dry"}); ${round1(ah)} g/m³, ${ams.remaining_minutes} min left at most.`;
        if (run.kind === "keep_dry" && now - run.started_at >= KEEP_DRY_MIN_ON && ah <= config.setpoint_gm3 - config.hysteresis_gm3) {
          sends.push({ command: stopCommand(ams.ams_id), after: ok => this.ended(printer, ams, ok
            ? `Dry again (${round1(ah)} g/m³); heater off.` : "Dry again, but the stop was not confirmed; the run ends by itself at its time limit.") });
        }
        return;
      }

      if (runtime.phase === "suspended") return;

      if (runtime.phase === "cooling") {
        if (ams.temperature > COOL_C || runtime.ended_at === null || now - runtime.ended_at < COOL_WAIT) {
          runtime.reason = `Cooling after drying (${ams.temperature} °C); humidity is judged once it is cool.`;
          return;
        }
        const cycle = runtime.cycles[runtime.cycles.length - 1];
        if (cycle && cycle.ah_after === null) { cycle.ah_after = ah; cycle.cooled_at = now; if (ah > config.setpoint_gm3) cycle.held_hours = 0; }
        runtime.phase = "idle";
        this.checkDesiccant(printer, ams, config, runtime, notes);
      }

      // How long the last run's dryness lasted.
      const last = runtime.cycles[runtime.cycles.length - 1];
      if (last?.cooled_at != null && last.held_hours === null && ah > config.setpoint_gm3) {
        last.held_hours = (now - last.cooled_at) / HOUR;
        this.checkDesiccant(printer, ams, config, runtime, notes);
      }

      const wait = (reason: string, keepHumid = false) => { runtime.reason = reason; if (!keepHumid) runtime.humid_since = null; };
      if (desiccant.state === "verifying") return wait("Checking the new desiccant: no heating for 2 hours.");
      if (reading.state === null || !FREE_STATES.has(reading.state)) return wait(`The printer is ${reading.state ? reading.state.toLowerCase() : "in an unknown state"}; drying waits until it is idle.`);
      if (reading.ams_status !== 0 || reading.tray_now !== 255) return wait("The AMS is busy feeding filament.");
      if (ams.refusal_reasons === null) return wait("The printer did not say whether drying can start.");
      if (ams.refusal_reasons.length) return wait(`The printer says drying cannot start: ${ams.refusal_reasons.map(code => REFUSAL_REASONS[code] ?? `reason ${code}`).join(", ")}.`);
      const plan = dryingPlan(ams);
      if (!plan.ready) return wait(plan.reason);
      if (config.mode === "full" && "refused" in plan.full) return wait(plan.full.refused);
      if (ams.temperature > COOL_C) return wait(`The AMS is warm (${ams.temperature} °C); humidity is judged once it is cool.`);
      if (ah <= config.setpoint_gm3) return wait(`Dry: ${round1(ah)} g/m³ (set point ${config.setpoint_gm3}).`);
      runtime.humid_since ??= now;
      const humidFor = config.mode === "full" ? FULL_HUMID_FOR : KEEP_DRY_HUMID_FOR;
      if (now - runtime.humid_since < humidFor) return wait(`Humid: ${round1(ah)} g/m³ (set point ${config.setpoint_gm3}); making sure it stays humid before heating.`, true);
      const rest = config.mode === "full" ? (runtime.last_full_end ?? 0) + FULL_REST : (runtime.ended_at ?? 0) + KEEP_DRY_MIN_OFF;
      if (now < rest) return wait(`Humid, but resting after the last run until ${clock(rest)}.`, true);
      const temp = config.mode === "full" ? (plan.full as { temp: number }).temp : Math.min(config.keep_dry_temp_c, plan.keep_dry_max_temp);
      const hours = config.mode === "full" ? (plan.full as { hours: number }).hours : config.keep_dry_max_hours;
      const kind = config.mode === "full" ? "full" : "keep_dry";
      sends.push({ command: startCommand(ams.ams_id, temp, hours), after: async () => {} });
      runtime.reason = `Starting ${kind === "full" ? "a full dry" : "keep-dry heating"} at ${temp} °C for up to ${hours} h.`;
      // Recorded before the command goes, so a crash mid-send is never mistaken for no start.
      runtime.phase = "heating";
      runtime.run = { kind, temp, hours, started_at: now, acknowledged: false };
      runtime.cycles.push({ kind, started_at: now, ended_at: null, ah_before: ah, ah_after: null, cooled_at: null, held_hours: null });
      runtime.cycles.splice(0, Math.max(0, runtime.cycles.length - CYCLE_HISTORY));
      runtime.humid_since = null;
    });

    for (const send of sends) {
      const isStart = send.command.mode === 1;
      if (isStart && !(await this.freshStillHumid(printer, ams.ams_id, send.command))) continue;
      try { await this.ports.send(printer, send.command); await send.after(true); }
      catch (error) {
        const message = error instanceof Error ? error.message : "no answer";
        if (isStart) {
          await this.store.update(state => this.suspend(this.store.unit(state, printer.serial, ams.ams_id).runtime,
            `The start command may not have reached the printer (${message}). It is not retried; check the AMS, then resume.`));
          notes.push({ title: `${printer.name}: ${name} drying needs you`, tag: `bambu-drying-${printer.serial}-${ams.ams_id}`, message: `The drying start may not have reached the printer: ${message}` });
        } else await send.after(false, message);
      }
    }
    for (const note of notes) await this.ports.notify?.(note);
  }

  /**
   * The start is only sent if a fresh report still shows the same conditions, and the planned run is still safe
   * for the spools the fresh report shows (it may list different ones); otherwise it is undone.
   */
  private async freshStillHumid(printer: DryingPrinter, amsId: number, command: Record<string, unknown>): Promise<boolean> {
    let fresh: PrinterReading | undefined;
    try { fresh = await this.ports.read(printer, true); } catch { fresh = undefined; }
    const unit = fresh?.units.find(entry => entry.ams_id === amsId);
    const state = this.store.read().units[`${printer.serial}/${amsId}`];
    const ok = !!fresh && !!unit && !!state && fresh.state !== null && FREE_STATES.has(fresh.state) && fresh.ams_status === 0 && fresh.tray_now === 255
      && unit.remaining_minutes === 0 && Array.isArray(unit.refusal_reasons) && unit.refusal_reasons.length === 0 && unit.temperature <= COOL_C
      && absoluteHumidity(unit.temperature, unit.humidity) > state.config.setpoint_gm3 && this.planStillFits(unit, state.runtime.run, command);
    if (!ok) {
      await this.store.update(draft => {
        const runtime = this.store.unit(draft, printer.serial, amsId).runtime;
        if (runtime.phase === "heating" && runtime.run && !runtime.run.acknowledged) {
          runtime.phase = "idle"; runtime.run = null; runtime.cycles.pop();
          runtime.reason = "Conditions changed just before heating, so nothing was sent.";
        }
      });
    }
    return ok;
  }

  /** The queued run, checked against the plan for what the fresh report shows is loaded now. */
  private planStillFits(unit: AmsReading, run: AmsUnitState["runtime"]["run"], command: Record<string, unknown>): boolean {
    const plan = dryingPlan(unit);
    if (!plan.ready || !run || command.temp !== run.temp || command.duration !== run.hours) return false;
    if (run.kind === "full") return !("refused" in plan.full) && plan.full.temp === run.temp && plan.full.hours === run.hours;
    return run.temp <= plan.keep_dry_max_temp;
  }

  private finishRun(runtime: AmsUnitState["runtime"], now: number, _ah: number, reason: string): void {
    const run = runtime.run;
    runtime.phase = "cooling"; runtime.run = null; runtime.ended_at = now; runtime.reason = reason;
    if (run?.kind === "full") runtime.last_full_end = now;
    const cycle = runtime.cycles[runtime.cycles.length - 1];
    if (cycle && cycle.ended_at === null) cycle.ended_at = now;
  }

  private async ended(printer: DryingPrinter, ams: AmsReading, reason: string): Promise<void> {
    const now = this.now();
    await this.store.update(state => {
      const runtime = this.store.unit(state, printer.serial, ams.ams_id).runtime;
      if (runtime.phase === "heating") this.finishRun(runtime, now, absoluteHumidity(ams.temperature, ams.humidity), reason);
    });
  }

  private suspend(runtime: AmsUnitState["runtime"], reason: string): void {
    runtime.phase = "suspended"; runtime.reason = reason; runtime.run = null; runtime.humid_since = null;
    const cycle = runtime.cycles[runtime.cycles.length - 1];
    if (cycle && cycle.ended_at === null) runtime.cycles.pop();
  }

  private checkDesiccant(printer: DryingPrinter, ams: AmsReading, config: AmsDryingConfig, runtime: AmsUnitState["runtime"], notes: DryingNotification[]): void {
    if (runtime.desiccant.state !== "ok") return;
    const verdict = desiccantVerdict(runtime.cycles, config.setpoint_gm3);
    if (!verdict) return;
    Object.assign(runtime.desiccant, { state: "replace", note: verdict, since: this.now() });
    notes.push({ title: `${printer.name}: replace the ${unitName(ams.ams_id)} desiccant`, tag: `bambu-drying-${printer.serial}-${ams.ams_id}`,
      message: `${verdict} It is on your 3D printing tasks; tick it once the desiccant is replaced and the AMS will be checked.` });
  }

  /** Changes a unit's settings. Turning a mode off stops a run this service started on the next pass. */
  async configure(serialOrName: string | undefined, amsId: number, changes: Partial<AmsDryingConfig>): Promise<Record<string, unknown>> {
    const printer = this.printer(serialOrName);
    const result = await this.locked(printer.serial, () => this.store.update(state => {
      const unit = this.store.unit(state, printer.serial, amsId);
      const next = { ...unit.config };
      if (changes.mode !== undefined) {
        if (!(["off", "full", "keep_dry"] as DryingMode[]).includes(changes.mode)) throw new DryingError("mode is off, full or keep_dry.");
        next.mode = changes.mode;
      }
      for (const key of Object.keys(CONFIG_LIMITS) as Array<keyof typeof CONFIG_LIMITS>) {
        const value = changes[key];
        if (value === undefined) continue;
        const [low, high] = CONFIG_LIMITS[key];
        if (typeof value !== "number" || !Number.isFinite(value) || value < low || value > high) throw new DryingError(`${key} must be between ${low} and ${high}.`);
        next[key] = key === "keep_dry_temp_c" || key === "keep_dry_max_hours" ? Math.round(value) : round1(value);
      }
      if (next.hysteresis_gm3 >= next.setpoint_gm3) throw new DryingError("hysteresis_gm3 must be smaller than setpoint_gm3.");
      unit.config = next;
      return { printer: printer.name, ams: unitName(amsId), config: next };
    }));
    void this.tick();
    return result;
  }

  /** Lets a suspended unit carry on; the next pass decides afresh from a new reading. */
  async resume(serialOrName: string | undefined, amsId: number): Promise<Record<string, unknown>> {
    const printer = this.printer(serialOrName);
    const done = await this.locked(printer.serial, () => this.store.update(state => {
      const runtime = this.store.unit(state, printer.serial, amsId).runtime;
      if (runtime.phase !== "suspended") return false;
      runtime.phase = "idle"; runtime.reason = "Resumed; checking again."; runtime.humid_since = null;
      return true;
    }));
    void this.tick();
    return { printer: printer.name, ams: unitName(amsId), resumed: done };
  }

  /** The person says the desiccant was replaced: the next two hours check that the AMS dries out. */
  async desiccantReplaced(serialOrName: string | undefined, amsId: number): Promise<Record<string, unknown>> {
    const printer = this.printer(serialOrName);
    const now = this.now();
    await this.locked(printer.serial, () => this.store.update(state => {
      const desiccant = this.store.unit(state, printer.serial, amsId).runtime.desiccant;
      Object.assign(desiccant, { state: "verifying", note: null, since: now, verify_started_at: now, verify_peak: null });
    }));
    await this.publish(printer, true);
    return { printer: printer.name, ams: unitName(amsId), checking_until: new Date(now + VERIFY_FOR).toISOString() };
  }

  /** A ticked task from Home Assistant: check that what it asked for is really done. */
  async verifyTask(serialOrName: string | undefined, taskId: string): Promise<Record<string, unknown>> {
    const match = /^(desiccant|attention)-([0-9]{1,3})$/.exec(taskId);
    if (!match) throw new DryingError("Unknown drying task.");
    const amsId = Number(match[2]);
    return match[1] === "desiccant" ? this.desiccantReplaced(serialOrName, amsId) : this.resume(serialOrName, amsId);
  }

  /** What tools and Home Assistant show for one printer. */
  snapshot(printer: DryingPrinter, state: DryingState = this.store.read()): Record<string, unknown> {
    const reading = this.latest.get(printer.serial);
    const units = (reading?.units ?? []).map(ams => {
      const unit = state.units[`${printer.serial}/${ams.ams_id}`] ?? { config: { mode: "off" }, runtime: undefined } as unknown as AmsUnitState;
      const runtime = unit.runtime;
      const plan = dryingPlan(ams);
      const held = (runtime?.cycles ?? []).filter(cycle => cycle.held_hours !== null).map(cycle => cycle.held_hours!);
      return {
        ams_id: ams.ams_id, name: unitName(ams.ams_id), model: ams.model,
        humidity: ams.humidity, temperature: ams.temperature, absolute_humidity: round1(absoluteHumidity(ams.temperature, ams.humidity)),
        remaining_minutes: ams.remaining_minutes,
        config: unit.config,
        phase: runtime?.phase ?? "idle", reason: runtime?.reason ?? "Automatic drying is off.",
        heating: runtime?.run ? { kind: runtime.run.kind, temp: runtime.run.temp, hours: runtime.run.hours, started_at: new Date(runtime.run.started_at).toISOString() } : null,
        materials: plan.ready ? plan.names : [],
        keep_dry_max_temp: plan.ready ? plan.keep_dry_max_temp : null,
        full_dry: plan.ready && !("refused" in plan.full) ? plan.full : null,
        last_run: (() => { const cycle = runtime?.cycles[runtime.cycles.length - 1]; return cycle ? { ...cycle, started_at: new Date(cycle.started_at).toISOString(), ended_at: cycle.ended_at ? new Date(cycle.ended_at).toISOString() : null, cooled_at: cycle.cooled_at ? new Date(cycle.cooled_at).toISOString() : null, ah_before: round1(cycle.ah_before), ah_after: cycle.ah_after === null ? null : round1(cycle.ah_after), held_hours: cycle.held_hours === null ? null : round1(cycle.held_hours) } : null; })(),
        runs: runtime?.cycles.length ?? 0,
        typical_dry_hours: held.length >= 3 ? round1(median(held)) : null,
        desiccant: runtime?.desiccant.state ?? "ok", desiccant_note: runtime?.desiccant.note ?? null,
      };
    });
    const tasks = units.flatMap(unit => [
      ...(unit.desiccant === "replace" ? [{ id: `desiccant-${unit.ams_id}`, ams_id: unit.ams_id, kind: "desiccant",
        summary: `${printer.name}: replace the desiccant in ${unit.name}`,
        description: `${unit.desiccant_note ?? ""} Tick this once it is replaced; ${unit.name} is then checked for 2 hours to confirm it dries out.`.trim() }] : []),
      ...(unit.phase === "suspended" ? [{ id: `attention-${unit.ams_id}`, ams_id: unit.ams_id, kind: "attention",
        summary: `${printer.name}: check ${unit.name} drying`, description: `${unit.reason} Tick this to let drying carry on.` }] : []),
    ]);
    return { printer: printer.name, serial: printer.serial, units, tasks };
  }

  private async publish(printer: DryingPrinter, force = false): Promise<void> {
    if (!this.ports.publish) return;
    const snapshot = this.snapshot(printer);
    const body = JSON.stringify(snapshot);
    const last = this.published.get(printer.serial);
    if (!force && last && last.body === body && this.now() - last.at < REPUBLISH) return;
    this.published.set(printer.serial, { body, at: this.now() });
    try { await this.ports.publish(snapshot); } catch { /* the next pass sends it again */ }
  }

  async publishAll(): Promise<void> {
    for (const printer of this.ports.printers()) await this.publish(printer, true);
  }

  /** A command event from Home Assistant; failures go to the phone, since nobody else is watching. */
  async command(data: Record<string, unknown>): Promise<void> {
    let printer: DryingPrinter | undefined;
    try {
      if (typeof data.serial !== "string") throw new DryingError("A drying command needs the printer serial.");
      printer = this.printer(data.serial);
      const amsId = Number(data.ams_id);
      switch (data.action) {
        case "configure": {
          const config = data.config && typeof data.config === "object" ? data.config as Partial<AmsDryingConfig> : {};
          if (!Number.isInteger(amsId)) throw new DryingError("A drying setting needs the AMS id.");
          await this.configure(printer.serial, amsId, config);
          break;
        }
        case "resume": await this.resume(printer.serial, amsId); break;
        case "desiccant_replaced": await this.desiccantReplaced(printer.serial, amsId); break;
        case "verify_task": await this.verifyTask(printer.serial, String(data.task_id ?? "")); break;
        default: throw new DryingError(`Unknown drying command "${String(data.action)}".`);
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : "The drying command could not be carried out.";
      this.log(`[AMS drying] ${message}`);
      if (printer) await this.ports.notify?.({ title: `${printer.name}: AMS drying`, tag: `bambu-drying-${printer.serial}-reply`, message });
      if (printer) await this.publish(printer, true);
    }
  }
}

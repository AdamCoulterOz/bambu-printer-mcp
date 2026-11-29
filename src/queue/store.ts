import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

/**
 * The print queue's durable state: one ordered list of jobs per printer serial,
 * kept as a single JSON file and replaced atomically on every change. A job is
 * one plate of one sliced file, printed `quantity` times. The queue owns a
 * private copy of each job's sliced file (and, when given, its source project),
 * so removing a workspace artifact never changes what a queued job prints.
 *
 * Nothing here contacts a printer. The dispatcher (dispatcher.ts) moves jobs
 * through their states, and every print still goes through print_3mf's checks.
 */
export type JobState =
  /** Waiting its turn, or waiting for the printer to finish what it is doing. */
  | "queued"
  /** At the front; the person has been asked to prepare the printer and confirm. */
  | "awaiting_setup"
  /** Confirmed; the fresh check and print start are running. */
  | "starting"
  /** A copy was handed to the printer and has not finished yet. */
  | "printing"
  /** Stopped until a person looks: a failed or uncertain print, never retried by itself. */
  | "needs_attention";

export interface QueueFilament {
  /** Zero-based project filament position the plate prints with. */
  position: number;
  tray_info_idx: string | null;
  type: string | null;
  /** RRGGBB, upper case, or null when the file declares none. */
  color: string | null;
  /** What to call it when asking a person to load it, such as "White PETG HF". */
  label: string;
  /** On a two-nozzle printer, the physical nozzle the plate was sliced to print it with (0 right/main, 1 left/deputy). */
  nozzle?: number | null;
}

export interface QueueFile { path: string; sha256: string; size_bytes: number; filename: string }

export interface SetupStep {
  kind: "clear_bed" | "load_filament" | "fit_hotend" | "fit_plate" | "apply_glue" | "maintenance" | "printer_check" | "reslice";
  text: string;
  position?: number;
}

export interface QueueJob {
  id: string;
  name: string;
  project: string | null;
  plate_index: number;
  quantity: number;
  completed: number;
  file: QueueFile;
  /** The unsliced project this plate came from, kept so the job can be resliced for another setup. */
  project_file: QueueFile | null;
  /** The setup the file was sliced and checked for. */
  setup: {
    model: string;
    nozzle_diameters: number[];
    bed_type: string | null;
    materials: string[];
    filaments: QueueFilament[];
    estimate: { minutes: number | null; grams: number | null };
  };
  state: JobState;
  /** Why the job is waiting or stopped, in words a person can act on. */
  detail: string | null;
  steps: SetupStep[];
  /** Binds a confirmation to the request the person was shown. */
  setup_token: string | null;
  /** Whether the printer was seen working on the current copy, so an old FINISH is not mistaken for this one. */
  saw_running: boolean;
  added_at: string;
  notified_at: string | null;
  started_at: string | null;
}

export interface PrinterQueue { paused: boolean; jobs: QueueJob[] }

/** What the person owns for a printer, and what was fitted when they last confirmed a setup. */
export interface PrinterEquipment {
  /** Every hotend owned for this printer by nozzle size, fitted or spare, such as [0.4, 0.4, 0.2]. */
  hotends_mm: number[];
  /** The size on each nozzle (index 0 first), as last confirmed or reported; null when unknown. */
  installed_hotends_mm: number[] | null;
  /** Build plates owned, as bed types (textured_plate, engineering_plate, ...). */
  plates: string[];
  installed_plate: string | null;
  accessories: Array<{ name: string; installed: boolean; note?: string }>;
}

export interface MaintenanceTask {
  id: string;
  title: string;
  /** Due after this many hours of queue printing, this many prints, or whichever comes first. */
  every_hours: number | null;
  every_prints: number | null;
  hours_since: number;
  prints_since: number;
  last_done: string | null;
}

export interface FinishedJob {
  id: string; name: string; project: string | null; printer_serial: string; plate_index: number;
  quantity: number; completed: number; outcome: "printed" | "removed" | "skipped"; finished_at: string;
}

export interface QueueState {
  version: 1;
  printers: Record<string, PrinterQueue>;
  history: FinishedJob[];
  equipment: Record<string, PrinterEquipment>;
  maintenance: Record<string, MaintenanceTask[]>;
}

const HISTORY_LIMIT = 100;
export const MAX_JOBS_PER_PRINTER = 200;
export const MAX_QUANTITY = 500;

export const newId = (bytes = 6): string => randomBytes(bytes).toString("hex");

export class QueueError extends Error {}

export class QueueStore {
  private state: QueueState | undefined;
  private chain: Promise<unknown> = Promise.resolve();

  constructor(readonly dir: string) {}

  private get file(): string { return path.join(this.dir, "queue.json"); }
  get filesDir(): string { return path.join(this.dir, "files"); }

  private load(): QueueState {
    if (this.state) return this.state;
    fs.mkdirSync(this.filesDir, { recursive: true, mode: 0o700 });
    let state: QueueState = { version: 1, printers: {}, history: [], equipment: {}, maintenance: {} };
    if (fs.existsSync(this.file)) {
      const parsed = JSON.parse(fs.readFileSync(this.file, "utf8")) as QueueState;
      if (parsed?.version !== 1 || typeof parsed.printers !== "object" || !Array.isArray(parsed.history)) {
        throw new QueueError("The print queue file is not one this server wrote. Move it aside to start a new queue.");
      }
      state = { ...parsed, equipment: parsed.equipment ?? {}, maintenance: parsed.maintenance ?? {} };
    }
    return (this.state = state);
  }

  private save(state: QueueState): void {
    const temporary = `${this.file}.${process.pid}.tmp`;
    fs.writeFileSync(temporary, JSON.stringify(state, null, 2), { mode: 0o600 });
    fs.renameSync(temporary, this.file);
  }

  /** A copy of the current state; changing it changes nothing. */
  read(): QueueState { return structuredClone(this.load()); }

  /** One change at a time: the change sees the latest state and is saved before the next starts. */
  update<T>(change: (state: QueueState) => T | Promise<T>): Promise<T> {
    const run = this.chain.then(async () => {
      const draft = structuredClone(this.load());
      const result = await change(draft);
      this.save(draft);
      this.state = draft;
      return result;
    });
    this.chain = run.catch(() => {});
    return run;
  }

  /** Copies a file into the queue's own storage and returns where it is kept. */
  keepFile(jobId: string, source: string, filename: string, sha256: string): QueueFile {
    const dir = path.join(this.filesDir, jobId);
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const safe = path.basename(filename).replace(/[^A-Za-z0-9._ -]/g, "_") || "file";
    const target = path.join(dir, safe);
    fs.copyFileSync(source, target);
    return { path: target, sha256, size_bytes: fs.statSync(target).size, filename: safe };
  }

  dropFiles(jobId: string): void {
    fs.rmSync(path.join(this.filesDir, jobId), { recursive: true, force: true });
  }
}

export function queueFor(state: QueueState, serial: string): PrinterQueue {
  return (state.printers[serial] ??= { paused: false, jobs: [] });
}

export function findJob(state: QueueState, jobId: string): { serial: string; queue: PrinterQueue; job: QueueJob; index: number } | undefined {
  for (const [serial, queue] of Object.entries(state.printers)) {
    const index = queue.jobs.findIndex(job => job.id === jobId);
    if (index >= 0) return { serial, queue, job: queue.jobs[index], index };
  }
  return undefined;
}

export function finishJob(state: QueueState, serial: string, job: QueueJob, outcome: FinishedJob["outcome"]): void {
  const queue = queueFor(state, serial);
  queue.jobs = queue.jobs.filter(entry => entry.id !== job.id);
  state.history.unshift({
    id: job.id, name: job.name, project: job.project, printer_serial: serial, plate_index: job.plate_index,
    quantity: job.quantity, completed: job.completed, outcome, finished_at: new Date().toISOString(),
  });
  state.history.length = Math.min(state.history.length, HISTORY_LIMIT);
}

/** Puts a job back to waiting its turn, forgetting the request the person was shown. */
export function resetJob(job: QueueJob, detail: string | null = null): void {
  job.state = "queued";
  job.detail = detail;
  job.steps = [];
  job.setup_token = null;
  job.saw_running = false;
  job.notified_at = null;
  job.started_at = null;
}

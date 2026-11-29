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
"queued"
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
export interface QueueFile {
    path: string;
    sha256: string;
    size_bytes: number;
    filename: string;
}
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
        estimate: {
            minutes: number | null;
            grams: number | null;
        };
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
export interface PrinterQueue {
    paused: boolean;
    jobs: QueueJob[];
}
/** What the person owns for a printer, and what was fitted when they last confirmed a setup. */
export interface PrinterEquipment {
    /** Every hotend owned for this printer by nozzle size, fitted or spare, such as [0.4, 0.4, 0.2]. */
    hotends_mm: number[];
    /** The size on each nozzle (index 0 first), as last confirmed or reported; null when unknown. */
    installed_hotends_mm: number[] | null;
    /** Build plates owned, as bed types (textured_plate, engineering_plate, ...). */
    plates: string[];
    installed_plate: string | null;
    accessories: Array<{
        name: string;
        installed: boolean;
        note?: string;
    }>;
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
    id: string;
    name: string;
    project: string | null;
    printer_serial: string;
    plate_index: number;
    quantity: number;
    completed: number;
    outcome: "printed" | "removed" | "skipped";
    finished_at: string;
}
export interface QueueState {
    version: 1;
    printers: Record<string, PrinterQueue>;
    history: FinishedJob[];
    equipment: Record<string, PrinterEquipment>;
    maintenance: Record<string, MaintenanceTask[]>;
}
export declare const MAX_JOBS_PER_PRINTER = 200;
export declare const MAX_QUANTITY = 500;
export declare const newId: (bytes?: number) => string;
export declare class QueueError extends Error {
}
export declare class QueueStore {
    readonly dir: string;
    private state;
    private chain;
    constructor(dir: string);
    private get file();
    get filesDir(): string;
    private load;
    private save;
    /** A copy of the current state; changing it changes nothing. */
    read(): QueueState;
    /** One change at a time: the change sees the latest state and is saved before the next starts. */
    update<T>(change: (state: QueueState) => T | Promise<T>): Promise<T>;
    /** Copies a file into the queue's own storage and returns where it is kept. */
    keepFile(jobId: string, source: string, filename: string, sha256: string): QueueFile;
    dropFiles(jobId: string): void;
}
export declare function queueFor(state: QueueState, serial: string): PrinterQueue;
export declare function findJob(state: QueueState, jobId: string): {
    serial: string;
    queue: PrinterQueue;
    job: QueueJob;
    index: number;
} | undefined;
export declare function finishJob(state: QueueState, serial: string, job: QueueJob, outcome: FinishedJob["outcome"]): void;
/** Puts a job back to waiting its turn, forgetting the request the person was shown. */
export declare function resetJob(job: QueueJob, detail?: string | null): void;

import type { QueueCommand, QueueNotification } from "./home-assistant.js";
import { type LibraryReel, type LoadedTray } from "./setup.js";
import { QueueError, QueueStore, type PrinterQueue, type QueueJob, type QueueState } from "./store.js";
/**
 * Runs each printer's queue. For the job at the front it waits for the printer
 * to be free, tells the person what to prepare, and after they confirm it
 * matches the job's filaments to what is loaded and starts the print through
 * `print`, which is print_3mf with all of its fresh printer checks.
 *
 * It never clears a bed by assumption, never retries a print whose outcome is
 * unknown, and counts a copy as printed only after it saw the printer working
 * on it and then reach FINISH.
 */
export interface PrinterRef {
    name: string;
    serial: string;
    model: string;
}
export type PrintResult = {
    ok: true;
} | {
    ok: false;
    outcome: "not-sent" | "rejected" | "unknown";
    message: string;
};
export interface QueuePorts {
    printers(): PrinterRef[];
    /** The printer's reported state (IDLE, RUNNING, FINISH, ...) and, when it reports them, fitted nozzle sizes. */
    status(printer: PrinterRef): Promise<{
        state: string | null;
        nozzles: number[] | null;
    }>;
    trays(printer: PrinterRef): Promise<LoadedTray[]>;
    library(): Promise<LibraryReel[] | null>;
    print(printer: PrinterRef, job: QueueJob, amsSlots: number[], signal?: AbortSignal): Promise<PrintResult>;
    notify?(notification: QueueNotification): Promise<unknown>;
    /** Resolves false when the snapshot is known not to have been delivered. */
    publish?(snapshot: Record<string, unknown>): Promise<unknown>;
    /** Tells Home Assistant what checking a ticked task found. */
    report?(check: TaskCheck): Promise<unknown>;
    now?(): number;
}
/**
 * Identifies one view of a printer's queue: which jobs are queued, how many copies are left, whether it
 * is paused, what the job at the front is waiting for and, when it is waiting for the person, the exact
 * setup request they were shown. Any change a command could act on gives a new revision. The printer's
 * own reported state is left out, so a status poll does not make a view stale.
 */
export declare function queueRevision(serial: string, queue: PrinterQueue, maintenanceDue: string[]): string;
/**
 * A command that named no view of the queue, or one that is no longer the current view. Nothing was done.
 * - missing: the command carried no usable identity.
 * - backend_snapshot_stale: it named the view this service last delivered, but the queue has changed
 *   since and that change had not been delivered yet. The person saw what they were given.
 * - dashboard_stale: it named an earlier view; this service has already delivered a newer one.
 * - unknown: it named nothing this service remembers issuing (for example from before a restart).
 */
export declare class StaleCommandError extends QueueError {
    readonly kind: "missing" | "backend_snapshot_stale" | "dashboard_stale" | "unknown";
    constructor(kind: "missing" | "backend_snapshot_stale" | "dashboard_stale" | "unknown", message: string);
}
/**
 * What checking a ticked task found:
 * - done: the printer shows it is done.
 * - not_done: the printer shows it is not; `detail` says what is still missing.
 * - person: only the person can know (clearing the bed, fitting a plate); their tick is taken as done.
 * - gone: the queue no longer asks for it.
 */
export interface TaskCheck {
    serial: string;
    uid: string | null;
    kind: string;
    text: string;
    outcome: "done" | "not_done" | "person" | "gone";
    detail: string | null;
}
export type ConfirmResult = {
    started: true;
    job_id: string;
    name: string;
    copy: number;
    quantity: number;
    ams_slots: number[];
    matches: unknown[];
} | {
    started: false;
    job_id: string;
    reason: string;
    steps: string[];
};
export declare class QueueDispatcher {
    readonly store: QueueStore;
    private readonly ports;
    private readonly log;
    private readonly locks;
    private readonly starting;
    /** Each printer's state as last read, for display: it also shows a print the queue did not start. */
    private readonly seen;
    private readonly published;
    /** Per printer: revisions this service has sent, oldest first, and the last one known to have been delivered. */
    private readonly issued;
    /** Setup requests recently shown on phones, with the printer each was for, so a replaced one can be answered. */
    private readonly shown;
    private timer;
    private ticking;
    constructor(store: QueueStore, ports: QueuePorts, log?: (message: string) => void);
    private now;
    private locked;
    printer(wanted: string | undefined): PrinterRef;
    start(pollSeconds: number): void;
    stop(): void;
    /** One pass over every printer. Printers are independent: one that cannot be reached does not hold up another. */
    tick(): Promise<void>;
    private tickPrinter;
    private attention;
    private copyFinished;
    private plan;
    private remember;
    private revision;
    /**
     * Refuses a command unless it names the current view of the printer's queue. Called with the printer's
     * lock held, so the view cannot change between this check and the action. On a refusal the current view
     * is sent again, so the next press is made against what is true now. Returns the accepted revision:
     * queue tools change the store without this lock, so the caller checks it once more inside the store
     * change that carries out the command (see movedOn).
     */
    private assertCurrentView;
    /** For use inside a store change: the queue is no longer the view a command was accepted for. */
    private movedOn;
    /** Tells the person what to prepare for the job at the front, and waits for their confirmation. */
    private requestSetup;
    /**
     * The person says the printer is prepared. Reads the printer again, and
     * starts the print only when every filament the job needs is loaded.
     */
    confirm(serialOrName: string | undefined, options?: {
        token?: string;
        view?: {
            revision: unknown;
        };
        useLoaded?: boolean;
        signal?: AbortSignal;
    }): Promise<ConfirmResult>;
    /** Queue controls that never send anything to a printer. */
    control(serialOrName: string | undefined, action: string, view?: {
        revision: unknown;
    }): Promise<Record<string, unknown>>;
    /**
     * The person ticked a task in Home Assistant. Checks it against the printer where the printer can tell:
     * a filament step is checked against what is loaded now. A step only the person can know is taken as
     * done on their word, and a ticked maintenance task is marked done. When every setup step is ticked
     * (`allTicked`), this is the person saying the printer is ready: it confirms exactly as the Ready button
     * does, with all of its checks, bound to the queue view the ticks were made on.
     */
    verifyTask(serialOrName: string, task: {
        kind: string;
        text: string;
        uid?: string | null;
        revision?: unknown;
        allTicked?: boolean;
    }): Promise<TaskCheck>;
    /** A phone button or Home Assistant command; failures go back to the phone, since nobody else is watching. */
    command(command: QueueCommand): Promise<void>;
    /** What tools and Home Assistant show for one printer. */
    snapshot(printer: PrinterRef, state?: QueueState): Record<string, unknown>;
    private publish;
    /** Publishes every printer again, for a Home Assistant that has just (re)connected. */
    publishAll(): Promise<void>;
}

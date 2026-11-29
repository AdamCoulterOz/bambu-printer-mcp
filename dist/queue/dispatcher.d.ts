import type { QueueCommand, QueueNotification } from "./home-assistant.js";
import { type LibraryReel, type LoadedTray } from "./setup.js";
import { QueueStore, type QueueJob, type QueueState } from "./store.js";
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
    publish?(snapshot: Record<string, unknown>): Promise<unknown>;
    now?(): number;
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
    /** Tells the person what to prepare for the job at the front, and waits for their confirmation. */
    private requestSetup;
    /**
     * The person says the printer is prepared. Reads the printer again, and
     * starts the print only when every filament the job needs is loaded.
     */
    confirm(serialOrName: string | undefined, options?: {
        token?: string;
        useLoaded?: boolean;
        signal?: AbortSignal;
    }): Promise<ConfirmResult>;
    /** Queue controls that never send anything to a printer. */
    control(serialOrName: string | undefined, action: string): Promise<Record<string, unknown>>;
    /** A phone button or Home Assistant command; failures go back to the phone, since nobody else is watching. */
    command(command: QueueCommand): Promise<void>;
    /** What tools and Home Assistant show for one printer. */
    snapshot(printer: PrinterRef, state?: QueueState): Record<string, unknown>;
    private publish;
    /** Publishes every printer again, for a Home Assistant that has just (re)connected. */
    publishAll(): Promise<void>;
}

import { type PrinterReading } from "./reading.js";
import { DryingStore, type AmsDryingConfig, type DryingCycle, type DryingState } from "./store.js";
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
export interface DryingPrinter {
    name: string;
    serial: string;
    model: string;
}
export interface DryingNotification {
    title: string;
    message: string;
    tag: string;
}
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
export declare function startCommand(amsId: number, temp: number, hours: number): Record<string, unknown>;
export declare function stopCommand(amsId: number): Record<string, unknown>;
/**
 * Whether the desiccant looks spent, from the finished runs, oldest first. Two runs in a row that
 * leave the cooled AMS above the set point, or two runs in a row after which it stays dry for under
 * a third of its usual time (needs at least three earlier runs to know what usual is).
 */
export declare function desiccantVerdict(cycles: DryingCycle[], setpoint: number): string | null;
export declare class DryingController {
    readonly store: DryingStore;
    private readonly ports;
    private readonly log;
    private readonly locks;
    private readonly latest;
    private readonly published;
    private timer;
    private ticking;
    constructor(store: DryingStore, ports: DryingPorts, log?: (message: string) => void);
    private now;
    private locked;
    printer(wanted: string | undefined): DryingPrinter;
    start(pollSeconds: number): void;
    stop(): void;
    tick(): Promise<void>;
    private tickPrinter;
    private tickUnit;
    /**
     * The start is only sent if a fresh report still shows the same conditions, and the planned run is still safe
     * for the spools the fresh report shows (it may list different ones); otherwise it is undone.
     */
    private freshStillHumid;
    /** The queued run, checked against the plan for what the fresh report shows is loaded now. */
    private planStillFits;
    private finishRun;
    private ended;
    private suspend;
    private checkDesiccant;
    /** Changes a unit's settings. Turning a mode off stops a run this service started on the next pass. */
    configure(serialOrName: string | undefined, amsId: number, changes: Partial<AmsDryingConfig>): Promise<Record<string, unknown>>;
    /** Lets a suspended unit carry on; the next pass decides afresh from a new reading. */
    resume(serialOrName: string | undefined, amsId: number): Promise<Record<string, unknown>>;
    /** The person says the desiccant was replaced: the next two hours check that the AMS dries out. */
    desiccantReplaced(serialOrName: string | undefined, amsId: number): Promise<Record<string, unknown>>;
    /** A ticked task from Home Assistant: check that what it asked for is really done. */
    verifyTask(serialOrName: string | undefined, taskId: string): Promise<Record<string, unknown>>;
    /** What tools and Home Assistant show for one printer. */
    snapshot(printer: DryingPrinter, state?: DryingState): Record<string, unknown>;
    private publish;
    publishAll(): Promise<void>;
    /** A command event from Home Assistant; failures go to the phone, since nobody else is watching. */
    command(data: Record<string, unknown>): Promise<void>;
}

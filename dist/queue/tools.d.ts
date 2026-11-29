import type { Tool } from "@modelcontextprotocol/sdk/types.js";
import type { PrinterRef, QueueDispatcher } from "./dispatcher.js";
import { type LibraryReel, type LoadedTray } from "./setup.js";
import { type QueueFilament } from "./store.js";
/**
 * The print queue's tools. Adding a job never needs the printer to be set up
 * for it: the sliced plate is checked against the target printer's model and
 * the hardware the person owns, and the queue asks for the rest when the job
 * reaches the front.
 */
export interface QueueToolPorts {
    /** inspect_print_file for the printer's model; throws with the refusal when the file does not pass. */
    inspect(filePath: string, model: string, plateIndex: number): Promise<{
        sha256: string;
        nozzle_diameters: number[];
        materials: string[];
        bed_type: string | null;
        minutes: number | null;
        grams: number | null;
        /** The physical nozzle each project filament position was sliced for, when the file binds them. */
        filament_nozzles: number[] | null;
    }>;
    /** The plate's filaments in the order print_3mf's ams_slots takes them. */
    filaments(filePath: string, plateIndex: number): Promise<Array<Omit<QueueFilament, "label">>>;
    filamentLabel(filament: Omit<QueueFilament, "label">): string;
    /** A verified workspace artifact's server path. */
    artifact(workspaceId: string, artifactId: string): Promise<{
        file_path: string;
        sha256: string;
        filename: string;
    }>;
    presetName(model: string): ((nozzle: string) => string) | undefined;
    live(printer: PrinterRef): Promise<{
        state: string | null;
        nozzles: number[] | null;
        trays: LoadedTray[];
    }>;
    librarySpools(): Promise<Array<Record<string, any>> | null>;
}
export declare const queueTools: Tool[];
export declare const isQueueTool: (name: string) => boolean;
export declare class QueueTools {
    private readonly dispatcher;
    private readonly ports;
    private readonly printers;
    constructor(dispatcher: QueueDispatcher | undefined, ports: QueueToolPorts, printers: () => PrinterRef[]);
    private get queue();
    private printerFor;
    handle(name: string, args: Record<string, any>, signal?: AbortSignal): Promise<Record<string, unknown>>;
    private capabilities;
    private equipment;
    private maintenance;
    /** Inspects one sliced plate for a printer and returns the job's file and setup; throws when it does not pass. */
    private check;
    private source;
    private add;
    private list;
    private edit;
}
/** The library rows the setup planner reads. */
export declare function libraryReels(spools: Array<Record<string, any>> | null): LibraryReel[] | null;

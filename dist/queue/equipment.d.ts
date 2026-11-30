import type { MaintenanceTask, PrinterEquipment, QueueJob, QueueState, SetupStep } from "./store.js";
/** The bed_type argument print tools take for a plate, however the sliced file spelt it. */
export declare function bedTypeArgument(value: string | null | undefined): string | undefined;
export declare const plateName: (value: string | null | undefined) => string;
export declare const samePlate: (a: string | null | undefined, b: string | null | undefined) => boolean;
/** Refuses a job the person has no hardware for. A printer with no recorded equipment accepts anything. */
export declare function assertOwned(equipment: PrinterEquipment | undefined, printerName: string, nozzles: number[], bedType: string | null): void;
/** What has to be swapped on the printer for this job, from the last known fitted hardware. */
export declare function hardwareSteps(equipment: PrinterEquipment | undefined, job: QueueJob, liveNozzles: number[] | null): SetupStep[];
/** Starting points only; change them with printer_maintenance to match the printer's own guide. */
export declare function defaultMaintenance(): MaintenanceTask[];
export declare function maintenanceFor(state: QueueState, serial: string): MaintenanceTask[];
export declare const isDue: (task: MaintenanceTask) => boolean;
export declare function maintenanceSteps(tasks: MaintenanceTask[]): SetupStep[];
/** Counts a finished queue print. Prints started outside the queue are not seen here. */
export declare function recordPrint(state: QueueState, serial: string, hours: number): void;
export declare function markMaintenanceDone(state: QueueState, serial: string, taskIds: string[] | "due"): string[];
/** Everything the person is asked to do before the head job prints, in the order to do it. */
export declare function setupSteps(parts: {
    maintenance: SetupStep[];
    hardware: SetupStep[];
    filaments: SetupStep[];
}): SetupStep[];

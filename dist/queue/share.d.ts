/**
 * Writes each printer's queue snapshot (the same view Home Assistant's event
 * carries) to a shared folder another app reads, such as a lab-app share.
 * One file per printer, `<serial>.json`, replaced atomically, group-readable
 * and never writable by others. The folder holds nothing else of the queue's.
 */
export declare class QueueShare {
    private readonly dir;
    private readonly log;
    constructor(dir: string, log?: (message: string) => void);
    static fromEnv(env: NodeJS.ProcessEnv): QueueShare | undefined;
    write(snapshot: Record<string, unknown>): boolean;
}

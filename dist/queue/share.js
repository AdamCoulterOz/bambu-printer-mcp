import fs from "node:fs";
import path from "node:path";
/**
 * Writes each printer's queue snapshot (the same view Home Assistant's event
 * carries) to a shared folder another app reads, such as a lab-app share.
 * One file per printer, `<serial>.json`, replaced atomically, group-readable
 * and never writable by others. The folder holds nothing else of the queue's.
 */
export class QueueShare {
    constructor(dir, log = message => console.error(message)) {
        this.dir = dir;
        this.log = log;
    }
    static fromEnv(env) {
        const dir = (env.BAMBU_QUEUE_SHARE_DIR ?? "").trim();
        if (!dir)
            return undefined;
        if (!path.isAbsolute(dir))
            throw new Error("BAMBU_QUEUE_SHARE_DIR must be an absolute path.");
        return new QueueShare(dir);
    }
    write(snapshot) {
        const serial = String(snapshot.serial ?? "");
        if (!/^[A-Za-z0-9]{1,64}$/.test(serial))
            return false;
        const file = path.join(this.dir, `${serial}.json`);
        const temporary = path.join(this.dir, `.${serial}.${process.pid}.tmp`);
        try {
            fs.writeFileSync(temporary, `${JSON.stringify({ ...snapshot, updated_at: new Date().toISOString() }, null, 2)}\n`, { mode: 0o640, flag: "wx" });
            fs.chmodSync(temporary, 0o640);
            fs.renameSync(temporary, file);
            return true;
        }
        catch (error) {
            try {
                fs.rmSync(temporary, { force: true });
            }
            catch { /* nothing to remove */ }
            this.log(`[Print queue] Writing the shared queue file failed: ${error instanceof Error ? error.message : "unknown error"}`);
            return false;
        }
    }
}

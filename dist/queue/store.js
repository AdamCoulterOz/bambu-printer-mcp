import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
const HISTORY_LIMIT = 100;
export const MAX_JOBS_PER_PRINTER = 200;
export const MAX_QUANTITY = 500;
export const newId = (bytes = 6) => randomBytes(bytes).toString("hex");
export class QueueError extends Error {
}
export class QueueStore {
    constructor(dir) {
        this.dir = dir;
        this.chain = Promise.resolve();
    }
    get file() { return path.join(this.dir, "queue.json"); }
    get filesDir() { return path.join(this.dir, "files"); }
    load() {
        if (this.state)
            return this.state;
        fs.mkdirSync(this.filesDir, { recursive: true, mode: 0o700 });
        let state = { version: 1, printers: {}, history: [], equipment: {}, maintenance: {} };
        if (fs.existsSync(this.file)) {
            const parsed = JSON.parse(fs.readFileSync(this.file, "utf8"));
            if (parsed?.version !== 1 || typeof parsed.printers !== "object" || !Array.isArray(parsed.history)) {
                throw new QueueError("The print queue file is not one this server wrote. Move it aside to start a new queue.");
            }
            state = { ...parsed, equipment: parsed.equipment ?? {}, maintenance: parsed.maintenance ?? {} };
        }
        return (this.state = state);
    }
    save(state) {
        const temporary = `${this.file}.${process.pid}.tmp`;
        fs.writeFileSync(temporary, JSON.stringify(state, null, 2), { mode: 0o600 });
        fs.renameSync(temporary, this.file);
    }
    /** A copy of the current state; changing it changes nothing. */
    read() { return structuredClone(this.load()); }
    /** One change at a time: the change sees the latest state and is saved before the next starts. */
    update(change) {
        const run = this.chain.then(async () => {
            const draft = structuredClone(this.load());
            const result = await change(draft);
            this.save(draft);
            this.state = draft;
            return result;
        });
        this.chain = run.catch(() => { });
        return run;
    }
    /** Copies a file into the queue's own storage and returns where it is kept. */
    keepFile(jobId, source, filename, sha256) {
        const dir = path.join(this.filesDir, jobId);
        fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
        const safe = path.basename(filename).replace(/[^A-Za-z0-9._ -]/g, "_") || "file";
        const target = path.join(dir, safe);
        fs.copyFileSync(source, target);
        return { path: target, sha256, size_bytes: fs.statSync(target).size, filename: safe };
    }
    dropFiles(jobId) {
        fs.rmSync(path.join(this.filesDir, jobId), { recursive: true, force: true });
    }
}
export function queueFor(state, serial) {
    var _a;
    return ((_a = state.printers)[serial] ?? (_a[serial] = { paused: false, jobs: [] }));
}
export function findJob(state, jobId) {
    for (const [serial, queue] of Object.entries(state.printers)) {
        const index = queue.jobs.findIndex(job => job.id === jobId);
        if (index >= 0)
            return { serial, queue, job: queue.jobs[index], index };
    }
    return undefined;
}
export function finishJob(state, serial, job, outcome) {
    const queue = queueFor(state, serial);
    queue.jobs = queue.jobs.filter(entry => entry.id !== job.id);
    state.history.unshift({
        id: job.id, name: job.name, project: job.project, printer_serial: serial, plate_index: job.plate_index,
        quantity: job.quantity, completed: job.completed, outcome, finished_at: new Date().toISOString(),
    });
    state.history.length = Math.min(state.history.length, HISTORY_LIMIT);
}
/** Puts a job back to waiting its turn, forgetting the request the person was shown. */
export function resetJob(job, detail = null) {
    job.state = "queued";
    job.detail = detail;
    job.steps = [];
    job.setup_token = null;
    job.saw_running = false;
    job.notified_at = null;
    job.started_at = null;
}

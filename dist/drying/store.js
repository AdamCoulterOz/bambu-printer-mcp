import fs from "node:fs";
import path from "node:path";
export const DEFAULT_CONFIG = { mode: "off", setpoint_gm3: 5, hysteresis_gm3: 0.5, keep_dry_temp_c: 45, keep_dry_max_hours: 2 };
export const CONFIG_LIMITS = {
    setpoint_gm3: [1, 15],
    hysteresis_gm3: [0.1, 3],
    keep_dry_temp_c: [45, 85],
    keep_dry_max_hours: [1, 12],
};
export const CYCLE_HISTORY = 12;
export function newRuntime() {
    return { phase: "idle", reason: "Waiting for the first reading.", run: null, ended_at: null, humid_since: null, last_full_end: null, cycles: [],
        desiccant: { state: "ok", note: null, since: null, verify_started_at: null, verify_peak: null } };
}
export const unitKey = (serial, amsId) => `${serial}/${amsId}`;
export class DryingError extends Error {
}
export class DryingStore {
    constructor(dir) {
        this.dir = dir;
        this.chain = Promise.resolve();
    }
    get file() { return path.join(this.dir, "drying.json"); }
    load() {
        if (this.state)
            return this.state;
        fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 });
        let state = { version: 1, units: {} };
        if (fs.existsSync(this.file)) {
            const parsed = JSON.parse(fs.readFileSync(this.file, "utf8"));
            if (parsed?.version !== 1 || typeof parsed.units !== "object")
                throw new DryingError("The drying state file is not one this server wrote. Move it aside to start again.");
            state = parsed;
        }
        return (this.state = state);
    }
    read() { return structuredClone(this.load()); }
    unit(state, serial, amsId) {
        var _a, _b;
        return ((_a = state.units)[_b = unitKey(serial, amsId)] ?? (_a[_b] = { config: { ...DEFAULT_CONFIG }, runtime: newRuntime() }));
    }
    update(change) {
        const run = this.chain.then(async () => {
            const draft = structuredClone(this.load());
            const result = await change(draft);
            const temporary = `${this.file}.${process.pid}.tmp`;
            fs.writeFileSync(temporary, JSON.stringify(draft, null, 2), { mode: 0o600 });
            fs.renameSync(temporary, this.file);
            this.state = draft;
            return result;
        });
        this.chain = run.catch(() => { });
        return run;
    }
}

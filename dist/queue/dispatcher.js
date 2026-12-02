import { createHash } from "node:crypto";
import { hardwareSteps, maintenanceFor, maintenanceSteps, markMaintenanceDone, recordPrint, setupSteps, isDue } from "./equipment.js";
import { planSetup, stepsText } from "./setup.js";
import { QueueError, finishJob, newId, queueFor, resetJob } from "./store.js";
const FREE_STATES = new Set(["IDLE", "FINISH", "FAILED"]);
/** How long after a start the printer may still show its old state before the start is doubted. */
const START_GRACE_MS = 10 * 60000;
const REPUBLISH_MS = 5 * 60000;
/** How many earlier views and requests are remembered, to tell an old one from one this service never issued. */
const REMEMBERED = 64;
const short = (text, max = 400) => text.length > max ? `${text.slice(0, max - 1)}…` : text;
/**
 * Identifies one view of a printer's queue: which jobs are queued, how many copies are left, whether it
 * is paused, what the job at the front is waiting for and, when it is waiting for the person, the exact
 * setup request they were shown. Any change a command could act on gives a new revision. The printer's
 * own reported state is left out, so a status poll does not make a view stale.
 */
export function queueRevision(serial, queue, maintenanceDue) {
    const head = queue.jobs[0];
    return createHash("sha256").update(JSON.stringify([
        serial, queue.paused, queue.jobs.map(job => [job.id, job.quantity, job.completed]),
        head ? [head.state, head.setup_token] : null, maintenanceDue,
    ])).digest("hex").slice(0, 32);
}
/**
 * A command that named no view of the queue, or one that is no longer the current view. Nothing was done.
 * - missing: the command carried no usable identity.
 * - backend_snapshot_stale: it named the view this service last delivered, but the queue has changed
 *   since and that change had not been delivered yet. The person saw what they were given.
 * - dashboard_stale: it named an earlier view; this service has already delivered a newer one.
 * - unknown: it named nothing this service remembers issuing (for example from before a restart).
 */
export class StaleCommandError extends QueueError {
    constructor(kind, message) {
        super(message);
        this.kind = kind;
    }
}
const PERSON_ONLY = new Set(["clear_bed", "fit_hotend", "fit_plate", "apply_glue", "maintenance"]);
export class QueueDispatcher {
    constructor(store, ports, log = message => console.error(message)) {
        this.store = store;
        this.ports = ports;
        this.log = log;
        this.locks = new Map();
        this.starting = new Set();
        /** Each printer's state as last read, for display: it also shows a print the queue did not start. */
        this.seen = new Map();
        this.published = new Map();
        /** Per printer: revisions this service has sent, oldest first, and the last one known to have been delivered. */
        this.issued = new Map();
        /** Setup requests recently shown on phones, with the printer each was for, so a replaced one can be answered. */
        this.shown = new Map();
    }
    now() { return this.ports.now?.() ?? Date.now(); }
    locked(serial, run) {
        const next = (this.locks.get(serial) ?? Promise.resolve()).then(run, run);
        this.locks.set(serial, next.catch(() => { }));
        return next;
    }
    printer(wanted) {
        const printers = this.ports.printers();
        if (wanted === undefined) {
            if (printers.length === 1)
                return printers[0];
            throw new QueueError(`Say which printer: ${printers.map(p => p.name).join(", ") || "none are configured"}.`);
        }
        const key = wanted.trim().toLowerCase();
        const found = printers.find(p => p.name.toLowerCase() === key) ?? printers.find(p => p.serial.toLowerCase() === key);
        if (!found)
            throw new QueueError(`Unknown printer "${wanted}". Configured printers: ${printers.map(p => p.name).join(", ") || "none"}.`);
        return found;
    }
    start(pollSeconds) {
        if (this.timer)
            return;
        this.timer = setInterval(() => { void this.tick(); }, Math.max(10, pollSeconds) * 1000);
        this.timer.unref?.();
        void this.tick();
    }
    stop() { if (this.timer)
        clearInterval(this.timer); this.timer = undefined; }
    /** One pass over every printer. Printers are independent: one that cannot be reached does not hold up another. */
    tick() {
        return (this.ticking ?? (this.ticking = Promise.all(this.ports.printers().map(printer => this.locked(printer.serial, () => this.tickPrinter(printer))
            .catch(error => this.log(`[Print queue] ${printer.name}: ${error instanceof Error ? error.message : "tick failed"}`))))
            .then(() => { }).finally(() => { this.ticking = undefined; })));
    }
    async tickPrinter(printer) {
        const queue = this.store.read().printers[printer.serial];
        const head = queue?.jobs[0];
        // Read on every pass, also with nothing queued, so the queue can say the printer is busy with a print of its own.
        let status;
        try {
            status = await this.ports.status(printer);
        }
        catch {
            status = undefined;
        }
        this.seen.set(printer.serial, status?.state ?? null);
        if (!head)
            return this.publish(printer);
        if (head.state === "starting" && !this.starting.has(head.id)) {
            // A start was under way when this server last stopped; whether the printer got it is unknown.
            await this.attention(printer, head.id, "The server restarted while this print was starting, so it may or may not have begun. Check the printer.");
            return this.publish(printer);
        }
        // A paused queue asks for and starts nothing more, but a copy already sent is still watched to its end.
        if (head.state !== "printing" && (queue.paused || head.state !== "queued"))
            return this.publish(printer);
        if (!status)
            return this.publish(printer);
        const free = status.state !== null && FREE_STATES.has(status.state);
        if (head.state === "queued") {
            if (free)
                await this.requestSetup(printer, head.id, status.nozzles, null);
        }
        else if (!free) {
            if (status.state !== null && !head.saw_running)
                await this.store.update(state => { const job = queueFor(state, printer.serial).jobs[0]; if (job?.id === head.id)
                    job.saw_running = true; });
        }
        else if (head.saw_running) {
            if (status.state === "FINISH")
                await this.copyFinished(printer, head.id, status.nozzles);
            else
                await this.attention(printer, head.id, `The printer stopped this print before it finished (it reports ${status.state}). Check the printer and the part.`);
        }
        else if (head.started_at && this.now() - Date.parse(head.started_at) > START_GRACE_MS) {
            await this.attention(printer, head.id, "The print was sent but the printer never showed it running. Check the printer.");
        }
        return this.publish(printer);
    }
    async attention(printer, jobId, detail) {
        const name = await this.store.update(state => {
            const job = queueFor(state, printer.serial).jobs.find(entry => entry.id === jobId);
            if (!job)
                return null;
            job.state = "needs_attention";
            job.detail = detail;
            job.steps = [];
            job.setup_token = null;
            return job.name;
        });
        if (name === null)
            return;
        await this.ports.notify?.({
            title: `${printer.name}: print queue needs you`, tag: `bambu-queue-${printer.serial}`,
            message: `${name}: ${short(detail)}\nThe queue is waiting. Tell it to retry, mark the print as started or printed, or skip the job.`,
        });
    }
    async copyFinished(printer, jobId, nozzles) {
        const outcome = await this.store.update(state => {
            const queue = queueFor(state, printer.serial);
            const job = queue.jobs.find(entry => entry.id === jobId);
            if (!job)
                return null;
            job.completed += 1;
            recordPrint(state, printer.serial, job.started_at ? (this.now() - Date.parse(job.started_at)) / 3600000 : 0);
            const finished = `${job.name}${job.quantity > 1 ? ` (copy ${job.completed} of ${job.quantity})` : ""}`;
            if (job.completed >= job.quantity)
                finishJob(state, printer.serial, job, "printed");
            else
                resetJob(job);
            return { finished, next: queue.jobs[0]?.id ?? null, paused: queue.paused, drop: job.completed >= job.quantity ? job.id : null };
        });
        if (!outcome)
            return;
        if (outcome.drop)
            this.store.dropFiles(outcome.drop);
        if (outcome.next && !outcome.paused)
            return this.requestSetup(printer, outcome.next, nozzles, outcome.finished);
        await this.ports.notify?.({
            title: `${printer.name}: print finished`, tag: `bambu-queue-${printer.serial}`,
            message: `Finished: ${outcome.finished}.\n${outcome.next ? `The queue for ${printer.name} is paused; resume it for the next print.` : `The queue for ${printer.name} is now empty.`} Clear the bed when you can.`,
        });
    }
    async plan(printer, job, nozzles, useLoaded) {
        let trays = [];
        let traysKnown = true;
        try {
            trays = await this.ports.trays(printer);
        }
        catch {
            traysKnown = false;
        }
        let library = null;
        try {
            library = await this.ports.library();
        }
        catch {
            library = null;
        }
        const state = this.store.read();
        const plan = planSetup(job.setup.filaments, trays, { useLoaded, library });
        const steps = setupSteps({
            maintenance: maintenanceSteps(maintenanceFor(state, printer.serial)),
            hardware: hardwareSteps(state.equipment[printer.serial], job, nozzles),
            filaments: plan.steps,
        });
        return { plan, steps, traysKnown };
    }
    remember(token, serial) {
        this.shown.set(token, serial);
        while (this.shown.size > REMEMBERED)
            this.shown.delete(this.shown.keys().next().value);
    }
    revision(printer, state = this.store.read()) {
        return queueRevision(printer.serial, state.printers[printer.serial] ?? { paused: false, jobs: [] }, (state.maintenance[printer.serial] ?? []).filter(isDue).map(task => task.title));
    }
    /**
     * Refuses a command unless it names the current view of the printer's queue. Called with the printer's
     * lock held, so the view cannot change between this check and the action. On a refusal the current view
     * is sent again, so the next press is made against what is true now. Returns the accepted revision:
     * queue tools change the store without this lock, so the caller checks it once more inside the store
     * change that carries out the command (see movedOn).
     */
    async assertCurrentView(printer, given) {
        const state = this.store.read();
        const current = this.revision(printer, state);
        const named = typeof given === "string" && /^[0-9a-f]{16,64}$/.test(given) ? given : null;
        if (named === current)
            return current;
        const known = this.issued.get(printer.serial);
        const head = state.printers[printer.serial]?.jobs[0];
        const now = `${printer.name}'s queue is now ${String(this.snapshot(printer, state).status).replace(/_/g, " ")}${head ? ` with ${head.name} at the front` : ""}`;
        const kind = named === null ? "missing"
            : known?.delivered === named ? "backend_snapshot_stale"
                : known?.revisions.includes(named) ? "dashboard_stale" : "unknown";
        await this.publish(printer, true);
        throw new StaleCommandError(kind, kind === "missing"
            ? `That command did not say which view of ${printer.name}'s queue it was answering, so nothing was done. Update the Bambu Lab integration in Home Assistant, or answer from the latest notification.`
            : kind === "backend_snapshot_stale"
                ? `The queue changed after Home Assistant was last updated, so nothing was done. ${now}. The current queue has been sent again; check it and press again.`
                : kind === "dashboard_stale"
                    ? `That was for an earlier view of the queue, which has since moved on, so nothing was done. ${now}. Refresh and check it before pressing again.`
                    : `That command does not match any view of the queue this service remembers sending, so nothing was done. ${now}. The current queue has been sent again; check it and press again.`);
    }
    /** For use inside a store change: the queue is no longer the view a command was accepted for. */
    movedOn(printer, state, accepted) {
        return accepted !== undefined && this.revision(printer, state) !== accepted;
    }
    /** Tells the person what to prepare for the job at the front, and waits for their confirmation. */
    async requestSetup(printer, jobId, nozzles, finished, note = null) {
        const current = this.store.read().printers[printer.serial]?.jobs.find(entry => entry.id === jobId);
        if (!current)
            return;
        const { plan, steps } = await this.plan(printer, current, nozzles, false);
        const all = note ? [...steps, note] : steps;
        const job = await this.store.update(state => {
            const entry = queueFor(state, printer.serial).jobs.find(candidate => candidate.id === jobId);
            if (!entry)
                return null;
            entry.state = "awaiting_setup";
            entry.steps = all;
            entry.detail = note?.text ?? null;
            entry.setup_token = newId(8);
            this.remember(entry.setup_token, printer.serial);
            entry.notified_at = new Date(this.now()).toISOString();
            entry.saw_running = false;
            entry.started_at = null;
            return structuredClone(entry);
        });
        if (!job)
            return;
        const copy = job.quantity > 1 ? ` (copy ${job.completed + 1} of ${job.quantity})` : "";
        await this.ports.notify?.({
            title: finished ? `${printer.name}: print finished` : `${printer.name}: ready for the next print`,
            tag: `bambu-queue-${printer.serial}`, token: job.setup_token ?? undefined,
            message: `${finished ? `Finished: ${finished}.\n` : ""}Next: ${job.name}${copy}.\n${stepsText(all)}\nTap Ready when this is done.`,
            actions: [{ action: "ready", title: "Ready" }, ...(plan.missing.length ? [{ action: "use_loaded", title: "Use what is loaded" }] : []), { action: "pause", title: "Pause queue" }],
        });
    }
    /**
     * The person says the printer is prepared. Reads the printer again, and
     * starts the print only when every filament the job needs is loaded.
     */
    confirm(serialOrName, options = {}) {
        const printer = this.printer(serialOrName);
        return this.locked(printer.serial, async () => {
            const accepted = options.view ? await this.assertCurrentView(printer, options.view.revision) : undefined;
            const queue = this.store.read().printers[printer.serial];
            const head = queue?.jobs[0];
            if (!head)
                throw new QueueError(`${printer.name} has nothing queued.`);
            if (queue.paused)
                throw new QueueError(`${printer.name}'s queue is paused. Resume it first.`);
            if (options.token && options.token !== head.setup_token)
                throw new QueueError("That request is no longer the current one. Look at the latest notification or queue_list.");
            if (head.state !== "awaiting_setup") {
                throw new QueueError(head.state === "queued" ? `${printer.name} is not ready for ${head.name} yet; the queue asks when it is.`
                    : head.state === "needs_attention" ? `${head.name} needs a decision first (retry, mark_started, mark_printed or skip): ${head.detail ?? ""}`
                        : `${head.name} is already ${head.state}.`);
            }
            const shown = head.setup_token;
            const cancelled = () => new QueueError("The request was cancelled before anything was sent to the printer. Nothing was started.");
            const refuse = async (reason, note, nozzles) => {
                if (options.signal?.aborted)
                    throw cancelled();
                await this.requestSetup(printer, head.id, nozzles, null, note);
                await this.publish(printer);
                const steps = this.store.read().printers[printer.serial]?.jobs[0]?.steps ?? [];
                return { started: false, job_id: head.id, reason, steps: steps.map(step => step.text) };
            };
            let status;
            try {
                status = await this.ports.status(printer);
                this.seen.set(printer.serial, status.state);
            }
            catch (error) {
                return refuse(`${printer.name} could not be reached.`, { kind: "printer_check", text: `The printer could not be reached: ${short(error instanceof Error ? error.message : "no answer", 200)}` }, null);
            }
            if (status.state === null || !FREE_STATES.has(status.state)) {
                return refuse(`${printer.name} is busy (${status.state ?? "state unknown"}).`, { kind: "printer_check", text: `The printer reports ${status.state ?? "an unknown state"}; it has to be idle or finished.` }, status.nozzles);
            }
            const { plan, traysKnown } = await this.plan(printer, head, status.nozzles, options.useLoaded === true);
            if (!traysKnown)
                return refuse("The loaded filaments could not be read.", { kind: "printer_check", text: "The printer's loaded filaments could not be read. Try again in a moment." }, status.nozzles);
            if (!plan.ams_slots) {
                return refuse(plan.needs_reslice ? "A filament this job needs has no stand-in loaded." : "Not every filament this job needs is loaded yet.", plan.needs_reslice ? plan.steps[0] : null, status.nozzles);
            }
            const slots = plan.ams_slots;
            if (options.signal?.aborted)
                throw cancelled();
            this.starting.add(head.id);
            try {
                // The queue may have been edited while the printer was being read. Only the job the person was
                // asked about, still at the front and still unchanged, may start.
                const entered = await this.store.update(state => {
                    const queue = queueFor(state, printer.serial);
                    const job = queue.jobs[0];
                    if (queue.paused || job?.id !== head.id || job.state !== "awaiting_setup" || job.setup_token !== shown || this.movedOn(printer, state, accepted))
                        return false;
                    job.state = "starting";
                    job.detail = null;
                    return true;
                });
                if (!entered)
                    throw new QueueError(`The queue for ${printer.name} changed while the printer was being checked, so nothing was started. Look at queue_list and confirm again.`);
                await this.publish(printer);
                if (options.signal?.aborted) {
                    await this.store.update(state => { const job = queueFor(state, printer.serial).jobs[0]; if (job?.id === head.id && job.state === "starting")
                        job.state = "awaiting_setup"; });
                    await this.publish(printer);
                    throw cancelled();
                }
                let result;
                try {
                    result = await this.ports.print(printer, head, slots, options.signal);
                }
                catch (error) {
                    result = { ok: false, outcome: "unknown", message: error instanceof Error ? error.message : "The print call failed." };
                }
                if (result.ok) {
                    await this.store.update(state => {
                        const job = queueFor(state, printer.serial).jobs[0];
                        if (job?.id !== head.id)
                            return;
                        job.state = "printing";
                        job.steps = [];
                        job.detail = null;
                        job.setup_token = null;
                        job.saw_running = false;
                        job.started_at = new Date(this.now()).toISOString();
                        const equipment = state.equipment[printer.serial];
                        if (equipment) {
                            equipment.installed_hotends_mm = [...job.setup.nozzle_diameters];
                            if (job.setup.bed_type)
                                equipment.installed_plate = job.setup.bed_type;
                        }
                    });
                    await this.publish(printer);
                    return { started: true, job_id: head.id, name: head.name, copy: head.completed + 1, quantity: head.quantity, ams_slots: slots, matches: plan.matches };
                }
                if (result.outcome === "unknown") {
                    await this.attention(printer, head.id, `The print may or may not have started: ${short(result.message)}`);
                    await this.publish(printer);
                    return { started: false, job_id: head.id, reason: "The start is uncertain. Check the printer before anything else is sent.", steps: [] };
                }
                return await refuse("The printer check refused the print.", { kind: "printer_check", text: `The printer check refused the print: ${short(result.message)}` }, status.nozzles);
            }
            finally {
                this.starting.delete(head.id);
            }
        });
    }
    /** Queue controls that never send anything to a printer. */
    control(serialOrName, action, view) {
        const printer = this.printer(serialOrName);
        return this.locked(printer.serial, async () => {
            const accepted = view ? await this.assertCurrentView(printer, view.revision) : undefined;
            const dropped = [];
            const done = await this.store.update(state => {
                // Nothing is saved when this throws, so a command accepted for one view never acts on another.
                if (this.movedOn(printer, state, accepted))
                    throw new StaleCommandError("backend_snapshot_stale", `The queue for ${printer.name} changed while that command was being carried out, so nothing was done. Look at the queue again before pressing.`);
                const queue = queueFor(state, printer.serial);
                const head = queue.jobs[0];
                const need = (...states) => {
                    if (!head)
                        throw new QueueError(`${printer.name} has nothing queued.`);
                    if (!states.includes(head.state))
                        throw new QueueError(`${action} does not apply while ${head.name} is ${head.state}.`);
                    return head;
                };
                switch (action) {
                    case "pause":
                        queue.paused = true;
                        return "paused";
                    case "resume":
                        queue.paused = false;
                        return "resumed";
                    case "skip": {
                        const job = need("queued", "awaiting_setup", "needs_attention");
                        resetJob(job);
                        queue.jobs.push(queue.jobs.shift());
                        return `moved ${job.name} to the back`;
                    }
                    case "retry": {
                        const job = need("needs_attention");
                        resetJob(job);
                        return `will ask again for ${job.name}`;
                    }
                    case "mark_started": {
                        const job = need("needs_attention");
                        job.state = "printing";
                        job.detail = null;
                        job.saw_running = true;
                        job.started_at ?? (job.started_at = new Date(this.now()).toISOString());
                        return `${job.name} is treated as printing`;
                    }
                    case "mark_printed": {
                        const job = need("needs_attention", "printing");
                        job.completed += 1;
                        recordPrint(state, printer.serial, job.started_at ? (this.now() - Date.parse(job.started_at)) / 3600000 : 0);
                        if (job.completed >= job.quantity) {
                            finishJob(state, printer.serial, job, "printed");
                            dropped.push(job.id);
                        }
                        else
                            resetJob(job);
                        return `counted one copy of ${job.name} as printed`;
                    }
                    case "maintenance_done": return `marked done: ${markMaintenanceDone(state, printer.serial, "due").join(", ") || "nothing was due"}`;
                    default: throw new QueueError(`Unknown queue action "${action}".`);
                }
            });
            for (const id of dropped)
                this.store.dropFiles(id);
            await this.publish(printer);
            return { printer: printer.name, result: done };
        }).then(async (result) => { void this.tick(); return result; });
    }
    /**
     * The person ticked a task in Home Assistant. Checks it against the printer where the printer can tell:
     * a filament step is checked against what is loaded now. A step only the person can know is taken as
     * done on their word, and a ticked maintenance task is marked done. When every setup step is ticked
     * (`allTicked`), this is the person saying the printer is ready: it confirms exactly as the Ready button
     * does, with all of its checks, bound to the queue view the ticks were made on.
     */
    verifyTask(serialOrName, task) {
        const printer = this.printer(serialOrName);
        const check = (outcome, detail = null) => ({ serial: printer.serial, uid: task.uid ?? null, kind: task.kind, text: task.text, outcome, detail });
        return this.locked(printer.serial, async () => {
            const state = this.store.read();
            const head = state.printers[printer.serial]?.jobs[0];
            if (task.kind === "maintenance") {
                const due = (state.maintenance[printer.serial] ?? []).filter(isDue).find(entry => entry.title === task.text);
                if (!due)
                    return check("gone");
                await this.store.update(draft => { markMaintenanceDone(draft, printer.serial, [due.id]); });
                await this.publish(printer);
                return check("done", `Marked done: ${due.title}.`);
            }
            if (task.kind !== "setup")
                return check("person");
            const step = head?.state === "awaiting_setup" ? head.steps.find(entry => entry.text === task.text) : undefined;
            if (!head || !step)
                return check("gone");
            if (step.kind === "load_filament" && step.position !== undefined) {
                let trays;
                try {
                    trays = await this.ports.trays(printer);
                }
                catch {
                    return check("not_done", "The printer's loaded filaments could not be read, so this could not be checked. Untick and tick it again in a moment.");
                }
                const plan = planSetup(head.setup.filaments, trays);
                if (plan.missing.includes(step.position)) {
                    const filament = head.setup.filaments.find(entry => entry.position === step.position);
                    return check("not_done", `The AMS does not show ${filament?.label ?? "this filament"} loaded yet. Loaded now: ${trays.filter(tray => tray.loaded).map(tray => `${tray.label ?? `tray ${tray.slot}`}${tray.tray_type ? ` ${tray.tray_type}` : ""}`).join(", ") || "nothing"}.`);
                }
                return check("done");
            }
            // A step the printer can only answer by trying (a printer check) is left ticked: once every step is ticked,
            // the confirmation below runs all of the Ready button's checks again and says what still stands in the way.
            return check("person", PERSON_ONLY.has(step.kind) ? null : "Checked again when every step is ticked.");
        }).then(async (result) => {
            if (task.allTicked && task.kind === "setup" && (result.outcome === "done" || result.outcome === "person")) {
                try {
                    const confirmed = await this.confirm(printer.serial, { view: { revision: task.revision } });
                    if (!confirmed.started)
                        return { ...result, outcome: "not_done", detail: `Every step is ticked, but the print did not start: ${confirmed.reason}` };
                }
                catch (error) {
                    return { ...result, outcome: "not_done", detail: `Every step is ticked, but the print did not start: ${error instanceof Error ? error.message : "it could not be confirmed"}` };
                }
            }
            return result;
        });
    }
    /** A phone button or Home Assistant command; failures go back to the phone, since nobody else is watching. */
    async command(command) {
        let printer;
        try {
            if (command.source === "notification") {
                const state = this.store.read();
                const serial = Object.keys(state.printers).find(key => state.printers[key].jobs[0]?.setup_token === command.token);
                if (!serial) {
                    // A button on a notification that has been replaced. It starts nothing; say so when the printer is known.
                    const was = this.shown.get(command.token);
                    if (was) {
                        printer = this.printer(was);
                        throw new QueueError("That notification is no longer the current request, so nothing was done. Look at the latest notification.");
                    }
                    this.log("[Print queue] A notification button named a request this service does not know; nothing was done.");
                    return;
                }
                printer = this.printer(serial);
                if (command.action === "pause")
                    await this.control(serial, "pause");
                else
                    await this.confirm(serial, { token: command.token, useLoaded: command.action === "use_loaded" });
            }
            else {
                printer = this.printer(command.serial);
                // Home Assistant shows a copy of the queue. Every command from it must name the view it answers.
                const view = { revision: command.data.revision };
                if (command.action === "verify_task") {
                    const data = command.data;
                    const result = await this.verifyTask(command.serial, { kind: String(data.kind ?? ""), text: String(data.text ?? ""),
                        uid: typeof data.uid === "string" ? data.uid : null, revision: data.revision, allTicked: data.all_ticked === true });
                    await this.ports.report?.(result);
                    return;
                }
                if (command.action === "confirm_ready" || command.action === "use_loaded")
                    await this.confirm(command.serial, { view, useLoaded: command.action === "use_loaded" || command.data.use_loaded === true });
                else
                    await this.control(command.serial, command.action, view);
            }
        }
        catch (error) {
            const message = error instanceof Error ? error.message : "The queue could not do that.";
            this.log(`[Print queue] ${message}`);
            if (printer)
                await this.ports.notify?.({ title: `${printer.name}: print queue`, tag: `bambu-queue-${printer.serial}-reply`, message: short(message) });
        }
    }
    /** What tools and Home Assistant show for one printer. */
    snapshot(printer, state = this.store.read()) {
        const queue = state.printers[printer.serial] ?? { paused: false, jobs: [] };
        const head = queue.jobs[0];
        const printerState = this.seen.get(printer.serial) ?? null;
        // With nothing queued, a printer that is not idle is printing something the queue did not start.
        const status = !head ? (printerState !== null && !FREE_STATES.has(printerState) ? "printer_busy" : "empty") : queue.paused ? "paused"
            : head.state === "queued" ? "waiting_for_printer" : head.state === "awaiting_setup" ? "waiting_for_you" : head.state;
        return {
            printer: printer.name, serial: printer.serial, model: printer.model, status, paused: queue.paused,
            // Names this view; a Home Assistant command must send it back (see queueRevision).
            revision: queueRevision(printer.serial, queue, (state.maintenance[printer.serial] ?? []).filter(isDue).map(task => task.title)),
            // The printer's own reported state when last read (RUNNING, IDLE, FINISH, ...); null when it could not be read.
            printer_state: printerState,
            jobs: queue.jobs.length,
            copies_remaining: queue.jobs.reduce((sum, job) => sum + job.quantity - job.completed, 0),
            current: head ? { id: head.id, name: head.name, project: head.project, plate_index: head.plate_index, copy: Math.min(head.completed + 1, head.quantity), quantity: head.quantity, state: head.state, detail: head.detail } : null,
            steps: head?.steps.map(step => step.text) ?? [],
            // Every queued job in order, for a view of all printers' queues together.
            job_list: queue.jobs.slice(0, 50).map(job => ({ id: job.id, name: job.name, project: job.project, quantity: job.quantity, completed: job.completed, state: job.state })),
            next: queue.jobs.slice(1, 6).map(job => `${job.name}${job.quantity > 1 ? ` x${job.quantity - job.completed}` : ""}`),
            maintenance_due: (state.maintenance[printer.serial] ?? []).filter(isDue).map(task => task.title),
        };
    }
    async publish(printer, force = false) {
        if (!this.ports.publish)
            return;
        const snapshot = this.snapshot(printer);
        const body = JSON.stringify(snapshot);
        const last = this.published.get(printer.serial);
        if (!force && last && last.body === body && this.now() - last.at < REPUBLISH_MS)
            return;
        this.published.set(printer.serial, { body, at: this.now() });
        const revision = String(snapshot.revision);
        const known = this.issued.get(printer.serial) ?? { revisions: [], delivered: null };
        this.issued.set(printer.serial, known);
        if (known.revisions[known.revisions.length - 1] !== revision)
            known.revisions.push(revision);
        if (known.revisions.length > REMEMBERED)
            known.revisions.splice(0, known.revisions.length - REMEMBERED);
        // A publish that reports false did not reach Home Assistant, which is therefore still showing an earlier view.
        let delivered;
        try {
            delivered = await this.ports.publish(snapshot);
        }
        catch {
            delivered = false;
        }
        if (delivered !== false)
            known.delivered = revision;
    }
    /** Publishes every printer again, for a Home Assistant that has just (re)connected. */
    async publishAll() {
        for (const printer of this.ports.printers())
            await this.publish(printer, true);
    }
}

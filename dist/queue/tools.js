import fs from "node:fs";
import { CAPABILITIES_GUIDANCE, NOZZLE_DIAMETERS, librarySummary, modelCapabilities } from "./capabilities.js";
import { assertOwned, isDue, maintenanceFor, markMaintenanceDone } from "./equipment.js";
import { rgb } from "./setup.js";
import { MAX_JOBS_PER_PRINTER, MAX_QUANTITY, QueueError, findJob, finishJob, newId, queueFor, resetJob } from "./store.js";
const NOZZLE_WORDS = { stainlesssteel: "stainless steel", hardenedsteel: "hardened steel", tungstencarbide: "tungsten carbide", brass: "brass",
    standard: "standard flow", highflow: "high flow", tpuhighflow: "TPU high flow", e3dhighflow: "E3D high flow" };
const nozzleWord = (value) => value ? NOZZLE_WORDS[value] ?? value : "unknown";
const nozzleKey = (value) => typeof value === "string" ? value.trim().toLowerCase().replace(/[\s_-]/g, "") : "";
/**
 * Refuses a job sliced for a nozzle material or flow variant the printer does not have fitted, the same
 * comparison print_3mf makes before a print, so the job is turned away when it is added and not after the
 * person has prepared the printer. A nozzle of another size is left to the hotend swap step: what the
 * swapped-in hotend is made of is only known once it is fitted, and print_3mf checks it then.
 */
export function assertNozzlesFit(printerName, job, fitted) {
    const broadcast = !job.used_nozzles && job.nozzle_diameters.length === 1 && fitted.length > 1;
    const indices = job.used_nozzles ?? (broadcast ? fitted.map(nozzle => nozzle.index) : job.nozzle_diameters.map((_, index) => index));
    indices.forEach((index, position) => {
        const at = broadcast ? 0 : position;
        const nozzle = fitted.find(entry => entry.index === index);
        const diameter = job.nozzle_diameters[at];
        if (!nozzle || diameter === undefined || Math.abs(nozzle.diameter - diameter) > 0.0001)
            return;
        const side = fitted.length < 2 ? "nozzle" : index === 0 ? "right nozzle" : index === 1 ? "left nozzle" : `nozzle ${index}`;
        for (const [wanted, has, what] of [[job.nozzle_types?.[at], nozzle.type, "nozzle"], [job.nozzle_flows?.[at], nozzle.flow, "flow"]]) {
            if (wanted === undefined || wanted === null)
                continue;
            if (nozzleKey(wanted) === has)
                continue;
            throw new QueueError(what === "nozzle"
                ? `It was sliced for a ${nozzleWord(nozzleKey(wanted))} ${diameter} mm nozzle, but ${printerName}'s ${side} reports ${nozzleWord(has)}. Slice it for the nozzle that is fitted, or fit and refresh the right one first.`
                : `It was sliced for a ${nozzleWord(nozzleKey(wanted))} nozzle, but ${printerName}'s ${side} reports ${nozzleWord(has)}. Slice it for the nozzle that is fitted, or fit and refresh the right one first.`);
        }
    });
}
const BED_TYPES = ["textured_plate", "cool_plate", "engineering_plate", "hot_plate", "supertack_plate"];
const printerArg = { type: "string", description: "The configured printer, by name or serial (see list_configured_printers). May be left out when only one printer is configured." };
export const queueTools = [
    {
        name: "get_print_capabilities",
        description: "What each configured printer can print and what the person owns to print with: build volume, nozzle count and sizes, temperature limits, the hotends, build plates and accessories recorded for it, what is loaded now, due maintenance, and every reel in the Bambu account filament library whether loaded or not. Use it to choose a printer, nozzle, plate and filaments for a slice without needing the printer set up that way yet. Reads the printers and the account; changes nothing.",
        inputSchema: { type: "object", additionalProperties: false, properties: {
                printer: { type: "string", description: "Only this printer, by name or serial. Leave out for every configured printer." },
                include_library: { type: "boolean", description: "Read the account filament library (default true)." },
                include_live: { type: "boolean", description: "Read each printer's current state and loaded filaments (default true)." },
            } },
    },
    {
        name: "printer_equipment",
        description: "Read or record the hardware the person owns for a printer: every hotend by nozzle size (fitted and spare), build plates, and accessories such as plate glue or a TPU feed module. A printer cannot report spares in a drawer, so this is the person's own list. The queue refuses jobs sliced for a nozzle or plate that is not owned and asks for a swap when a job needs a different one fitted. Record only what the person has told you.",
        inputSchema: { type: "object", additionalProperties: false, required: ["action"], properties: {
                printer: printerArg,
                action: { type: "string", enum: ["get", "set"], description: "get reads the record; set replaces the fields given and keeps the rest." },
                hotends_mm: { type: "array", maxItems: 16, items: { type: "number", enum: [...NOZZLE_DIAMETERS] }, description: "Every hotend owned for this printer, one entry each, such as [0.4, 0.4, 0.4, 0.2, 0.6]." },
                installed_hotends_mm: { type: "array", minItems: 1, maxItems: 2, items: { type: "number", enum: [...NOZZLE_DIAMETERS] }, description: "The size fitted on each nozzle now, main (right) nozzle first." },
                plates: { type: "array", maxItems: 8, items: { type: "string", enum: BED_TYPES }, description: "Build plates owned." },
                installed_plate: { type: "string", enum: BED_TYPES, description: "The plate on the printer now." },
                accessories: { type: "array", maxItems: 32, description: "Other owned items the printer does not report.", items: { type: "object", additionalProperties: false, required: ["name"], properties: {
                            name: { type: "string", maxLength: 80, description: "What it is, such as Bambu glue stick." },
                            installed: { type: "boolean", description: "Whether it is fitted or in use (default false)." },
                            note: { type: "string", maxLength: 200, description: "Anything worth knowing about it." },
                        } } },
            } },
    },
    {
        name: "printer_maintenance",
        description: "A printer's maintenance schedule. Each task comes due after a number of hours of queue printing or a number of queue prints; due tasks are added to the setup steps the queue sends before the next print until they are marked done. list shows the tasks and how close each is; done resets the named tasks (or every due task); set adds or changes one task; remove deletes one. The default tasks are starting points, not the manufacturer's schedule. Prints started outside the queue are not counted.",
        inputSchema: { type: "object", additionalProperties: false, required: ["action"], properties: {
                printer: printerArg,
                action: { type: "string", enum: ["list", "done", "set", "remove"], description: "What to do." },
                tasks: { type: "array", maxItems: 32, items: { type: "string" }, description: "done: the task ids completed. Leave out to mark every due task done." },
                task: { type: "object", additionalProperties: false, required: ["id"], description: "set or remove: the task.", properties: {
                        id: { type: "string", pattern: "^[a-z0-9_]{1,40}$", description: "Short id, such as rails_and_screws." },
                        title: { type: "string", maxLength: 200, description: "What to do, as the person will read it." },
                        every_hours: { type: ["number", "null"], minimum: 1, maximum: 100000, description: "Due after this many hours of queue printing; null for no hour limit." },
                        every_prints: { type: ["integer", "null"], minimum: 1, maximum: 100000, description: "Due after this many queue prints; null for no print limit." },
                    } },
            } },
    },
    {
        name: "queue_add",
        description: "Add sliced plates to a printer's queue. Each job is one plate of one sliced 3MF, printed quantity times; pass several jobs to queue several plates, from one project or many. Slice first: every job's file is inspected here against the target printer's model and limits, against the hotends and plates recorded as owned, and against the nozzle material and flow variant the printer reports fitted right now, and a file that fails any of these is refused; so is a job whose printer cannot be read. Filaments and the bed do not have to be ready yet. When the job reaches the front, the queue tells the person what to load, fit and clear, waits for them to confirm, checks the printer fresh and starts the print. Adding a job starts nothing.",
        inputSchema: { type: "object", additionalProperties: false, required: ["jobs"], properties: {
                printer: printerArg,
                at_front: { type: "boolean", description: "Put these jobs ahead of the waiting ones (never ahead of one that is printing). Default false: add to the back." },
                jobs: { type: "array", minItems: 1, maxItems: 50, description: "The plates to queue, in the order they should print.", items: { type: "object", additionalProperties: false, properties: {
                            workspace_id: { type: "string", description: "Workspace holding the sliced artifact (with artifact_id)." },
                            artifact_id: { type: "string", description: "The sliced .gcode.3mf artifact, as adopted from the slicer." },
                            file_path: { type: "string", description: "Instead of workspace_id and artifact_id: a sliced 3MF on this server's own disk." },
                            plate_index: { type: "integer", minimum: 0, description: "Zero-based plate inside the sliced file (the export receipt's artifact_plate_index). Default 0." },
                            quantity: { type: "integer", minimum: 1, maximum: MAX_QUANTITY, description: "How many copies of this plate to print. Default 1." },
                            name: { type: "string", maxLength: 120, description: "What the person will see, such as Bracket plate 2." },
                            project: { type: "string", maxLength: 120, description: "The project this plate belongs to." },
                            project_workspace_id: { type: "string", description: "Optional: workspace of the unsliced source project, kept so the job can be sliced again for another setup." },
                            project_artifact_id: { type: "string", description: "Optional: the unsliced source project artifact." },
                        } } },
            } },
    },
    {
        name: "queue_list",
        description: "Show the print queues: for each printer its status (empty, printer_busy when nothing is queued but the printer is running a print started elsewhere, paused, waiting_for_printer, waiting_for_you, starting, printing, needs_attention), every job with its copies, filaments and state, the setup steps the person has been asked to do, and due maintenance. Reads this server's queue only.",
        inputSchema: { type: "object", additionalProperties: false, properties: {
                printer: { type: "string", description: "Only this printer, by name or serial." },
                include_history: { type: "boolean", description: "Also return recently finished and removed jobs." },
            } },
    },
    {
        name: "queue_edit",
        description: "Change one queued job: its quantity (a job whose new quantity is already printed is finished and leaves the queue), its place in the queue, or the sliced file it prints (a new slice is inspected exactly as queue_add does, for example after slicing again for different filament). remove takes the job out of the queue. A job that is starting or printing can only have its quantity changed. Sends nothing to a printer.",
        inputSchema: { type: "object", additionalProperties: false, required: ["job_id"], properties: {
                job_id: { type: "string", description: "The job, from queue_list." },
                quantity: { type: "integer", minimum: 1, maximum: MAX_QUANTITY, description: "New total number of copies; not below the copies already printed." },
                position: { type: "integer", minimum: 0, description: "New zero-based place in its printer's queue." },
                remove: { type: "boolean", description: "Take the job out of the queue." },
                workspace_id: { type: "string", description: "With artifact_id: a replacement sliced artifact." },
                artifact_id: { type: "string", description: "The replacement sliced artifact." },
                plate_index: { type: "integer", minimum: 0, description: "Plate inside the replacement file. Default 0." },
            } },
    },
    {
        name: "queue_confirm_ready",
        description: "Say the printer is prepared for the job at the front of its queue: the bed is clear and the setup steps are done. Only call this when the person has said so; never assume a bed is clear. The queue then reads the printer, matches the job's filaments to what is loaded, and starts the print through the same fresh safety checks as print_3mf. If something is still missing it starts nothing and returns what is left to do. use_loaded lets a loaded filament of the same material stand in for one of another colour or product; ask the person first.",
        inputSchema: { type: "object", additionalProperties: false, properties: {
                printer: printerArg,
                use_loaded: { type: "boolean", description: "Print with what is loaded when it is the same material, even if the colour or product differs. Default false." },
            } },
    },
    {
        name: "queue_control",
        description: "Control a printer's queue without sending anything to the printer. pause stops the queue asking for or starting more prints (a running print carries on); resume continues. skip moves the front job to the back. For a job that needs attention after a failed or uncertain print: retry asks the person to set up again, mark_started says the printer is in fact printing it, mark_printed counts the copy as printed. Check the printer before retry, since a retry prints again.",
        inputSchema: { type: "object", additionalProperties: false, required: ["action"], properties: {
                printer: printerArg,
                action: { type: "string", enum: ["pause", "resume", "skip", "retry", "mark_started", "mark_printed"], description: "What to do." },
            } },
    },
];
/** A setup request belongs to the job in front; a job moved behind another is asked about again when its turn comes. */
function settle(queue) {
    queue.jobs.forEach((job, index) => { if (index > 0 && job.state === "awaiting_setup")
        resetJob(job); });
}
const QUEUE_TOOL_NAMES = new Set(queueTools.map(tool => tool.name));
export const isQueueTool = (name) => QUEUE_TOOL_NAMES.has(name);
const text = (value) => typeof value === "string" && value.trim() ? value.trim() : undefined;
const integer = (value, fallback, min, max, label) => {
    if (value === undefined)
        return fallback;
    if (typeof value !== "number" || !Number.isSafeInteger(value) || value < min || value > max)
        throw new QueueError(`${label} must be a whole number from ${min} to ${max}.`);
    return value;
};
function jobView(job) {
    return {
        id: job.id, name: job.name, project: job.project, plate_index: job.plate_index, state: job.state, detail: job.detail,
        quantity: job.quantity, printed: job.completed,
        setup: { nozzle_diameters_mm: job.setup.nozzle_diameters, bed_type: job.setup.bed_type, materials: job.setup.materials,
            filaments: job.setup.filaments.map(({ label, tray_info_idx, color, position }) => ({ position, label, filament_id: tray_info_idx, color })),
            estimate_minutes: job.setup.estimate.minutes, estimate_grams: job.setup.estimate.grams },
        steps: job.steps.map(step => step.text),
        can_be_resliced: job.project_file !== null, sha256: job.file.sha256, added_at: job.added_at, started_at: job.started_at,
    };
}
export class QueueTools {
    constructor(dispatcher, ports, printers) {
        this.dispatcher = dispatcher;
        this.ports = ports;
        this.printers = printers;
    }
    get queue() {
        if (!this.dispatcher)
            throw new QueueError("The print queue is not set up on this server. Set BAMBU_QUEUE_DIR to a private directory it can keep its queue in.");
        return this.dispatcher;
    }
    printerFor(wanted) {
        if (wanted !== undefined && typeof wanted !== "string")
            throw new QueueError("printer must be a configured printer name or serial.");
        if (this.dispatcher)
            return this.dispatcher.printer(wanted);
        const printers = this.printers();
        const key = wanted?.trim().toLowerCase();
        const found = key === undefined ? (printers.length === 1 ? printers[0] : undefined) : printers.find(p => p.name.toLowerCase() === key || p.serial.toLowerCase() === key);
        if (!found)
            throw new QueueError(`Say which printer: ${printers.map(p => p.name).join(", ") || "none are configured"}.`);
        return found;
    }
    async handle(name, args, signal) {
        switch (name) {
            case "get_print_capabilities": return this.capabilities(args);
            case "printer_equipment": return this.equipment(args);
            case "printer_maintenance": return this.maintenance(args);
            case "queue_add": return this.add(args);
            case "queue_list": return this.list(args);
            case "queue_edit": return this.edit(args);
            case "queue_confirm_ready": return { ...(await this.queue.confirm(text(args.printer), { useLoaded: args.use_loaded === true, signal })) };
            case "queue_control": return this.queue.control(text(args.printer), String(args.action ?? ""));
            default: throw new QueueError(`Unknown queue tool ${name}.`);
        }
    }
    async capabilities(args) {
        const printers = args.printer === undefined ? this.printers() : [this.printerFor(args.printer)];
        const state = this.dispatcher?.store.read();
        const rows = await Promise.all(printers.map(async (printer) => {
            let live = { status: "not_requested" };
            if (args.include_live !== false) {
                try {
                    const read = await this.ports.live(printer);
                    live = { status: "read", state: read.state, fitted_nozzles_mm: read.nozzles,
                        loaded: read.trays.filter(tray => tray.loaded).map(tray => ({ slot: tray.slot, where: tray.label, filament_id: tray.tray_info_idx, material: tray.tray_type, color: rgb(tray.tray_color), name: tray.spool_name ?? null })),
                        note: "A display report: it can be stale or incomplete and is not a safety check." };
                }
                catch {
                    live = { status: "unavailable", reason: "The printer could not be read just now." };
                }
            }
            const tasks = state?.maintenance[printer.serial];
            return {
                name: printer.name, serial: printer.serial, model: printer.model,
                capabilities: modelCapabilities(printer.model, this.ports.presetName(printer.model)) ?? null,
                owned: state?.equipment[printer.serial] ?? null,
                maintenance_due: tasks?.filter(isDue).map(task => task.title) ?? [],
                queue: this.dispatcher ? this.dispatcher.snapshot(printer, state) : null,
                live,
            };
        }));
        let library = { status: "not_requested" };
        if (args.include_library !== false) {
            const spools = await this.ports.librarySpools().catch(() => null);
            library = spools ? { status: "available", reels: librarySummary(spools) }
                : { status: "unavailable", reason: "The account filament library could not be read. Check the Bambu account sign-in." };
        }
        return { printers: rows, library, guidance: CAPABILITIES_GUIDANCE + (rows.some(row => row.owned === null) ? " Where owned is null nothing is recorded for that printer: ask the person which hotends and plates they have and record them with printer_equipment." : "") };
    }
    async equipment(args) {
        const printer = this.printerFor(args.printer);
        if (args.action === "get")
            return { printer: printer.name, owned: this.queue.store.read().equipment[printer.serial] ?? null };
        if (args.action !== "set")
            throw new QueueError("action must be get or set.");
        const sizes = (value, label) => {
            if (value === undefined)
                return undefined;
            if (!Array.isArray(value) || value.some(size => !NOZZLE_DIAMETERS.includes(size)))
                throw new QueueError(`${label} lists nozzle sizes from ${NOZZLE_DIAMETERS.join(", ")}.`);
            return value;
        };
        const plates = (value, label) => {
            if (value === undefined)
                return undefined;
            if (!Array.isArray(value) || value.some(plate => !BED_TYPES.includes(plate)))
                throw new QueueError(`${label} lists plates from ${BED_TYPES.join(", ")}.`);
            return value;
        };
        const owned = await this.queue.store.update(state => {
            const current = state.equipment[printer.serial] ?? { hotends_mm: [], installed_hotends_mm: null, plates: [], installed_plate: null, accessories: [] };
            const hotends = sizes(args.hotends_mm, "hotends_mm"), installed = sizes(args.installed_hotends_mm, "installed_hotends_mm");
            const owns = plates(args.plates, "plates");
            if (hotends)
                current.hotends_mm = hotends;
            if (installed)
                current.installed_hotends_mm = installed;
            if (owns)
                current.plates = owns;
            if (args.installed_plate !== undefined)
                current.installed_plate = plates([args.installed_plate], "installed_plate")[0];
            if (args.accessories !== undefined) {
                if (!Array.isArray(args.accessories) || args.accessories.some((item) => !item || typeof item.name !== "string" || !item.name.trim()))
                    throw new QueueError("accessories is a list of {name, installed, note}.");
                current.accessories = args.accessories.map((item) => ({ name: String(item.name).trim().slice(0, 80), installed: item.installed === true, ...(typeof item.note === "string" && item.note.trim() ? { note: item.note.trim().slice(0, 200) } : {}) }));
            }
            if (current.installed_plate && current.plates.length && !current.plates.includes(current.installed_plate))
                throw new QueueError("installed_plate must be one of the plates owned.");
            return (state.equipment[printer.serial] = current);
        });
        return { printer: printer.name, owned };
    }
    async maintenance(args) {
        const printer = this.printerFor(args.printer);
        const store = this.queue.store;
        const view = (tasks) => ({ printer: printer.name, tasks: tasks.map(task => ({ ...task, due: isDue(task) })),
            note: "Hours and prints count queue prints only. The default tasks are starting points; set them to match the printer's own maintenance guide." });
        switch (args.action) {
            case "list": return view(await store.update(state => maintenanceFor(state, printer.serial)));
            case "done": {
                if (args.tasks !== undefined && (!Array.isArray(args.tasks) || args.tasks.some((id) => typeof id !== "string")))
                    throw new QueueError("tasks is a list of task ids.");
                const marked = await store.update(state => markMaintenanceDone(state, printer.serial, args.tasks ?? "due"));
                return { ...view(store.read().maintenance[printer.serial]), marked_done: marked };
            }
            case "set":
            case "remove": {
                const id = text(args.task?.id);
                if (!id || !/^[a-z0-9_]{1,40}$/.test(id))
                    throw new QueueError("task.id is a short id of lower-case letters, digits and underscores.");
                return view(await store.update(state => {
                    const tasks = maintenanceFor(state, printer.serial);
                    const at = tasks.findIndex(task => task.id === id);
                    if (args.action === "remove") {
                        if (at < 0)
                            throw new QueueError(`Unknown maintenance task "${id}".`);
                        tasks.splice(at, 1);
                        return tasks;
                    }
                    const limit = (value, previous) => value === undefined ? previous : value === null ? null : typeof value === "number" && value >= 1 && value <= 100000 ? value : (() => { throw new QueueError("every_hours and every_prints are numbers of at least 1, or null."); })();
                    const existing = at >= 0 ? tasks[at] : undefined;
                    const title = text(args.task.title) ?? existing?.title;
                    if (!title)
                        throw new QueueError("A new task needs a title.");
                    const task = { id, title: title.slice(0, 200), every_hours: limit(args.task.every_hours, existing?.every_hours ?? null), every_prints: limit(args.task.every_prints, existing?.every_prints ?? null),
                        hours_since: existing?.hours_since ?? 0, prints_since: existing?.prints_since ?? 0, last_done: existing?.last_done ?? null };
                    if (task.every_hours === null && task.every_prints === null)
                        throw new QueueError("A task needs every_hours or every_prints.");
                    if (existing)
                        tasks[at] = task;
                    else
                        tasks.push(task);
                    return tasks;
                }));
            }
            default: throw new QueueError("action must be list, done, set or remove.");
        }
    }
    /** Inspects one sliced plate for a printer and returns the job's file and setup; throws when it does not pass. */
    async check(printer, source, plateIndex) {
        if (!/\.3mf$/i.test(source.filename))
            throw new QueueError(`${source.filename} is not a sliced 3MF. Queue the sliced .gcode.3mf the slicer exported.`);
        const inspection = await this.ports.inspect(source.file_path, printer.model, plateIndex);
        const filaments = await this.ports.filaments(source.file_path, plateIndex);
        if (!filaments.length)
            throw new QueueError(`${source.filename} plate ${plateIndex} declares no filaments.`);
        assertOwned(this.queue.store.read().equipment[printer.serial], printer.name, inspection.nozzle_diameters, inspection.bed_type);
        if (this.ports.fitted && (inspection.nozzle_types?.length || inspection.nozzle_flows?.length)) {
            let fitted;
            try {
                fitted = await this.ports.fitted(printer);
            }
            catch {
                throw new QueueError(`${printer.name} could not be read, so the job could not be checked against its fitted nozzles. Add it again when the printer is on and connected.`);
            }
            assertNozzlesFit(printer.name, inspection, fitted);
        }
        return {
            sha256: inspection.sha256,
            setup: { model: printer.model, nozzle_diameters: inspection.nozzle_diameters, bed_type: inspection.bed_type, materials: inspection.materials,
                filaments: filaments.map(filament => {
                    const nozzle = inspection.filament_nozzles?.[filament.position];
                    return { ...filament, label: this.ports.filamentLabel(filament), nozzle: nozzle === 0 || nozzle === 1 ? nozzle : null };
                }),
                estimate: { minutes: inspection.minutes, grams: inspection.grams } },
        };
    }
    async source(entry, workspaceKey = "workspace_id", artifactKey = "artifact_id") {
        const workspace = text(entry[workspaceKey]), artifact = text(entry[artifactKey]);
        if (workspace || artifact) {
            if (!workspace || !artifact)
                throw new QueueError(`${workspaceKey} and ${artifactKey} go together.`);
            const found = await this.ports.artifact(workspace, artifact);
            return { file_path: found.file_path, filename: found.filename };
        }
        return undefined;
    }
    async add(args) {
        const printer = this.printerFor(args.printer);
        const store = this.queue.store;
        if (!Array.isArray(args.jobs) || args.jobs.length < 1 || args.jobs.length > 50)
            throw new QueueError("jobs is a list of 1 to 50 plates to queue.");
        if (queueFor(store.read(), printer.serial).jobs.length + args.jobs.length > MAX_JOBS_PER_PRINTER)
            throw new QueueError(`${printer.name}'s queue holds at most ${MAX_JOBS_PER_PRINTER} jobs.`);
        // Every plate is checked before any is queued, so a batch is added whole or not at all.
        const prepared = [];
        try {
            for (const [index, entry] of args.jobs.entries()) {
                if (!entry || typeof entry !== "object")
                    throw new QueueError("Each job is an object.");
                const label = `jobs[${index}]`;
                let source = await this.source(entry);
                if (!source) {
                    const file = text(entry.file_path);
                    if (!file || file.includes("\0") || !fs.existsSync(file))
                        throw new QueueError(`${label} needs workspace_id and artifact_id, or a file_path that exists on this server.`);
                    source = { file_path: file, filename: file.split(/[\\/]/).pop() ?? "plate.gcode.3mf" };
                }
                const plateIndex = integer(entry.plate_index, 0, 0, 999, `${label}.plate_index`);
                const quantity = integer(entry.quantity, 1, 1, MAX_QUANTITY, `${label}.quantity`);
                let checked;
                try {
                    checked = await this.check(printer, source, plateIndex);
                }
                catch (error) {
                    throw new QueueError(`${label} (${source.filename}, plate ${plateIndex}) was refused for ${printer.name}: ${error instanceof Error ? error.message : "inspection failed"}`);
                }
                const id = newId();
                const project = await this.source(entry, "project_workspace_id", "project_artifact_id");
                const job = {
                    id, name: text(entry.name)?.slice(0, 120) ?? source.filename.replace(/(\.gcode)?\.3mf$/i, ""), project: text(entry.project)?.slice(0, 120) ?? null,
                    plate_index: plateIndex, quantity, completed: 0,
                    file: store.keepFile(id, source.file_path, source.filename, checked.sha256),
                    project_file: project ? store.keepFile(id, project.file_path, `project-${project.filename}`, "") : null,
                    setup: checked.setup, state: "queued", detail: null, steps: [], setup_token: null, saw_running: false,
                    added_at: new Date().toISOString(), notified_at: null, started_at: null,
                };
                prepared.push(job);
            }
        }
        catch (error) {
            for (const job of prepared)
                store.dropFiles(job.id);
            throw error;
        }
        await store.update(state => {
            const queue = queueFor(state, printer.serial);
            if (args.at_front === true) {
                const busy = queue.jobs[0] && ["starting", "printing"].includes(queue.jobs[0].state) ? 1 : 0;
                queue.jobs.splice(busy, 0, ...prepared);
                settle(queue);
            }
            else
                queue.jobs.push(...prepared);
        });
        void this.queue.tick();
        return { printer: printer.name, added: prepared.map(jobView), queue: this.queue.snapshot(printer),
            note: "Queued, not started. The queue asks the person to prepare the printer when each job reaches the front." };
    }
    list(args) {
        const state = this.queue.store.read();
        const printers = args.printer === undefined ? this.printers() : [this.printerFor(args.printer)];
        return {
            queues: printers.map(printer => ({ ...this.queue.snapshot(printer, state), job_list: (state.printers[printer.serial]?.jobs ?? []).map(jobView) })),
            ...(args.include_history === true ? { history: state.history.filter(entry => printers.some(printer => printer.serial === entry.printer_serial)) } : {}),
        };
    }
    async edit(args) {
        const store = this.queue.store;
        const jobId = text(args.job_id);
        const located = jobId ? findJob(store.read(), jobId) : undefined;
        if (!located)
            throw new QueueError("No queued job has that job_id. See queue_list.");
        const printer = this.printerFor(located.serial);
        const active = ["starting", "printing"].includes(located.job.state);
        const replacement = await this.source(args);
        if (active && (args.remove === true || args.position !== undefined || replacement))
            throw new QueueError(`${located.job.name} is ${located.job.state}; only its quantity can change now. Cancel the print on the printer first if it must stop.`);
        let checked;
        const plateIndex = integer(args.plate_index, 0, 0, 999, "plate_index");
        if (replacement)
            checked = await this.check(printer, replacement, plateIndex);
        const kept = replacement && checked ? store.keepFile(located.job.id, replacement.file_path, `r${newId(2)}-${replacement.filename}`, checked.sha256) : undefined;
        let removed = false, finished = false;
        const view = await store.update(state => {
            const found = findJob(state, located.job.id);
            if (!found)
                throw new QueueError("That job is no longer queued.");
            const { job, queue } = found;
            if (["starting", "printing"].includes(job.state) && (args.remove === true || args.position !== undefined || kept))
                throw new QueueError(`${job.name} has started; only its quantity can change now.`);
            if (args.remove === true) {
                finishJob(state, found.serial, job, "removed");
                removed = true;
                return jobView(job);
            }
            if (args.quantity !== undefined) {
                const quantity = integer(args.quantity, job.quantity, 1, MAX_QUANTITY, "quantity");
                if (quantity < job.completed + (job.state === "printing" || job.state === "starting" ? 1 : 0))
                    throw new QueueError(`${job.completed} of ${job.name} are already printed or printing; quantity cannot go below that.`);
                job.quantity = quantity;
                // Every copy now wanted is already printed: the job is done, not waiting for another print.
                if (quantity <= job.completed && job.state !== "printing" && job.state !== "starting") {
                    finishJob(state, found.serial, job, "printed");
                    removed = true;
                    finished = true;
                    return jobView(job);
                }
            }
            if (kept && checked) {
                job.file = kept;
                job.plate_index = plateIndex;
                job.setup = checked.setup;
                resetJob(job);
            }
            if (args.position !== undefined) {
                const floor = queue.jobs[0] && ["starting", "printing"].includes(queue.jobs[0].state) ? 1 : 0;
                const position = Math.max(floor, Math.min(integer(args.position, 0, 0, MAX_JOBS_PER_PRINTER, "position"), queue.jobs.length - 1));
                queue.jobs.splice(found.index, 1);
                queue.jobs.splice(position, 0, job);
                settle(queue);
            }
            return jobView(job);
        });
        if (removed)
            store.dropFiles(located.job.id);
        void this.queue.tick();
        return { printer: printer.name, ...(finished ? { finished: view } : removed ? { removed: view } : { job: view }), queue: this.queue.snapshot(printer) };
    }
}
/** The library rows the setup planner reads. */
export function libraryReels(spools) {
    return spools ? librarySummary(spools) : null;
}

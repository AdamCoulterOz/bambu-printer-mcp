import { CONFIG_LIMITS, DryingError } from "./store.js";
export const DRYING_EVENT = "bambu_lab_ams_drying";
export const DRYING_COMMAND_EVENT = "bambu_lab_ams_drying_command";
const printerArgument = { type: "string", description: "Printer name or serial; may be left out when only one printer is configured." };
export const dryingTools = [
    {
        name: "ams_drying",
        description: "Automatic AMS 2 Pro / AMS HT drying run by this service. status shows each drying-capable AMS: humidity, absolute humidity (g/m³), mode, what it is doing and why, and desiccant health. configure sets a unit's mode (off, full: a full recipe cycle when it stays humid, keep_dry: low-temperature heating whenever absolute humidity is above the set point) and limits. resume lets a suspended unit carry on. desiccant_replaced starts a 2-hour check that new desiccant dries the AMS. Heating only ever starts while the printer is idle and every loaded spool is a known Bambu RFID filament.",
        inputSchema: {
            type: "object",
            additionalProperties: false,
            properties: {
                action: { type: "string", enum: ["status", "configure", "resume", "desiccant_replaced"], description: "What to do: status, configure, resume or desiccant_replaced." },
                printer: printerArgument,
                ams_id: { type: "integer", minimum: 0, maximum: 135, description: "AMS id: 0-3 for AMS 2 Pro units, 128 for the first AMS HT. Required except for status." },
                mode: { type: "string", enum: ["off", "full", "keep_dry"], description: "off sends nothing; full runs the recipe cycle when it stays humid; keep_dry heats gently whenever it is above the set point." },
                setpoint_gm3: { type: "number", minimum: CONFIG_LIMITS.setpoint_gm3[0], maximum: CONFIG_LIMITS.setpoint_gm3[1], description: "Absolute humidity set point in g/m³ (5 is about 20% RH at 25 °C)." },
                hysteresis_gm3: { type: "number", minimum: CONFIG_LIMITS.hysteresis_gm3[0], maximum: CONFIG_LIMITS.hysteresis_gm3[1], description: "Keep-dry stops once this far below the set point." },
                keep_dry_temp_c: { type: "integer", minimum: CONFIG_LIMITS.keep_dry_temp_c[0], maximum: CONFIG_LIMITS.keep_dry_temp_c[1], description: "Keep-dry heater temperature; capped by what the loaded filaments allow." },
                keep_dry_max_hours: { type: "integer", minimum: CONFIG_LIMITS.keep_dry_max_hours[0], maximum: CONFIG_LIMITS.keep_dry_max_hours[1], description: "Longest single keep-dry run; the printer ends it by itself at this limit." },
            },
            required: ["action"],
        },
    },
];
export const isDryingTool = (name) => name === "ams_drying";
export async function handleDryingTool(controller, args) {
    if (!controller)
        throw new DryingError("Automatic AMS drying is not enabled on this server (set BAMBU_DRYING_DIR).");
    const printer = typeof args.printer === "string" ? args.printer : undefined;
    const amsId = () => {
        if (!Number.isInteger(args.ams_id))
            throw new DryingError("Say which AMS with ams_id (0-3, or 128 for the AMS HT).");
        return Number(args.ams_id);
    };
    switch (args.action) {
        case "status": {
            const target = controller.printer(printer);
            return controller.snapshot(target);
        }
        case "configure": {
            const changes = {};
            for (const key of ["mode", "setpoint_gm3", "hysteresis_gm3", "keep_dry_temp_c", "keep_dry_max_hours"])
                if (args[key] !== undefined)
                    changes[key] = args[key];
            if (!Object.keys(changes).length)
                throw new DryingError("Nothing to change: give mode or a limit.");
            return controller.configure(printer, amsId(), changes);
        }
        case "resume": return controller.resume(printer, amsId());
        case "desiccant_replaced": return controller.desiccantReplaced(printer, amsId());
        default: throw new DryingError("action is status, configure, resume or desiccant_replaced.");
    }
}

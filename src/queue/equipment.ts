import { CLEAR_BED_STEP } from "./setup.js";
import type { MaintenanceTask, PrinterEquipment, QueueJob, QueueState, SetupStep } from "./store.js";
import { QueueError } from "./store.js";

/**
 * The hardware a person owns for each printer (hotends, build plates,
 * accessories) and each printer's maintenance schedule. A printer reports what
 * is fitted, never what is in the drawer, so this is the person's own record.
 * It decides what the queue may accept and what it asks the person to fit; it
 * is not evidence of what is installed, which print_3mf checks fresh.
 */
/** Bed types as tools spell them (textured_plate) and as sliced files do (Textured PEI Plate) name the same plates. */
function plateKey(value: string | null | undefined): string {
  const text = (value ?? "").trim().toLowerCase();
  if (!text) return "";
  if (text.includes("textured")) return "textured";
  if (text.includes("engineering")) return "engineering";
  if (text.includes("supertack")) return "supertack";
  if (text.includes("cool")) return "cool";
  if (text.includes("hot") || text.includes("high temp") || text.includes("smooth")) return "hot";
  return text.replace(/[\s-]+/g, "_");
}
/** The bed_type argument print tools take for a plate, however the sliced file spelt it. */
export function bedTypeArgument(value: string | null | undefined): string | undefined {
  const key = plateKey(value);
  return ["textured", "cool", "engineering", "hot", "supertack"].includes(key) ? `${key}_plate` : undefined;
}
const PLATE_NAMES: Record<string, string> = {
  textured: "textured PEI plate", cool: "cool plate", engineering: "engineering plate", hot: "smooth PEI (high temp) plate", supertack: "cool plate SuperTack",
};
export const plateName = (value: string | null | undefined) => PLATE_NAMES[plateKey(value)] ?? `${value ?? "unknown"} plate`;
export const samePlate = (a: string | null | undefined, b: string | null | undefined) => plateKey(a) !== "" && plateKey(a) === plateKey(b);

const nozzleSide = (index: number, count: number) => count < 2 ? "" : index === 0 ? " on the right nozzle" : " on the left nozzle";

/** Refuses a job the person has no hardware for. A printer with no recorded equipment accepts anything. */
export function assertOwned(equipment: PrinterEquipment | undefined, printerName: string, nozzles: number[], bedType: string | null): void {
  if (!equipment) return;
  if (equipment.hotends_mm.length) {
    const spare = [...equipment.hotends_mm];
    for (const size of nozzles) {
      const at = spare.indexOf(size);
      if (at < 0) throw new QueueError(`${printerName} has no ${size} mm hotend to print this (owned: ${equipment.hotends_mm.join(", ")} mm). Slice it for a size that is owned, or record the new hotend with printer_equipment.`);
      spare.splice(at, 1);
    }
  }
  if (bedType && equipment.plates.length && !equipment.plates.some(plate => samePlate(plate, bedType))) {
    throw new QueueError(`${printerName} has no ${plateName(bedType)} (owned: ${equipment.plates.map(plateName).join(", ")}). Slice it for a plate that is owned, or record the new plate with printer_equipment.`);
  }
}

/** What has to be swapped on the printer for this job, from the last known fitted hardware. */
export function hardwareSteps(equipment: PrinterEquipment | undefined, job: QueueJob, liveNozzles: number[] | null): SetupStep[] {
  const steps: SetupStep[] = [];
  const fitted = liveNozzles ?? equipment?.installed_hotends_mm ?? null;
  const wanted = job.setup.nozzle_diameters;
  if (fitted && fitted.length === wanted.length) {
    wanted.forEach((size, index) => {
      if (fitted[index] !== size) steps.push({ kind: "fit_hotend", text: `Fit the ${size} mm hotend${nozzleSide(index, wanted.length)} (${fitted[index]} mm is fitted).` });
    });
  }
  const plate = job.setup.bed_type;
  if (plate && equipment && equipment.plates.length > 1 && !samePlate(equipment.installed_plate, plate)) {
    steps.push({ kind: "fit_plate", text: `Fit the ${plateName(plate)}${equipment.installed_plate ? ` (the ${plateName(equipment.installed_plate)} was on last)` : ""}.` });
  }
  const glue = glueStep(equipment, job);
  if (glue) steps.push(glue);
  return steps;
}

/**
 * Glue is asked for only where it is normally needed and the person has some:
 * on the engineering and cool plates, and as a release layer for materials
 * that bond too hard to smooth PEI. A glue stick covers PC, PA and TPU; liquid
 * glue is named for the rest when it is the only one owned.
 */
function glueStep(equipment: PrinterEquipment | undefined, job: QueueJob): SetupStep | null {
  const glues = (equipment?.accessories ?? []).filter(item => /glue|adhesive/i.test(item.name));
  if (!glues.length) return null;
  const plate = plateKey(job.setup.bed_type);
  const materials = job.setup.materials.map(material => material.toUpperCase());
  const sticky = materials.some(material => /PETG|TPU|PC|PA/.test(material));
  if (!(plate === "engineering" || plate === "cool" || (plate === "hot" && sticky))) return null;
  const needsStick = materials.some(material => /TPU|PC|PA/.test(material));
  const stick = glues.find(item => /stick/i.test(item.name));
  const chosen = needsStick ? stick ?? glues[0] : glues[0];
  return { kind: "apply_glue", text: `Put a thin, even layer of glue on the ${plateName(job.setup.bed_type)} where the part sits (${chosen.name}).` };
}

/** Starting points only; change them with printer_maintenance to match the printer's own guide. */
export function defaultMaintenance(): MaintenanceTask[] {
  const task = (id: string, title: string, every_hours: number | null, every_prints: number | null): MaintenanceTask =>
    ({ id, title, every_hours, every_prints, hours_since: 0, prints_since: 0, last_done: null });
  return [
    task("wash_plate", "Wash the build plate with dish soap and warm water", null, 20),
    task("clean_nozzle_area", "Clean the nozzle wiper, purge chute and any filament scraps around the toolhead", 50, null),
    task("rails_and_screws", "Clean and lubricate the rails, rods and lead screws as the printer's maintenance guide describes", 300, null),
    task("belts", "Check the belt tension", 300, null),
    task("feed_path", "Check the PTFE tubes and AMS feed path for wear and dust", 500, null),
  ];
}

export function maintenanceFor(state: QueueState, serial: string): MaintenanceTask[] {
  return (state.maintenance[serial] ??= defaultMaintenance());
}

export const isDue = (task: MaintenanceTask) =>
  (task.every_hours !== null && task.hours_since >= task.every_hours) || (task.every_prints !== null && task.prints_since >= task.every_prints);

export function maintenanceSteps(tasks: MaintenanceTask[]): SetupStep[] {
  return tasks.filter(isDue).map(task => ({ kind: "maintenance" as const,
    text: `Maintenance due: ${task.title} (${task.every_hours !== null ? `${Math.round(task.hours_since)} h of printing` : `${task.prints_since} prints`} since it was last done).` }));
}

/** Counts a finished queue print. Prints started outside the queue are not seen here. */
export function recordPrint(state: QueueState, serial: string, hours: number): void {
  for (const task of maintenanceFor(state, serial)) {
    task.prints_since += 1;
    task.hours_since = Math.round((task.hours_since + Math.max(0, hours)) * 100) / 100;
  }
}

export function markMaintenanceDone(state: QueueState, serial: string, taskIds: string[] | "due"): string[] {
  const tasks = maintenanceFor(state, serial);
  const chosen = taskIds === "due" ? tasks.filter(isDue) : taskIds.map(id => {
    const task = tasks.find(entry => entry.id === id);
    if (!task) throw new QueueError(`Unknown maintenance task "${id}". Tasks: ${tasks.map(entry => entry.id).join(", ")}.`);
    return task;
  });
  for (const task of chosen) { task.hours_since = 0; task.prints_since = 0; task.last_done = new Date().toISOString(); }
  return chosen.map(task => task.id);
}

/** Everything the person is asked to do before the head job prints, in the order to do it. */
export function setupSteps(parts: { maintenance: SetupStep[]; hardware: SetupStep[]; filaments: SetupStep[] }): SetupStep[] {
  return [CLEAR_BED_STEP, ...parts.maintenance, ...parts.hardware, ...parts.filaments];
}

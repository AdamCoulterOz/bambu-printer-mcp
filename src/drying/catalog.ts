/**
 * Bambu's drying recipe for each official RFID filament, as reviewed for the
 * Home Assistant drying package this replaces: drying temperature, hours, and
 * the temperature at which the filament starts to deform. `ams2pro` and `ht`
 * say whether Bambu lists full drying of that filament in the AMS 2 Pro and in
 * the AMS HT. A filament missing here is never heated automatically.
 */
export interface DryingRecipe {
  name: string;
  /** The AMS-reported tray_type and tray_sub_brands this filament id must agree with. */
  type: string;
  brand: string;
  temp: number;
  hours: number;
  distortion: number;
  ams2pro: boolean;
  ht: boolean;
}

export const DRYING_CATALOG: Readonly<Record<string, DryingRecipe>> = {
  GFA00: { name: "Bambu PLA Basic", type: "PLA", brand: "PLA Basic", temp: 45, hours: 12, distortion: 45, ams2pro: true, ht: true },
  GFA01: { name: "Bambu PLA Matte", type: "PLA", brand: "PLA Matte", temp: 45, hours: 12, distortion: 45, ams2pro: true, ht: true },
  GFA02: { name: "Bambu PLA Metal", type: "PLA", brand: "PLA Metal", temp: 45, hours: 12, distortion: 45, ams2pro: true, ht: true },
  GFA05: { name: "Bambu PLA Silk", type: "PLA", brand: "PLA Silk", temp: 45, hours: 12, distortion: 45, ams2pro: true, ht: true },
  GFA06: { name: "Bambu PLA Silk+", type: "PLA", brand: "PLA Silk+", temp: 45, hours: 12, distortion: 45, ams2pro: true, ht: true },
  GFA07: { name: "Bambu PLA Marble", type: "PLA", brand: "PLA Marble", temp: 45, hours: 12, distortion: 45, ams2pro: true, ht: true },
  GFA08: { name: "Bambu PLA Sparkle", type: "PLA", brand: "PLA Sparkle", temp: 45, hours: 12, distortion: 45, ams2pro: true, ht: true },
  GFA09: { name: "Bambu PLA Tough", type: "PLA", brand: "PLA Tough", temp: 45, hours: 12, distortion: 45, ams2pro: true, ht: true },
  GFA10: { name: "Bambu PLA Tough+", type: "PLA", brand: "PLA Tough+", temp: 45, hours: 12, distortion: 45, ams2pro: true, ht: true },
  GFA11: { name: "Bambu PLA Aero", type: "PLA-AERO", brand: "PLA Aero", temp: 45, hours: 12, distortion: 45, ams2pro: true, ht: true },
  GFA12: { name: "Bambu PLA Glow", type: "PLA", brand: "PLA Glow", temp: 45, hours: 12, distortion: 45, ams2pro: true, ht: true },
  GFA13: { name: "Bambu PLA Dynamic", type: "PLA", brand: "PLA Dynamic", temp: 45, hours: 12, distortion: 45, ams2pro: true, ht: true },
  GFA15: { name: "Bambu PLA Galaxy", type: "PLA", brand: "PLA Galaxy", temp: 45, hours: 12, distortion: 45, ams2pro: true, ht: true },
  GFA16: { name: "Bambu PLA Wood", type: "PLA", brand: "PLA Wood", temp: 45, hours: 12, distortion: 45, ams2pro: true, ht: true },
  GFA17: { name: "Bambu PLA Translucent", type: "PLA", brand: "PLA Translucent", temp: 45, hours: 12, distortion: 45, ams2pro: true, ht: true },
  GFA18: { name: "Bambu PLA Lite", type: "PLA", brand: "PLA Lite", temp: 45, hours: 12, distortion: 45, ams2pro: true, ht: true },
  GFA19: { name: "Bambu PLA Pure", type: "PLA", brand: "PLA Pure", temp: 45, hours: 12, distortion: 45, ams2pro: true, ht: true },
  GFA20: { name: "Bambu PLA Palette", type: "PLA", brand: "PLA Palette", temp: 45, hours: 12, distortion: 45, ams2pro: true, ht: true },
  GFA50: { name: "Bambu PLA-CF", type: "PLA-CF", brand: "PLA-CF", temp: 45, hours: 12, distortion: 45, ams2pro: true, ht: true },
  GFB00: { name: "Bambu ABS", type: "ABS", brand: "ABS", temp: 65, hours: 12, distortion: 90, ams2pro: false, ht: true },
  GFB01: { name: "Bambu ASA", type: "ASA", brand: "ASA", temp: 65, hours: 12, distortion: 100, ams2pro: false, ht: true },
  GFB02: { name: "Bambu ASA-Aero", type: "ASA-AERO", brand: "ASA-Aero", temp: 65, hours: 12, distortion: 100, ams2pro: false, ht: true },
  GFB50: { name: "Bambu ABS-GF", type: "ABS-GF", brand: "ABS-GF", temp: 65, hours: 12, distortion: 90, ams2pro: false, ht: true },
  GFB51: { name: "Bambu ASA-CF", type: "ASA-CF", brand: "ASA-CF", temp: 65, hours: 12, distortion: 100, ams2pro: false, ht: true },
  GFC00: { name: "Bambu PC", type: "PC", brand: "PC", temp: 65, hours: 12, distortion: 105, ams2pro: false, ht: true },
  GFC01: { name: "Bambu PC FR", type: "PC", brand: "PC FR", temp: 65, hours: 12, distortion: 105, ams2pro: false, ht: true },
  GFG00: { name: "Bambu PETG Basic", type: "PETG", brand: "PETG Basic", temp: 65, hours: 12, distortion: 75, ams2pro: true, ht: true },
  GFG01: { name: "Bambu PETG Translucent", type: "PETG", brand: "PETG Translucent", temp: 65, hours: 12, distortion: 75, ams2pro: true, ht: true },
  GFG02: { name: "Bambu PETG HF", type: "PETG", brand: "PETG HF", temp: 65, hours: 12, distortion: 75, ams2pro: true, ht: true },
  GFG03: { name: "Bambu PETG Matte", type: "PETG", brand: "PETG Matte", temp: 65, hours: 12, distortion: 75, ams2pro: true, ht: true },
  GFG50: { name: "Bambu PETG-CF", type: "PETG-CF", brand: "PETG-CF", temp: 65, hours: 12, distortion: 75, ams2pro: true, ht: true },
  GFN03: { name: "Bambu PA-CF", type: "PA-CF", brand: "PA-CF", temp: 65, hours: 12, distortion: 165, ams2pro: false, ht: true },
  GFN04: { name: "Bambu PAHT-CF", type: "PA-CF", brand: "PAHT-CF", temp: 65, hours: 12, distortion: 165, ams2pro: false, ht: true },
  GFN05: { name: "Bambu PA6-CF", type: "PA6-CF", brand: "PA6-CF", temp: 65, hours: 12, distortion: 165, ams2pro: false, ht: true },
  GFN06: { name: "Bambu PPA-CF", type: "PPA-CF", brand: "PPA-CF", temp: 65, hours: 12, distortion: 165, ams2pro: false, ht: false },
  GFN08: { name: "Bambu PA6-GF", type: "PA-GF", brand: "PA6-GF", temp: 65, hours: 12, distortion: 165, ams2pro: false, ht: true },
  GFS00: { name: "Bambu Support W", type: "PLA", brand: "Support W", temp: 45, hours: 12, distortion: 45, ams2pro: true, ht: true },
  GFS01: { name: "Bambu Support G", type: "PA", brand: "Support G", temp: 65, hours: 12, distortion: 90, ams2pro: false, ht: true },
  GFS02: { name: "Bambu Support For PLA", type: "PLA", brand: "Support For PLA", temp: 60, hours: 12, distortion: 50, ams2pro: true, ht: true },
  GFS03: { name: "Bambu Support For PA/PET", type: "PA", brand: "Support For PA/PET", temp: 65, hours: 12, distortion: 90, ams2pro: false, ht: true },
  GFS04: { name: "Bambu PVA", type: "PVA", brand: "PVA", temp: 65, hours: 12, distortion: 75, ams2pro: false, ht: true },
  GFS05: { name: "Bambu Support For PLA/PETG", type: "PLA", brand: "Support For PLA/PETG", temp: 60, hours: 12, distortion: 50, ams2pro: true, ht: true },
  GFS06: { name: "Bambu Support for ABS", type: "ABS", brand: "Support for ABS", temp: 65, hours: 12, distortion: 90, ams2pro: false, ht: true },
  GFT01: { name: "Bambu PET-CF", type: "PET-CF", brand: "PET-CF", temp: 65, hours: 12, distortion: 165, ams2pro: false, ht: true },
  GFU00: { name: "Bambu TPU 95A HF", type: "TPU", brand: "TPU 95A HF", temp: 65, hours: 12, distortion: 45, ams2pro: false, ht: true },
  GFU01: { name: "Bambu TPU 95A", type: "TPU", brand: "TPU 95A", temp: 65, hours: 12, distortion: 45, ams2pro: false, ht: true },
  GFU02: { name: "Bambu TPU for AMS", type: "TPU-AMS", brand: "TPU for AMS", temp: 65, hours: 12, distortion: 45, ams2pro: false, ht: true },
  GFU03: { name: "Bambu TPU 90A", type: "TPU", brand: "TPU 90A", temp: 65, hours: 12, distortion: 45, ams2pro: false, ht: true },
  GFU04: { name: "Bambu TPU 85A", type: "TPU", brand: "TPU 85A", temp: 65, hours: 12, distortion: 45, ams2pro: false, ht: true },
};

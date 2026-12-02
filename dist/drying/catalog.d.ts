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
export declare const DRYING_CATALOG: Readonly<Record<string, DryingRecipe>>;

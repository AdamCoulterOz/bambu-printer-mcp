/**
 * Absolute humidity: grams of water vapour in a cubic metre of air.
 *
 * The AMS reports relative humidity, which falls as the air warms even when no
 * water leaves it. Absolute humidity does not, so it shows whether the air in
 * the AMS is actually getting drier whether the heater is on or off.
 *
 * Saturation vapour pressure uses the Magnus formula (accurate to about 0.1%
 * between -20 °C and 100 °C).
 */
export declare function absoluteHumidity(temperatureC: number, relativeHumidity: number): number;
/** The relative humidity that a given absolute humidity reads as at a temperature, for display. */
export declare function relativeHumidity(temperatureC: number, absolute: number): number;
export declare const round1: (value: number) => number;

import * as mqtt from "mqtt";
import type { BoundPrinterRoute, CloudMqttCredentials } from "../account/index.js";
import type { ConfiguredPrinter } from "./registry.js";
/**
 * Printers from the signed-in Bambu account. The account's printer list gives each
 * printer's name, serial, model and current LAN access code; its LAN address comes
 * from the printer's own report over the account's cloud MQTT connection. Printers
 * set up by BAMBU_PRINTER_* / BAMBU_PRINTERS(_FILE) keep their configured values, so
 * the account only fills in printers that are not configured, and their missing parts.
 *
 * Like configured values, these only route a call. Print and control safety checks
 * still require fresh observed identity from the printer itself.
 */
export interface AccountPrinterSource {
    listPrinterRoutes(signal?: AbortSignal): Promise<BoundPrinterRoute[]>;
    getCloudMqttCredentials(serial: string, signal?: AbortSignal): Promise<CloudMqttCredentials>;
}
/** This server's model value for an account printer, from its product name, model id, then serial prefix. */
export declare function accountPrinterModel(route: Pick<BoundPrinterRoute, "model" | "modelCode" | "serial">, validModels: readonly string[]): string;
/** The printer's IPv4 address from a report's net.info (Bambu sends it as a little-endian integer). */
export declare function hostFromReport(report: unknown): string | undefined;
/**
 * Reads one printer's LAN address from its report on the account's cloud MQTT broker.
 * Asks for a full report (pushall, a read-only request) and waits a bounded time.
 * Returns undefined when the printer is offline or never reports an address.
 */
export declare function readHostFromCloud(credentials: Pick<CloudMqttCredentials, "url" | "username" | "password">, serial: string, options?: {
    timeoutMs?: number;
    connect?: typeof mqtt.connect;
}): Promise<string | undefined>;
/**
 * Merges the account's printers into the registry in place, keeping the array identity.
 * Configured printers keep their values and only gain a missing access code or address;
 * account printers that left the account are removed. With no configured default, the
 * account printer named by BAMBU_PRINTER_NAME (else the first one) becomes the default.
 */
export declare function mergeAccountPrinters(registry: ConfiguredPrinter[], routes: BoundPrinterRoute[], hosts: ReadonlyMap<string, string>, validModels: readonly string[], defaultName?: string): void;
/**
 * Keeps the registry in step with the account: refreshes when asked, at most once per
 * `maxAgeMs` unless forced, and never throws (a failure is kept for listing).
 */
export declare class AccountPrinterSync {
    private readonly registry;
    private readonly account;
    private readonly validModels;
    private readonly options;
    /** Addresses read from the printers' reports, re-read after `hostMaxAgeMs` or on a forced refresh. */
    private hosts;
    private refreshedAt;
    private running;
    lastError: string | undefined;
    constructor(registry: ConfiguredPrinter[], account: AccountPrinterSource, validModels: readonly string[], options?: {
        defaultName?: string;
        maxAgeMs?: number;
        hostMaxAgeMs?: number;
        readHost?: typeof readHostFromCloud;
    });
    get synced(): boolean;
    refresh(force?: boolean): Promise<void>;
    private load;
}
export declare function accountPrintersEnabled(env: NodeJS.ProcessEnv): boolean;

import * as mqtt from "mqtt";
import type { BoundPrinterRoute, CloudMqttCredentials } from "../account/index.js";
import { modelFromDevModel, modelFromSerial, privateIPv4 } from "../counterpart/discovery.js";
import { normalizeModel } from "../safety/limits.js";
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
export function accountPrinterModel(route: Pick<BoundPrinterRoute, "model" | "modelCode" | "serial">, validModels: readonly string[]): string {
  const model = normalizeModel(route.model) ?? modelFromDevModel(route.modelCode) ?? modelFromSerial(route.serial) ?? "";
  return validModels.includes(model) ? model : "";
}

/** The printer's IPv4 address from a report's net.info (Bambu sends it as a little-endian integer). */
export function hostFromReport(report: unknown): string | undefined {
  const info = (report as any)?.print?.net?.info;
  if (!Array.isArray(info)) return undefined;
  for (const entry of info) {
    const ip = Number(entry?.ip);
    if (!Number.isInteger(ip) || ip <= 0 || ip > 0xffffffff) continue;
    const host = [ip & 0xff, (ip >>> 8) & 0xff, (ip >>> 16) & 0xff, (ip >>> 24) & 0xff].join(".");
    if (privateIPv4(host)) return host;
  }
  return undefined;
}

/**
 * Reads one printer's LAN address from its report on the account's cloud MQTT broker.
 * Asks for a full report (pushall, a read-only request) and waits a bounded time.
 * Returns undefined when the printer is offline or never reports an address.
 */
export async function readHostFromCloud(
  credentials: Pick<CloudMqttCredentials, "url" | "username" | "password">,
  serial: string,
  options: { timeoutMs?: number; connect?: typeof mqtt.connect } = {},
): Promise<string | undefined> {
  const report = `device/${serial}/report`, request = `device/${serial}/request`;
  const client = (options.connect ?? mqtt.connect)(credentials.url, {
    username: credentials.username, password: credentials.password,
    reconnectPeriod: 0, clean: true, rejectUnauthorized: true, connectTimeout: 10_000,
  });
  try {
    return await new Promise<string | undefined>(resolve => {
      const timer = setTimeout(() => resolve(undefined), options.timeoutMs ?? 15_000);
      const done = (host: string | undefined) => { clearTimeout(timer); resolve(host); };
      // Connection details can include credentials; report only "not found".
      client.on("error", () => done(undefined));
      client.on("close", () => done(undefined));
      client.on("message", (topic, payload) => {
        if (topic !== report) return;
        try { const host = hostFromReport(JSON.parse(payload.toString("utf8"))); if (host) done(host); } catch { /* ignore */ }
      });
      client.once("connect", () => {
        client.subscribe(report, { qos: 0 }, error => {
          if (error) return done(undefined);
          client.publish(request, JSON.stringify({ pushing: { sequence_id: String(Date.now()), command: "pushall" } }));
        });
      });
    });
  } finally {
    client.end(true);
  }
}

const unique = (name: string, taken: Set<string>, serial: string) => {
  const base = name || serial;
  return taken.has(base.toLowerCase()) ? `${base} ${serial.slice(-4)}` : base;
};

/**
 * Merges the account's printers into the registry in place, keeping the array identity.
 * Configured printers keep their values and only gain a missing access code or address;
 * account printers that left the account are removed. With no configured default, the
 * account printer named by BAMBU_PRINTER_NAME (else the first one) becomes the default.
 */
export function mergeAccountPrinters(
  registry: ConfiguredPrinter[],
  routes: BoundPrinterRoute[],
  hosts: ReadonlyMap<string, string>,
  validModels: readonly string[],
  defaultName?: string,
): void {
  const bound = new Map(routes.map(route => [route.serial.trim().toUpperCase(), route]));
  for (let i = registry.length - 1; i >= 0; i--) {
    if (registry[i]!.source === "account" && !bound.has(registry[i]!.serial)) registry.splice(i, 1);
  }
  for (const [serial, route] of bound) {
    const host = hosts.get(serial) ?? "";
    const existing = registry.find(printer => printer.serial === serial);
    if (existing && existing.source !== "account") {
      if (!existing.token && route.accessCode) existing.token = route.accessCode;
      if (!existing.host && host) existing.host = host;
      continue;
    }
    const model = accountPrinterModel(route, validModels);
    if (existing) {
      // An account printer follows its account name, unless another printer holds it.
      const taken = new Set(registry.filter(printer => printer !== existing).map(printer => printer.name.toLowerCase()));
      existing.name = unique(route.name.trim(), taken, serial);
      existing.token = route.accessCode || existing.token;
      existing.host = host || existing.host;
      existing.model = model || existing.model;
      continue;
    }
    const taken = new Set(registry.map(printer => printer.name.toLowerCase()));
    registry.push({ name: unique(route.name.trim(), taken, serial), serial, host, token: route.accessCode, model, isDefault: false, source: "account" });
  }
  if (!registry.some(printer => printer.isDefault && printer.source !== "account")) {
    const wanted = defaultName?.trim().toLowerCase();
    const fromAccount = registry.filter(printer => printer.source === "account");
    const choice = fromAccount.find(printer => wanted && printer.name.toLowerCase() === wanted) ?? fromAccount[0];
    for (const printer of registry) printer.isDefault = printer === choice;
  }
}

/**
 * Keeps the registry in step with the account: refreshes when asked, at most once per
 * `maxAgeMs` unless forced, and never throws (a failure is kept for listing).
 */
export class AccountPrinterSync {
  /** Addresses read from the printers' reports, re-read after `hostMaxAgeMs` or on a forced refresh. */
  private hosts = new Map<string, { host: string; at: number }>();
  private refreshedAt = 0;
  private running: Promise<void> | undefined;
  lastError: string | undefined;
  constructor(
    private readonly registry: ConfiguredPrinter[],
    private readonly account: AccountPrinterSource,
    private readonly validModels: readonly string[],
    private readonly options: { defaultName?: string; maxAgeMs?: number; hostMaxAgeMs?: number; readHost?: typeof readHostFromCloud } = {},
  ) {}

  get synced(): boolean { return this.refreshedAt > 0; }

  async refresh(force = false): Promise<void> {
    if (!force && Date.now() - this.refreshedAt < (this.options.maxAgeMs ?? 10 * 60_000)) return;
    this.running ??= this.load(force).finally(() => { this.running = undefined; });
    return this.running;
  }

  private async load(force: boolean): Promise<void> {
    try {
      const routes = await this.account.listPrinterRoutes();
      const now = Date.now(), hostMaxAge = this.options.hostMaxAgeMs ?? 60 * 60_000;
      // Printers are asked in parallel, so one offline printer costs one timeout, not one each.
      await Promise.all(routes.map(async route => {
        const serial = route.serial.trim().toUpperCase();
        const configured = this.registry.find(printer => printer.serial === serial && printer.source !== "account");
        const known = this.hosts.get(serial);
        if (configured?.host || (known && !force && now - known.at < hostMaxAge)) return;
        try {
          const host = await (this.options.readHost ?? readHostFromCloud)(await this.account.getCloudMqttCredentials(route.serial), route.serial);
          if (host) this.hosts.set(serial, { host, at: Date.now() });
        } catch { /* offline or not reachable: keeps its last address, retried next refresh */ }
      }));
      const hosts = new Map([...this.hosts].map(([serial, entry]) => [serial, entry.host]));
      mergeAccountPrinters(this.registry, routes, hosts, this.validModels, this.options.defaultName);
      this.refreshedAt = Date.now();
      this.lastError = undefined;
    } catch (error) {
      this.lastError = `Account printer list unavailable: ${error instanceof Error ? error.message : String(error)}`;
    }
  }
}

export function accountPrintersEnabled(env: NodeJS.ProcessEnv): boolean {
  const value = env.BAMBU_ACCOUNT_PRINTERS?.trim().toLowerCase();
  return value !== "false" && value !== "0" && value !== "off";
}

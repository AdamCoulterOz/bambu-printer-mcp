#!/usr/bin/env node
import type { ServerOptions } from "./extensions.js";
export type { ServerExtension, ServerOptions } from "./extensions.js";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { type ColourNames } from "./counterpart/filaments.js";
export declare const BAMBU_MODEL_PRESETS: Record<string, (nozzle: string) => string>;
/** Bambu Studio's own colour names for its filaments, read once from the configured slicer's profiles. */
export declare function colourNames(): ColourNames;
/** A start or stop for one AMS unit's drying, as `sendAmsDrying` takes it. */
export type AmsDryingRequest = {
    ams_id: number;
    action: "stop";
} | {
    ams_id: number;
    action: "start";
    temp_c: number;
    hours: number;
};
/** The printer's ams_filament_drying command for a request, refused outside the AMS limits. */
export declare function amsDryingCommand(request: AmsDryingRequest): Record<string, unknown>;
/** What `callTool` gives an embedding host: the tool's first text, its structured result and any pictures it returned. */
export interface EmbeddedToolResult {
    isError: boolean;
    text: string;
    structured: Record<string, any> | undefined;
    /** Image content items in order (a camera frame, a cover image), as base64 with their MIME type. */
    images: Array<{
        data: string;
        mimeType: string;
    }>;
}
export declare function embeddedToolResult(result: Record<string, unknown>): EmbeddedToolResult;
export declare class BambuPrinterMCPServer {
    private server;
    private bambu;
    private bambuNetwork;
    private readonly cad;
    private readonly blender;
    private readonly fusion;
    private readonly blenderSetup;
    private readonly fusionSetup;
    private stlManipulator;
    private readonly runtimeConfig;
    private httpRuntime?;
    private readonly extensions;
    private readonly hiddenTools;
    private readonly hiddenPrompts;
    private readonly hiddenResources;
    private readonly instructions;
    private shuttingDown;
    private shutdownExitCode;
    private readonly confirmationTimeoutMs;
    constructor(options?: ServerOptions);
    /**
     * The print queue reaches printers only through this server's own tools, as
     * any client does, so a queued print passes the same inspection and fresh
     * printer checks as print_3mf. This client declares no elicitation: a step
     * that needs a person's confirmation fails instead of being answered here.
     */
    private internalClient;
    callTool(name: string, args: Record<string, unknown>, timeoutMs?: number, signal?: AbortSignal): Promise<EmbeddedToolResult>;
    readTool(name: string, args: Record<string, unknown>): Promise<Record<string, any>>;
    /** The printers this server controls, by name, serial and model. */
    printers(): Array<{
        name: string;
        serial: string;
        model: string;
    }>;
    /**
     * Starts or stops AMS drying on a configured printer, for a host that embeds
     * this server and runs drying itself. Only this command is offered, within the
     * AMS limits the signed route enforces (45-65 °C, or 85 °C for an AMS HT; 1-24
     * hours); print starts, heating and resume stay behind their checked tools. It
     * goes over the route other controls use: signed controls when selected, the
     * native X2D route when installed, otherwise direct MQTT. Resolves once the
     * printer's broker accepted it.
     */
    sendAmsDrying(serial: string, request: AmsDryingRequest): Promise<void>;
    /** Protocol peers share this owner's printer, camera, CAD and bridge resources. */
    /** internal: the host's own in-process client, which also reaches the tools hidden from clients. */
    private createProtocolServer;
    /** The running Blender add-on's get_addon_status, read through this server's Blender bridge (undefined when it has none). */
    private blenderAddonHandshake;
    /**
     * The model for display-only counterpart tools: the argument, then the
     * configured model, then the serial prefix. Never a safety decision and
     * never elicited; print routes use resolveBambuModel and fresh identity.
     */
    private displayModel;
    /**
     * Resolve the Bambu printer model from args, env, or by asking the user via elicitation.
     * This is critical for safety: the wrong model can cause physical damage to the printer.
     */
    private resolveBambuModel;
    private bridgeOptionsFromArgs;
    private resolveExecutableSelectorArg;
    private resolveSlicerConfigFromArgs;
    private ensurePrintableThreeMFPath;
    private resolveAmsPrintSettings;
    private print3mfViaBambuNetwork;
    private handoff3mfViaBambuConnect;
    private print3mfViaBambuNative;
    private uploadFileViaSignedInternal;
    private uploadFileViaBambuNative;
    /**
     * The filaments the configured printer can feed itself, for a multi-colour slice (src/slicer/filament-feed.ts):
     * its AMS trays and external spools from a fresh report, or unknown without one. Only reads status.
     */
    private printerFeed;
    private getResolvedPrinterFilamentInventory;
    /**
     * `sliceArgs`: the slice_stl arguments a client would send with this file (slicer_profile, template_name,
     * template_3mf_path, layer_height, wall_loops, sparse_infill_density, quality, strength). `requestedTemplatePath`:
     * their template, resolved. own_process says whether that slice prints the process the 3MF carries, unchanged.
     */
    private inspectSliceSettings;
    private resolveCollarCharmPrepared3MF;
    private preflightCollarCharmPolicy;
    private listTemplateRegistry;
    private resolveTemplatePath;
    private saveTemplate;
    /** The FDM design guidance as MCP prompts: the client decides when to attach each one. */
    setupPromptHandlers(server: Server, internal?: boolean): void;
    setupResourceHandlers(server: Server, internal?: boolean): void;
    setupToolHandlers(server: Server, internal?: boolean): void;
    /** counterpart_diagnostics: this server's own redacted bundle (src/counterpart/diagnostics.ts). Sends nothing to a printer. */
    private diagnostics;
    startStdio(): Promise<void>;
    shutdown(exitCode?: number): Promise<void>;
    startHttp(): Promise<void>;
    run(): Promise<void>;
}

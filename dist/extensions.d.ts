import type { Tool } from "@modelcontextprotocol/sdk/types.js";
/**
 * Adds tools and background work to a BambuPrinterMCPServer that a host embeds,
 * such as a print queue or a home-automation link. An extension reaches the
 * printers only through the server's public methods (callTool, readTool,
 * printers, sendPrintCommand), so its calls pass the same checks as any client's.
 */
export interface ServerExtension {
    /** The tools it adds to the server's list. Names must not clash with the server's own. */
    tools(): Tool[];
    /**
     * Runs one of its tools and returns the structured result. A thrown error becomes
     * the tool's error result, with the error's message as the text.
     */
    handle(name: string, args: Record<string, unknown>, context: {
        signal: AbortSignal;
    }): Promise<Record<string, unknown>>;
    /** True when its tools name printers, so the account's printer list is refreshed first. */
    readonly usesPrinters?: boolean;
    /** Starts background work once the server is listening. */
    start?(): void;
    /** Stops background work before the server shuts down. */
    stop?(): void;
}
export interface ServerOptions {
    extensions?: ServerExtension[];
}

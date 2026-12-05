import type { Tool } from "@modelcontextprotocol/sdk/types.js";
/**
 * Adds tools and background work to a BambuPrinterMCPServer that a host embeds,
 * such as a print queue or a home-automation link. An extension reaches the
 * printers only through the server's public methods (callTool, readTool,
 * printers, sendAmsDrying), so its calls pass the same checks as any client's.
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
    /**
     * Tools and prompts a host embedding this server keeps off its MCP endpoint, because
     * another of its services offers that job. They stay out of tools/list and prompts/list
     * and are refused when a client calls them; the host itself still reaches them
     * through callTool and readTool.
     */
    hiddenTools?: string[];
    hiddenPrompts?: string[];
    /** Resource URIs kept off the endpoint the same way; a hidden bambu://workflow/<topic> guide also leaves get_agent_guide. */
    hiddenResources?: string[];
    /** Replaces the server's instructions to clients, for a host that offers a narrower set of tools. */
    instructions?: string;
}

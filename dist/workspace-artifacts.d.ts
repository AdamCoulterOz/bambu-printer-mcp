import { type Tool } from '@modelcontextprotocol/sdk/types.js';
import type { IncomingMessage, ServerResponse } from 'node:http';
/** A deliberately small, stable error surface: never include URLs or OS error text. */
export declare class WorkspaceArtifactError extends Error {
    code: string;
    next_action: string;
    constructor(code: string, message: string, next_action: string);
}
export declare const workspaceArtifactTools: Tool[];
/** The public route is fixed by deployment configuration, never by Host input. */
export declare function workspaceArtifactUploadPath(): string | undefined;
/** The lab-app upload this server registers (app.yaml `uploads`) and where lab-app calls back. */
export declare const LABAPP_UPLOAD = "model";
export declare const LABAPP_UPLOAD_CALLBACK = "/hooks/model";
/**
 * lab-app's callback for a finished upload: it has saved the file in the
 * upload folder and names it with the workspace and upload IDs this server gave
 * when it asked for the link. Only a request carrying LABAPP_TOKEN is heard.
 * The bytes are checked against the reservation and copied into it; the caller
 * then publishes them with workspace_upload_finish. Any refusal makes lab-app
 * delete the file and keep the link usable until it expires.
 */
export declare function handleLabAppUploadCallback(req: IncomingMessage, res: ServerResponse): Promise<boolean>;
/**
 * Consume one opaque upload capability and stream raw bytes into its already
 * reserved private file. The capability is hashed in the ledger and removed
 * before reading the body, so it cannot be reused after a timeout or failure.
 */
export declare function handleWorkspaceArtifactUpload(req: IncomingMessage, res: ServerResponse): Promise<boolean>;
export declare function handleWorkspaceArtifactTool(name: string, args: unknown, options?: {
    signal?: AbortSignal;
    assertAuthority?: () => void | Promise<void>;
}): Promise<Record<string, unknown>>;

import type { DryingController } from "./controller.js";
export declare const DRYING_EVENT = "bambu_lab_ams_drying";
export declare const DRYING_COMMAND_EVENT = "bambu_lab_ams_drying_command";
export declare const dryingTools: {
    name: string;
    description: string;
    inputSchema: {
        type: string;
        additionalProperties: boolean;
        properties: {
            action: {
                type: string;
                enum: string[];
                description: string;
            };
            printer: {
                type: string;
                description: string;
            };
            ams_id: {
                type: string;
                minimum: number;
                maximum: number;
                description: string;
            };
            mode: {
                type: string;
                enum: string[];
                description: string;
            };
            setpoint_gm3: {
                type: string;
                minimum: 1;
                maximum: 15;
                description: string;
            };
            hysteresis_gm3: {
                type: string;
                minimum: 0.1;
                maximum: 3;
                description: string;
            };
            keep_dry_temp_c: {
                type: string;
                minimum: 45;
                maximum: 85;
                description: string;
            };
            keep_dry_max_hours: {
                type: string;
                minimum: 1;
                maximum: 12;
                description: string;
            };
        };
        required: string[];
    };
}[];
export declare const isDryingTool: (name: string) => name is "ams_drying";
export declare function handleDryingTool(controller: DryingController | undefined, args: Record<string, unknown>): Promise<Record<string, unknown>>;

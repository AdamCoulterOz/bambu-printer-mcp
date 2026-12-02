/**
 * The queue's link to Home Assistant, using Home Assistant's own API with a
 * long-lived access token. It sends phone notifications, publishes each
 * printer's queue as an event the Bambu Lab integration turns into entities,
 * and listens for the person's answer: a notification button or a command
 * event fired by the integration's buttons and services.
 *
 * An answer only asks the queue to carry on. It never starts a print by
 * itself: the queue still runs print_3mf's fresh printer checks. Every answer
 * names what it answers: a notification button carries the setup request's
 * token, and a command event carries the `revision` of the queue snapshot
 * Home Assistant was showing. One that names nothing current is refused.
 */
export declare const QUEUE_EVENT = "bambu_lab_print_queue";
export declare const QUEUE_COMMAND_EVENT = "bambu_lab_print_queue_command";
/** What checking a ticked task found, for the integration's to-do list. */
export declare const TASK_CHECK_EVENT = "bambu_lab_print_queue_task_check";
export interface HomeAssistantConfig {
    url: string;
    token: string;
    notify: string[];
}
export type QueueCommand = {
    source: "notification";
    action: "ready" | "use_loaded" | "pause";
    token: string;
} | {
    source: "event";
    action: string;
    serial: string;
    data: Record<string, unknown>;
};
export declare function homeAssistantConfig(env: NodeJS.ProcessEnv): HomeAssistantConfig | undefined;
export interface QueueNotification {
    title: string;
    message: string;
    /** Replaces the earlier notification with the same tag on the phone. */
    tag: string;
    /** Buttons, each bound to the request the person is being shown. */
    actions?: Array<{
        action: "ready" | "use_loaded" | "pause";
        title: string;
    }>;
    token?: string;
}
export declare function notificationAction(action: string, token: string): string;
export declare function parseNotificationAction(value: unknown): {
    action: "ready" | "use_loaded" | "pause";
    token: string;
} | undefined;
type Fetch = typeof fetch;
type SocketFactory = (url: string) => WebSocket;
export declare class HomeAssistantLink {
    private readonly config;
    private readonly onCommand;
    private readonly log;
    private readonly http;
    private readonly openSocket;
    /** Called each time the event subscription is (re)established, so state can be published again. */
    private readonly onConnected;
    private socket;
    private stopped;
    private retry;
    private attempts;
    private nextId;
    /** Other services' command events, such as AMS drying, sharing this connection. */
    private readonly handlers;
    constructor(config: HomeAssistantConfig, onCommand: (command: QueueCommand) => void, log?: (message: string) => void, http?: Fetch, openSocket?: SocketFactory | undefined, 
    /** Called each time the event subscription is (re)established, so state can be published again. */
    onConnected?: () => void);
    private post;
    /** Sends to every configured notify service; one failing phone does not stop the others. */
    notify(notification: QueueNotification): Promise<{
        sent: number;
        failed: number;
    }>;
    /** Publishes one printer's queue for the Home Assistant integration's entities. */
    publish(snapshot: Record<string, unknown>): Promise<boolean>;
    /** Fires any event, for another service sharing this link. Resolves false when it was not delivered. */
    fire(eventType: string, body: Record<string, unknown>, label?: string): Promise<boolean>;
    /** Also listens for this event type (call before listen). */
    on(eventType: string, handler: (data: Record<string, unknown>) => void): void;
    /** Keeps one event subscription open, reconnecting with a growing delay. */
    listen(): void;
    private receive;
    stop(): void;
}
export {};

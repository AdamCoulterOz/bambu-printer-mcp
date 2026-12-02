import fs from "node:fs";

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
export const QUEUE_EVENT = "bambu_lab_print_queue";
export const QUEUE_COMMAND_EVENT = "bambu_lab_print_queue_command";
/** What checking a ticked task found, for the integration's to-do list. */
export const TASK_CHECK_EVENT = "bambu_lab_print_queue_task_check";
const ACTION_PREFIX = "BAMBUQ_";

export interface HomeAssistantConfig { url: string; token: string; notify: string[] }

export type QueueCommand =
  | { source: "notification"; action: "ready" | "use_loaded" | "pause"; token: string }
  | { source: "event"; action: string; serial: string; data: Record<string, unknown> };

export function homeAssistantConfig(env: NodeJS.ProcessEnv): HomeAssistantConfig | undefined {
  const url = (env.BAMBU_QUEUE_HA_URL ?? "").trim().replace(/\/+$/, "");
  if (!url) return undefined;
  if (!/^https?:\/\//i.test(url)) throw new Error("BAMBU_QUEUE_HA_URL must be an http or https URL.");
  const file = (env.BAMBU_QUEUE_HA_TOKEN_FILE ?? "").trim();
  if (!file) throw new Error("BAMBU_QUEUE_HA_URL needs BAMBU_QUEUE_HA_TOKEN_FILE, a private file holding a Home Assistant long-lived access token.");
  const token = fs.readFileSync(file, "utf8").trim();
  if (!token) throw new Error("BAMBU_QUEUE_HA_TOKEN_FILE is empty.");
  const notify = (env.BAMBU_QUEUE_HA_NOTIFY ?? "").split(",").map(value => value.trim().replace(/^notify\./, "")).filter(Boolean);
  for (const service of notify) if (!/^[a-z0-9_]+$/.test(service)) throw new Error("BAMBU_QUEUE_HA_NOTIFY lists notify services such as mobile_app_my_phone, separated by commas.");
  return { url, token, notify };
}

export interface QueueNotification {
  title: string;
  message: string;
  /** Replaces the earlier notification with the same tag on the phone. */
  tag: string;
  /** Buttons, each bound to the request the person is being shown. */
  actions?: Array<{ action: "ready" | "use_loaded" | "pause"; title: string }>;
  token?: string;
}

export function notificationAction(action: string, token: string): string { return `${ACTION_PREFIX}${action.toUpperCase()}_${token}`; }

export function parseNotificationAction(value: unknown): { action: "ready" | "use_loaded" | "pause"; token: string } | undefined {
  const match = typeof value === "string" ? /^BAMBUQ_(READY|USE_LOADED|PAUSE)_([0-9a-f]{8,64})$/.exec(value) : null;
  return match ? { action: match[1].toLowerCase() as "ready" | "use_loaded" | "pause", token: match[2] } : undefined;
}

type Fetch = typeof fetch;
type SocketFactory = (url: string) => WebSocket;

export class HomeAssistantLink {
  private socket: WebSocket | undefined;
  private stopped = false;
  private retry: ReturnType<typeof setTimeout> | undefined;
  private attempts = 0;
  private nextId = 1;
  /** Other services' command events, such as AMS drying, sharing this connection. */
  private readonly handlers = new Map<string, (data: Record<string, unknown>) => void>();

  constructor(
    private readonly config: HomeAssistantConfig,
    private readonly onCommand: (command: QueueCommand) => void,
    private readonly log: (message: string) => void = message => console.error(message),
    private readonly http: Fetch = fetch,
    private readonly openSocket: SocketFactory | undefined = typeof WebSocket === "function" ? url => new WebSocket(url) : undefined,
    /** Called each time the event subscription is (re)established, so state can be published again. */
    private readonly onConnected: () => void = () => {},
  ) {}

  private async post(path: string, body: unknown): Promise<void> {
    const response = await this.http(`${this.config.url}${path}`, {
      method: "POST",
      headers: { Authorization: `Bearer ${this.config.token}`, "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok) throw new Error(`Home Assistant answered ${response.status} for ${path.replace(/\/[^/]*$/, "/…")}.`);
  }

  /** Sends to every configured notify service; one failing phone does not stop the others. */
  async notify(notification: QueueNotification): Promise<{ sent: number; failed: number }> {
    let sent = 0, failed = 0;
    const actions = notification.token ? (notification.actions ?? []).map(entry => ({ action: notificationAction(entry.action, notification.token!), title: entry.title })) : [];
    for (const service of this.config.notify) {
      try {
        await this.post(`/api/services/notify/${service}`, {
          title: notification.title, message: notification.message,
          data: { tag: notification.tag, group: "bambu-print-queue", ...(actions.length ? { actions } : {}) },
        });
        sent++;
      } catch (error) {
        failed++;
        this.log(`[Print queue] Notification through ${service} failed: ${error instanceof Error ? error.message : "unknown error"}`);
      }
    }
    return { sent, failed };
  }

  /** Publishes one printer's queue for the Home Assistant integration's entities. */
  async publish(snapshot: Record<string, unknown>): Promise<boolean> {
    try { await this.post(`/api/events/${QUEUE_EVENT}`, snapshot); return true; }
    catch (error) { this.log(`[Print queue] Publishing to Home Assistant failed: ${error instanceof Error ? error.message : "unknown error"}`); return false; }
  }

  /** Fires any event, for another service sharing this link. Resolves false when it was not delivered. */
  async fire(eventType: string, body: Record<string, unknown>, label = "Home Assistant"): Promise<boolean> {
    try { await this.post(`/api/events/${eventType}`, body); return true; }
    catch (error) { this.log(`[${label}] Publishing to Home Assistant failed: ${error instanceof Error ? error.message : "unknown error"}`); return false; }
  }

  /** Also listens for this event type (call before listen). */
  on(eventType: string, handler: (data: Record<string, unknown>) => void): void {
    if (!/^[a-z0-9_]+$/.test(eventType)) throw new Error("Event types are lower case words and underscores.");
    this.handlers.set(eventType, handler);
  }

  /** Keeps one event subscription open, reconnecting with a growing delay. */
  listen(): void {
    if (!this.openSocket) { this.log("[Print queue] This Node.js has no WebSocket; Home Assistant buttons cannot confirm. Use queue_confirm_ready instead."); return; }
    if (this.stopped) return;
    const socket = this.openSocket(`${this.config.url.replace(/^http/i, "ws")}/api/websocket`);
    this.socket = socket;
    const again = () => {
      if (this.stopped || this.socket !== socket) return;
      this.socket = undefined;
      const delay = Math.min(60_000, 2_000 * 2 ** Math.min(this.attempts++, 5));
      this.retry = setTimeout(() => this.listen(), delay);
      this.retry.unref?.();
    };
    socket.addEventListener("close", again);
    socket.addEventListener("error", () => { try { socket.close(); } catch { /* already closed */ } });
    socket.addEventListener("message", event => {
      let message: any;
      try { message = JSON.parse(String((event as MessageEvent).data)); } catch { return; }
      if (message?.type === "auth_required") socket.send(JSON.stringify({ type: "auth", access_token: this.config.token }));
      else if (message?.type === "auth_invalid") { this.log("[Print queue] Home Assistant rejected the access token."); this.stopped = true; socket.close(); }
      else if (message?.type === "auth_ok") {
        this.attempts = 0;
        for (const event_type of ["mobile_app_notification_action", QUEUE_COMMAND_EVENT, ...this.handlers.keys()]) socket.send(JSON.stringify({ id: this.nextId++, type: "subscribe_events", event_type }));
        this.onConnected();
      } else if (message?.type === "event") this.receive(message.event);
    });
  }

  private receive(event: any): void {
    const data = event?.data && typeof event.data === "object" ? event.data as Record<string, unknown> : {};
    if (event?.event_type === "mobile_app_notification_action") {
      const parsed = parseNotificationAction(data.action);
      if (parsed) this.onCommand({ source: "notification", ...parsed });
    } else if (event?.event_type === QUEUE_COMMAND_EVENT && typeof data.serial === "string" && typeof data.action === "string") {
      this.onCommand({ source: "event", action: data.action, serial: data.serial.toUpperCase(), data });
    } else if (typeof event?.event_type === "string") {
      this.handlers.get(event.event_type)?.(data);
    }
  }

  stop(): void {
    this.stopped = true;
    if (this.retry) clearTimeout(this.retry);
    try { this.socket?.close(); } catch { /* already closed */ }
  }
}

import { z } from "zod";
import { secret, version, carrier } from "../../client/schemas";
import { project } from "../../client/projection";

const text = z.string().max(4096);
export const settingsSchema = z.object({
  reminderDays: z.number().int().min(0).max(3650).default(14),
  location: z.enum(["panel", "sidebar", "external"]).default("panel"),
});
export const requestSchema = z.object({
  ok: z.boolean(), request_id: z.string().min(1).max(128), version: text.optional(), error_class: text.optional(),
  healthcheck: z.object({ status: text, checked_at: z.iso.datetime({ offset: true }).nullable().optional() }).optional(),
  approval: z.object({ id: text, status: z.enum(["requested", "approved", "rejected", "expired"]), url: text.optional() }).optional(),
});
export const requestsSchema = z.object({ items: z.array(requestSchema) });
export const itemSchema = secret.extend({ versions: z.array(version), carriers: z.array(carrier) });
export const inventorySchema = z.object({
  items: z.array(itemSchema), requests: z.array(requestSchema), settings: settingsSchema,
  requestsAvailable: z.boolean().default(true), consoleOrigin: z.string().nullable().default(null),
});
export const inventoryContract = {
  inventory: { input: z.object({}).strict(), output: z.union([z.object({ status: z.literal("disconnected") }), inventorySchema]) },
  inventoryViewSettings: { input: z.object({}).strict(), output: settingsSchema },
};
export type Inventory = z.infer<typeof inventorySchema>;
export type Item = z.infer<typeof itemSchema>;
export type Settings = z.infer<typeof settingsSchema>;
export const projectInventory = (input: unknown): Inventory => project(inventorySchema, input);

export function consoleOrigin(input: unknown): string | null {
  try {
    if (typeof input !== "string") return null;
    const u = new URL(input);
    if (u.protocol !== "https:" || u.username || u.password || u.pathname !== "/" || u.search || u.hash) return null;
    return u.origin;
  } catch { return null; }
}
export function approvalUrl(input: unknown, origin: string | null): string | null {
  try {
    if (typeof input !== "string" || !origin) return null;
    const u = new URL(input);
    if (u.origin !== consoleOrigin(origin) || u.username || u.password || u.search || u.hash ||
      !/^\/console\/approvals\/[a-zA-Z0-9-]+$/.test(u.pathname)) return null;
    return u.href;
  } catch { return null; }
}
export function safeInventory(input: unknown): Inventory {
  const data = projectInventory(input);
  const origin = consoleOrigin(data.consoleOrigin);
  return { ...data, consoleOrigin: origin, requests: data.requests.map(request => {
    if (!request.approval) return request;
    const { url: inputUrl, ...approval } = request.approval;
    const url = approvalUrl(inputUrl, origin);
    return { ...request, approval: { ...approval, ...(url ? { url } : {}) } };
  }) };
}
export function expiry(item: Item, now: number, days: number): "expired" | "due" | "current" | "unset" {
  const deadlines = [item.expires_at, item.rotation_due_at].filter((t): t is string => !!t).map(Date.parse);
  const deadline = deadlines.length ? Math.min(...deadlines) : Infinity;
  if (deadline <= now) return "expired";
  if (deadline <= now + days * 86_400_000) return "due";
  return Number.isFinite(deadline) ? "current" : "unset";
}
export function badge(data: Inventory, now: number): number {
  return data.requests.filter(r => r.approval?.status === "requested").length +
    data.items.filter(s => expiry(s, now, 0) === "expired").length;
}
export function filterItems(items: Item[], search: string, klass: string, host: string, rotation = false): Item[] {
  const query = search.trim().toLocaleLowerCase();
  return items.filter(s => (!klass || s.class === klass) && (!host || s.carriers.some(c => c.host === host)) &&
    (!rotation || !!s.expires_at || !!s.rotation_due_at || s.carriers.some(c => c.fingerprint_match === false)) &&
    (!query || [s.name, s.description, ...s.carriers.map(c => c.host)].some(t => t?.toLocaleLowerCase().includes(query))))
    .sort((a, b) => {
      const due = (s: Item) => Math.min(...[s.expires_at, s.rotation_due_at].filter(Boolean).map(t => Date.parse(t!)), Infinity);
      return due(a) - due(b) || a.name.localeCompare(b.name) || a.id.localeCompare(b.id);
    });
}

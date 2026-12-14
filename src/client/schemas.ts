import { z } from "zod";

const text = z.string().max(4096);
const id = z.string().min(1).max(128);
const time = z.iso.datetime({ offset: true }).nullable();
const health = z.object({ status: text, checked_at: time.optional() });
export const secret = z.object({
  id, name: text, scope: text.optional(), class: text.optional(), type: text.optional(),
  description: text.optional(), current_version: text.optional(),
  store: z.object({ id, name: text, provider: text }).optional(),
  created_at: time.optional(), updated_at: time.optional(), expires_at: time.optional(),
  rotate_every: z.number().positive().nullable().optional(), rotation_due_at: time.optional(),
});
export const version = z.object({ version: text, created_at: time.optional(),
  created_by: text.optional(), status: z.enum(["current", "previous", "disabled", "erased"]) });
export const carrier = z.object({ id, secret_id: id, host: text, runner_id: id.optional(),
  target: z.object({ kind: text, path: text }),
  consumer: text.optional(), healthcheck: text.optional(), status: text,
  last_verified_at: time.optional(), fingerprint_match: z.boolean().optional() });
export const runner = z.object({ id, name: text, host: text,
  labels: z.object({ environment: text.nullable().optional(), platform: text.nullable().optional() }).nullable().optional(),
  status: z.enum(["online", "offline", "revoked"]), last_seen_at: time.optional() });
// Console URLs are checked against configured origin by the consuming browser adapter.
export const operation = z.object({ ok: z.boolean(), request_id: id,
  version: text.optional(), error_class: text.optional(), healthcheck: health.optional(),
  approval: z.object({ id, status: text }).optional() });
export const scaffold = z.object({ status: z.literal("scaffold"), modules: z.array(z.enum([
  "connection", "inventory", "delivery", "tools", "thread",
])) });
export const schemas = { secret, version, carrier, runner, operation, scaffold };
export type Secret = z.infer<typeof secret>;
export type Runner = z.infer<typeof runner>;
export type Operation = z.infer<typeof operation>;
export { project, KeepError } from "./projection";

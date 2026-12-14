import { z } from "zod";
import { deliveryKind as kind, id, name, ownershipShape, path, readKind } from "../../client/delivery-schemas";
export { kind, id, path };
export const requestInput = z.object({ name, target_kind: kind, path,
  reason: z.string().trim().min(1).max(1024).refine(s => !/[\x00-\x1f\x7f]/.test(s)),
}).strict();
export const nameInput = z.object({ name }).strict();
export const statusInput = z.object({ request_id: id }).strict();
export const listInput = z.object({ filter: z.string().max(256).optional() }).strict();
export const errorClass = z.enum(["policy_denied", "permission_denied",
  "signature_invalid", "wrong_runner", "job_expired", "job_replayed", "job_invalid", "rate_limited",
  "value_unavailable", "fingerprint_mismatch", "version_mismatch", "target_write_failed",
  "healthcheck_failed", "provider_failed", "internal"]);
const time = z.iso.datetime({ offset: true }).nullable();
export const approval = z.object({ id, status: z.enum(["requested", "approved", "rejected", "expired"]),
  url: z.string().url().max(4096) });
export const result = z.object({ ok: z.boolean(), request_id: id, version: z.string().max(128).optional(),
  error_class: errorClass.optional(), approval: approval.omit({ url: true }).optional() });
export const wireResult = result.extend({ approval: approval.optional() });
export const carrier = z.object({ id, runner_id: id.optional(), host: z.string().max(256),
  target: z.object({ kind: readKind, path }),
  status: z.enum(["registered", "discovered", "stale", "orphaned", "unknown"]),
  last_verified_at: time.optional(), fingerprint_match: z.boolean().optional() });
export const verification = result.extend({ carriers: z.array(carrier.extend({
  status: z.enum(["pending", "match", "mismatch", "unreachable", "failed"]),
  error_class: errorClass.optional(),
})).max(100) });
export const metadata = z.object({ id, name, description: z.string().max(4096).optional(),
  class: z.string().min(1).max(128).optional(), type: z.string().max(128).optional(),
  current_version: z.string().max(128).optional(), updated_at: time.optional(),
  expires_at: time.optional(), rotate_every: z.number().int().min(1).max(2147483647).nullable().optional(),
  rotation_due_at: time.optional() });
export const inventory = z.object({ items: z.array(metadata).max(1000) });
export const secretStatus = metadata.extend({ carriers: z.array(carrier).max(100) });
export const binding = z.object({ threadId: id, hostId: id, runnerId: id });
export const identity = z.object(ownershipShape);
export const field = z.object({ field: z.string().optional() });
export const scope = z.object({ orgId: id, connectionId: id, revision: id, threadId: id, hostId: id, runnerId: id });
export const ledgerEntry = z.object({ requestId: id, operation: z.enum(["delivery", "verify"]),
  secret: metadata.pick({ id: true, name: true, class: true }), target: z.object({ kind, path }).optional(),
  state: z.enum(["submitting", "submitted", "failed"]) });
export const reserveEntry = ledgerEntry.extend({ state: z.literal("submitting") });
export const ledgerListInput = z.object({ threadId: id }).strict();
export const ledgerGetInput = ledgerListInput.extend({ requestId: id }).strict();

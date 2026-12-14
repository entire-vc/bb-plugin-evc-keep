import { z } from "zod";

export const id = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/);
export const name = z.string().min(1).max(256).refine(s => !/[\x00-\x1f\x7f]/.test(s));
export const readKind = z.enum(["env-file", "file", "launchd-env", "systemd-credential", "mcp-config", "hermes-config", "yaml-scalar"]);
export const deliveryKind = z.enum(["env-file", "mcp-config", "file", "yaml-scalar"]);
export const path = z.string().min(2).max(4096).refine(s => s.startsWith("/") &&
  !s.startsWith("//") && !/[\x00-\x1f\x7f]/.test(s) && !s.split("/").some(p => p === "." || p === ".."));
const time = z.iso.datetime({ offset: true }).nullable();
const errorClass = z.enum(["policy_denied", "permission_denied", "signature_invalid", "wrong_runner", "job_expired",
  "job_replayed", "job_invalid", "rate_limited", "value_unavailable", "fingerprint_mismatch",
  "version_mismatch", "target_write_failed", "healthcheck_failed", "provider_failed", "internal"]);
export const metadata = z.object({ id, name: z.string().min(1).max(256),
  description: z.string().max(4096).optional(), class: z.string().min(1).max(128).optional(),
  type: z.string().max(128).optional(), current_version: z.string().max(128).optional(),
  updated_at: time.optional(), expires_at: time.optional(),
  rotate_every: z.number().int().min(1).max(2147483647).nullable().optional(), rotation_due_at: time.optional() });
export const carrier = z.object({ id, runner_id: id.optional(), host: z.string().max(256),
  target: z.object({ kind: readKind, path }),
  status: z.enum(["registered", "discovered", "stale", "orphaned", "unknown"]),
  last_verified_at: time.optional(), fingerprint_match: z.boolean().optional() });
export const approval = z.object({ id, status: z.enum(["requested", "approved", "rejected", "expired"]),
  url: z.string().url().max(4096) });
export const result = z.object({ ok: z.boolean(), request_id: id, version: z.string().max(128).optional(),
  error_class: errorClass.optional(), approval: approval.optional() });
export const deploymentDenied = z.object({
  error_class: z.literal("permission_denied"),
  message: z.enum(["deployment approval rejected", "deployment approval expired"]),
  request_id: id,
});
export const verification = result.omit({ approval: true }).extend({ carriers: z.array(carrier.extend({
  status: z.enum(["pending", "match", "mismatch", "unreachable", "failed"]),
  error_class: errorClass.optional(),
})).max(100) });
export const ownershipShape = {
  uid: z.number().int().min(0).max(2147483647),
  gid: z.number().int().min(0).max(2147483647),
};
export const envField = z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,127}$/);
export const mcpField = z.string().max(256).regex(/^[A-Za-z0-9_-]+(\.[A-Za-z0-9_-]+){0,15}$/);
// Match runnerproto's exact mapping keys and optional named list selectors.
export const yamlField = z.string().max(256).regex(
  /^[A-Za-z0-9_-]+(\[[A-Za-z0-9_-]+=[A-Za-z0-9_.-]{1,64}\])?(\.[A-Za-z0-9_-]+(\[[A-Za-z0-9_-]+=[A-Za-z0-9_.-]{1,64}\])?){0,15}$/,
);
const targetShape = { path, ...ownershipShape, mode: z.literal("0600") };
export const target = z.discriminatedUnion("kind", [
  z.strictObject({ ...targetShape, kind: z.literal("env-file"), field: envField }),
  z.strictObject({ ...targetShape, kind: z.literal("mcp-config"), field: mcpField }),
  z.strictObject({ ...targetShape, kind: z.literal("file") }),
  z.strictObject({ ...targetShape, kind: z.literal("yaml-scalar"), field: yamlField }),
]);
export const deliveryInput = z.object({ secret: name, request_id: id, runner_id: id, target }).strict();
export const verifyInput = z.object({ request_id: id }).strict();

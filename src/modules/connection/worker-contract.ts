// Worker-only HTTP contracts. The app imports only ./contracts.
import { z } from "zod";
import { connectionStatus, scope } from "./contracts";
export const startResponse = z.object({ device_code: z.string().min(1).max(4096),
  user_code: connectionStatus.shape.user_code.unwrap(), verification_uri: z.string(), verification_uri_complete: z.string(),
  expires_in: z.literal(600), interval: z.literal(5) });
export const approved = z.object({ status: z.literal("approved"),
  token: z.string().regex(/^keep_a_[a-z2-7]{52}$/), org_id: z.uuid(), scope,
  profile: z.literal("bb-plugin"), expires_at: z.iso.datetime({ offset: true }) });
const serverBinding = { connection_id: z.uuid().optional(), revision: z.uuid().optional() };
const launchApproval = approved.extend(serverBinding)
  .refine(value => Boolean(value.connection_id) === Boolean(value.revision));
// Legacy records have a local connectionId. It is never a Keep binding.
export const storedConnection = approved.extend({ ...serverBinding, connectionId: z.uuid().optional() });
export const pollResponse = z.union([launchApproval, z.object({
  status: z.enum(["authorization_pending", "slow_down", "expired_token", "access_denied"]),
})]);

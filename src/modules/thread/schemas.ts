import { z } from "zod";
import { secret, operation } from "../../client/schemas";
import { deliveryKind } from "../../client/delivery-schemas";

const ledgerTarget = z.object({ kind: deliveryKind, path: z.string().min(1).max(4096) });

// Approval URLs enter the UI only after a separate configured-origin check.
export const requestCard = operation.extend({
  secret: secret.pick({ id: true, name: true, class: true }),
  host: z.string().min(1).max(4096),
  target: ledgerTarget.optional(),
});
export type RequestCard = z.infer<typeof requestCard>;

const id = z.string().min(1).max(128);
export const ledgerEntry = z.object({
  requestId: id, operation: z.enum(["delivery", "verify"]),
  secret: z.object({ id, name: z.string().max(4096), class: z.string().min(1).max(128).optional() }),
  target: ledgerTarget.optional(),
  state: z.enum(["submitting", "submitted", "failed"]),
});
export const threadView = z.object({ threadId: id, hostId: id, runnerId: id,
  items: z.array(ledgerEntry).max(100) });
export type LedgerEntry = z.infer<typeof ledgerEntry>;
export type ThreadView = z.infer<typeof threadView>;

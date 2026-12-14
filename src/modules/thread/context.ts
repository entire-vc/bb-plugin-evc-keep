import { z } from "zod";
import { checkedOrigin } from "../connection/contracts";

const threadId = z.string().min(1).max(128);
const unavailable = z.object({ threadId }).strict();
const machineSecret = z.object({ id: z.string().min(1).max(128), name: z.string().max(4096),
  class: z.string().max(4096).optional(), path: z.string().max(4096), status: z.string().max(4096) });
const machine = z.object({ threadId, hostId: z.string().min(1).max(128),
  origin: z.string(), connectionId: z.uuid(),
  runner: z.object({ id: z.uuid(), status: z.enum(["online", "offline"]) }).nullable(),
  secrets: z.array(machineSecret).nullable(),
});
export const threadContext = {
  input: unavailable,
  output: z.union([unavailable, machine]),
};
export type ThreadContext = z.infer<typeof threadContext.output>;

export function keepConsoleLinks(context: z.infer<typeof machine>, configuredOrigin?: string) {
  const origin = checkedOrigin(context.origin);
  if (origin !== context.origin || (configuredOrigin !== undefined && checkedOrigin(configuredOrigin) !== origin))
    throw new Error("configuration");
  const query = new URLSearchParams({ host_id: context.hostId });
  return { mapping: `${origin}/console/connections/${context.connectionId}/mappings?${query}`,
    approvals: `${origin}/console/approvals` };
}

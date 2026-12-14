import { z } from "zod";
import { KeepError, project } from "../../client/projection";
import { snapshot, unchanged, sameScope, type HostInvocation } from "../mapping/contracts";
import { ledgerEntry, threadView, type LedgerEntry } from "./schemas";
import { ThreadActions, type ThreadActionPorts } from "./actions";

export interface ThreadDeliveryLedger {
  list(invocation: HostInvocation, input: { threadId: string }, signal?: AbortSignal): Promise<{ items: LedgerEntry[] }>;
  get(invocation: HostInvocation, input: { threadId: string; requestId: string }, signal?: AbortSignal): Promise<LedgerEntry>;
}
export function approvalUrl(raw: string, origin: string, approvalId: string) {
  try {
    const base = new URL(origin), url = new URL(raw);
    if (base.protocol !== "https:" || origin !== base.origin || base.username || base.password ||
      url.origin !== origin || url.username || url.password || url.search || url.hash ||
      url.pathname !== `/console/approvals/${encodeURIComponent(approvalId)}` || !approvalId)
      throw new Error();
    return url.href;
  } catch { throw new KeepError("invalid_response"); }
}
export class ThreadWorker {
  constructor(private readonly ports: ThreadActionPorts) {}
  async request(invocation: HostInvocation, input: unknown, signal?: AbortSignal) {
    return (await new ThreadActions(this.ports).run(invocation, input, "status", signal))!;
  }
  async openApproval(invocation: HostInvocation, input: unknown, signal?: AbortSignal) {
    await new ThreadActions(this.ports).run(invocation, input, "approval", signal);
  }
  async read(invocation: HostInvocation, input: unknown, signal?: AbortSignal) {
    const { authority, ledger, runners, connection } = this.ports;
    if (!authority || !ledger || !runners || !connection?.current) throw new KeepError("configuration");
    try {
      const { threadId } = project(z.object({ threadId: z.string().min(1).max(128) }).strict(), input);
      return await authority.withRead(invocation, threadId, async scope => {
        const current = await snapshot(connection, signal);
        const machine = await runners.resolve({ threadId, signal });
        sameScope({ orgId: current.orgId, connectionId: current.connectionId, revision: current.revision,
          threadId, hostId: machine.hostId, runnerId: machine.runnerId }, scope);
        const result = project(z.object({ items: z.array(ledgerEntry).max(100) }), await ledger.list(invocation, { threadId }, signal));
        sameScope(machine, await runners.resolve({ threadId, signal }));
        await unchanged(connection, current, signal);
        signal?.throwIfAborted();
        return project(threadView, { threadId, hostId: machine.hostId, runnerId: machine.runnerId, items: result.items });
      });
    } catch { throw new KeepError("request_failed"); }
  }
}

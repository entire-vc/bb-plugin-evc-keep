import { z } from "zod";
import type { RunnerResolver } from "../../module";
import { operation } from "../../client/schemas";
import { KeepError, project } from "../../client/projection";
import { snapshot, sameScope, unchanged, type SnapshotProvider, type HostInvocation, type ThreadReadAuthority } from "../mapping/contracts";
import { ledgerEntry, requestCard } from "./schemas";
import { approvalUrl, type ThreadDeliveryLedger } from "./worker";

// Structural consumer ports match the delivery owner's poll/openApproval methods.
// Only a supported host binding may supply invocation and native browser access.
export interface ThreadDeliveryActions {
  poll(input: { request_id: string }, ctx: { threadId: string; signal?: AbortSignal }): Promise<unknown>;
  openApproval(input: { request_id: string }, ctx: { threadId: string; signal?: AbortSignal },
    openExternal: (url: string) => Promise<void>): Promise<unknown>;
}
export interface ThreadActionPorts {
  connection?: SnapshotProvider; runners?: RunnerResolver; ledger?: ThreadDeliveryLedger; authority?: ThreadReadAuthority;
  delivery?: ThreadDeliveryActions;
  browser?: { open(input: { url: string; target: "external" }, signal?: AbortSignal): Promise<void> };
}
const id = z.string().min(1).max(128);
const selector = z.object({ threadId: id, requestId: id }).strict();
export class ThreadActions {
  constructor(private readonly ports: ThreadActionPorts) {}
  async run(invocation: HostInvocation, input: unknown, kind: "status" | "approval", signal?: AbortSignal) {
    const { connection, runners, ledger, authority, delivery, browser } = this.ports;
    if (!connection?.current || !runners || !ledger || !authority || !delivery || (kind === "approval" && !browser))
      throw new KeepError("configuration");
    try {
      const { threadId, requestId } = project(kind === "approval" ? selector.extend({ target: z.literal("external") }) : selector, input);
      return await authority.withRead(invocation, threadId, async scope => {
        const current = await snapshot(connection, signal), machine = await runners.resolve({ threadId, signal });
        sameScope({ orgId: current.orgId, connectionId: current.connectionId, revision: current.revision,
          threadId, hostId: machine.hostId, runnerId: machine.runnerId }, scope);
        const row = project(ledgerEntry, await ledger.get(invocation, { threadId, requestId }, signal));
        if (row.requestId !== requestId) throw new Error();
        const fresh = async () => {
          await authority.withRead(invocation, threadId, async latest => { sameScope(scope, latest); });
          sameScope(machine, await runners.resolve({ threadId, signal }));
          await unchanged(connection, current, signal);
          signal?.throwIfAborted();
        };
        await fresh();
        const args = { request_id: requestId }, ctx = { threadId, signal };
        if (kind === "status") {
          const result = project(operation, await delivery.poll(args, ctx));
          if (result.request_id !== requestId) throw new Error();
          await fresh();
          return project(requestCard, { ...result, secret: row.secret, host: machine.hostId, target: row.target });
        }
        if (row.operation !== "delivery") throw new Error();
        await delivery.openApproval(args, ctx, async raw => {
          const url = new URL(raw), approvalId = decodeURIComponent(url.pathname.split("/").at(-1)!);
          const checked = approvalUrl(raw, current.origin, approvalId);
          await fresh();
          await browser!.open({ url: checked, target: "external" }, signal);
        });
      });
    } catch { throw new KeepError("request_failed"); }
  }
}

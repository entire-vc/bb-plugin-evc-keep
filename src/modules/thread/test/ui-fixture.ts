import { fixture } from "../../mapping/test/fixture";
import { resolveMachine } from "../../mapping/worker";
import { snapshot, type ThreadReadAuthority } from "../../mapping/contracts";
import { ThreadWorker, type ThreadDeliveryLedger } from "../worker";
import type { ThreadUiApi } from "../ui";

export async function uiFixture(mapped = true) {
  const f = fixture(), opened: unknown[] = [];
  if (mapped) for (const id of ["a", "b"])
    await f.worker.write(f.invocation, { threadId: `thread-${id}`, runnerId: `runner-${id}` });
  // Mock the future external human authority.
  const authority: ThreadReadAuthority = { async withRead(invocation, threadId, read) {
    if (invocation !== f.invocation) throw new Error("forbidden");
    const current = await snapshot(f.connection), machine = await f.worker.resolve({ threadId });
    return read({ orgId: current.orgId, connectionId: current.connectionId, revision: current.revision, ...machine });
  } };
  // mock: delivery owner's external ledger port.
  const ledger: ThreadDeliveryLedger = { async list(_, { threadId }) {
    return { items: [{ requestId: `request-${threadId}`, operation: "delivery", state: "submitted",
      secret: { id: "secret-a", name: `Database ${threadId}`, class: "prod" }, target: { kind: "env-file", path: "/app/runtime.env" } }] };
  }, async get() { throw new Error("not used"); } };
  const worker = new ThreadWorker({ connection: f.connection, runners: f.worker, ledger, authority });
  // mock: supported host UI transport, unavailable in the installed SDK.
  const api: ThreadUiApi = {
    async mapping({ threadId }, signal) {
      const machine = await resolveMachine(f.bb, threadId, signal), current = await snapshot(f.connection, signal);
      let runnerId: string | undefined;
      try { runnerId = (await f.worker.resolve({ threadId, signal })).runnerId; } catch { /* unmapped */ }
      return { ...machine, runnerId, inventory: (await current.client.runners(current.orgId, signal)).items, canWrite: f.state.admin };
    },
    read: (input, signal) => worker.read(f.invocation, input, signal),
    map: (input, signal) => f.worker.write(f.invocation, input, signal),
    async request({ threadId, requestId }) {
      return { ok: true, request_id: requestId, host: (await resolveMachine(f.bb, threadId)).hostId,
        secret: { id: "secret-a", name: `Database ${threadId}`, class: "prod" }, target: { kind: "env-file", path: "/app/runtime.env" },
        approval: { id: "approval-a", status: "requested" } };
    },
    async openApproval(input) { opened.push(input); },
  };
  return { ...f, api, opened };
}

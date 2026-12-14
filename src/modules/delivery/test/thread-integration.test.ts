import { expect, test } from "vitest";
import { fixture as mappingFixture } from "../../mapping/test/fixture";
import { ThreadWorker } from "../../thread/worker";
import type { ThreadReadAuthority } from "../../mapping/contracts";
import { fixture, input, denied } from "./fixture";

async function integrated() {
  const m = mappingFixture();
  for (const suffix of ["a", "b"])
    await m.worker.write(m.invocation, { threadId: `thread-${suffix}`, runnerId: `runner-${suffix}` });
  const f = await fixture(m);
  const handles = new Map<object, string>([[{}, "thread-a"], [{}, "thread-b"]]);
  // mock: future external host principal/permission issuer; not runtime authority evidence.
  const authority: ThreadReadAuthority = { async withRead(handle, threadId, read) {
    if (handles.get(handle) !== threadId) throw new Error("forbidden");
    return read({ orgId: m.state.orgId, connectionId: m.state.connectionId, revision: m.state.revision,
      threadId, hostId: threadId === "thread-b" ? "machine-b" : m.state.hostId,
      runnerId: threadId === "thread-b" ? "runner-b" : "runner-a" });
  } };
  // Use the production server setup so the shared ledger and workers are wired together.
  const { setup } = await import("../server");
  const { SdkAdapter } = await import("../../../sdk");
  const services = {
    runners: m.worker, deliveryConnection: { current: async () => ({ api: f.api,
      orgId: m.state.orgId, connectionId: m.state.connectionId, revision: m.state.revision, origin: m.state.origin }) },
    // mock: external server-admin ownership and destination providers.
    deliveryIdentity: { resolve: async () => ({ uid: 1000, gid: 1000 }) },
    deliveryField: { resolve: async () => ({ field: "CONFIG_TOKEN" }) },
    deliveryThreadAuthority: authority,
  } satisfies import("../../../module").SharedServices;
  const shared: import("../../../module").SharedServices = services;
  setup({ host: m.bb, adapter: new SdkAdapter(m.bb), services: shared, client: () => m.client });
  const thread = new ThreadWorker({ connection: m.connection, runners: m.worker,
    ledger: shared.deliveryLedger, authority });
  const [a, b] = [...handles.keys()];
  return { ...f, worker: shared.delivery!, ledger: shared.deliveryLedger!, shared, m, thread, handles, a, b };
}

test("delivery SQLite ledger and thread read isolate both threads with a Keep mapping fixture", async () => {
  const f = await integrated();
  const ctx = { threadId: "thread-a" };
  try {
    f.state.url = "https://keep.invalid/console/approvals/approval-a";
    for (const form of f.c.forms) {
      f.state.form = form;
      const request = await f.worker.request(input, ctx);
      expect(request.approval?.status).toBe("requested");
      const view = await f.thread.read(f.a, ctx);
      expect(view.runnerId).toBe("runner-a");
      expect(view.items.some(row => row.requestId === request.request_id && row.state === "submitted")).toBe(true);
      expect((await f.thread.read(f.b, { threadId: "thread-b" })).items).toEqual([]);
      await denied(f.worker.poll({ request_id: request.request_id }, { threadId: "thread-b" }));
      await denied(f.thread.read(f.b, ctx));
      await denied(f.ledger.get(f.b, { threadId: "thread-b", requestId: request.request_id }));
      await f.worker.openApproval({ request_id: request.request_id }, ctx, f.openExternal);
      expect(f.state.opened.at(-1)).toBe(f.state.url);
      expect(f.state.approved).toBe(false);
      f.approveInExternalConsole();
      expect((await f.worker.poll({ request_id: request.request_id }, ctx)).ok).toBe(true);
      const verified = await f.worker.check({ name: input.name }, ctx);
      expect(verified.carriers[0].fingerprint_match).toBe(true);
      const final = await f.thread.read(f.a, ctx);
      expect(final.items.some(row => row.requestId === verified.request_id && row.operation === "verify")).toBe(true);
      const kv = await Promise.all((await f.bb.storage.kv.list()).map(key => f.bb.storage.kv.get(key)));
      const surfaces = [request, verified, view, final, f.state.writes, f.m.rows(), kv,
        f.harness.logEntries, f.harness.realtimeSignals];
      expect(f.c.detects(surfaces) || f.m.c.detects(surfaces), "canary reached integrated surface").toBe(false);
      f.state.approved = false;
    }
    const other = await f.worker.request(input, { threadId: "thread-b" });
    const b = await f.thread.read(f.b, { threadId: "thread-b" });
    expect(b.runnerId).toBe("runner-b");
    expect(b.items.map(row => row.requestId)).toEqual([other.request_id]);
    expect((await f.thread.read(f.a, ctx)).items.length).toBe(12);
    expect(f.state.reservations.every(Boolean)).toBe(true);
    expect(f.m.state.legacyReads).toBe(0);
  } finally { await f.harness.dispose(); }
});

test("integrated lost response is recoverable by its reserved id; revocation and connection revision fail closed", async () => {
  const f = await integrated();
  const ctx = { threadId: "thread-a" };
  try {
    f.state.fail = "request";
    await denied(f.worker.request(input, ctx));
    const lost = (await f.thread.read(f.a, ctx)).items[0];
    expect(lost.state).toBe("submitting");
    f.state.fail = "";
    expect((await f.worker.poll({ request_id: lost.requestId }, ctx)).request_id).toBe(lost.requestId);
    f.m.state.status = "revoked";
    const before = f.state.calls.length;
    await denied(f.worker.request(input, ctx));
    await denied(f.thread.read(f.a, ctx));
    expect(f.state.calls.length).toBe(before);
    f.m.state.status = "online";
    expect((await f.thread.read(f.a, ctx)).items.length).toBe(1);
    f.m.state.revision = "2";
    await denied(f.thread.read(f.a, ctx));
    await f.m.worker.write(f.m.invocation, { threadId: "thread-a", runnerId: "runner-a" });
    expect((await f.thread.read(f.a, ctx)).items).toEqual([]);
    await denied(f.worker.poll({ request_id: lost.requestId }, ctx));
    f.shared.deliveryThreadAuthority = undefined;
    await denied(f.thread.read(f.a, ctx));
    expect(f.c.detects([f.state.writes, f.harness.logEntries, f.harness.realtimeSignals])).toBe(false);
  } finally { await f.harness.dispose(); }
});

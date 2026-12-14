import { expect, test } from "vitest";
import { fixture, rejected } from "../../mapping/test/fixture";
import { ThreadWorker, approvalUrl, type ThreadDeliveryLedger } from "../worker";
import type { AuthorizedThreadScope, ThreadReadAuthority } from "../../mapping/contracts";
import { snapshot } from "../../mapping/contracts";

async function threadFixture() {
  const f = fixture();
  await f.worker.write(f.invocation, { threadId: "thread-a", runnerId: "runner-a" });
  await f.worker.write(f.invocation, { threadId: "thread-b", runnerId: "runner-b" });
  let reads = 0;
  // mock: external delivery ledger provider, implementing the agreed port.
  const ledger: ThreadDeliveryLedger = { async list(_, { threadId }) {
    reads++;
    return { items: [{ requestId: `request-${threadId}`, operation: "delivery", state: "submitted",
      secret: { id: "secret-a", name: "Database", class: "prod", value: f.c.forms[0] },
      target: { kind: "env-file", path: "/app/runtime.env", value: f.c.forms[1] }, value: f.c.forms[2] }] };
  }, async get() { throw new Error("not used"); } };
  // mock: future external host authority, not a runtime principal proof.
  const authority: ThreadReadAuthority = { async withRead(invocation, threadId, read) {
    if (invocation !== f.invocation || !f.state.admin) throw new Error("forbidden");
    const current = await snapshot(f.connection), machine = await f.worker.resolve({ threadId });
    return read({ orgId: current.orgId, connectionId: current.connectionId, revision: current.revision, ...machine });
  } };
  const ports = { connection: f.connection, runners: f.worker, ledger, authority };
  return { ...f, ports, ledger, authority, reads: () => reads, thread: new ThreadWorker(ports) };
}

test("switching threads resolves their runner and scoped delivery metadata without canaries", async () => {
  const f = await threadFixture();
  try {
    for (const [threadId, runnerId] of [["thread-a", "runner-a"], ["thread-b", "runner-b"]]) {
      const result = await f.thread.read(f.invocation, { threadId });
      expect(result.threadId).toBe(threadId);
      expect(result.runnerId).toBe(runnerId);
      expect(result.items[0].requestId).toBe(`request-${threadId}`);
      expect(f.c.detects([result, f.harness.logEntries, f.harness.realtimeSignals])).toBe(false);
    }
  } finally { await f.harness.dispose(); }
});

test("missing capability, forged selector and host authority failure never reads ledger", async () => {
  const f = await threadFixture();
  try {
    for (const key of ["connection", "runners", "ledger", "authority"] as const)
      await rejected(new ThreadWorker({ ...f.ports, [key]: undefined }).read(f.invocation, { threadId: "thread-a" }), "configuration");
    await rejected(f.thread.read({}, { threadId: "thread-a" }), "request_failed");
    f.state.admin = false;
    await rejected(f.thread.read(f.invocation, { threadId: "thread-a" }), "request_failed");
    f.state.admin = true;
    await rejected(f.thread.read(f.invocation, { threadId: "thread-a", origin: "https://evil.invalid" }), "request_failed");
    await rejected(new ThreadWorker({ ...f.ports, connection: { ...f.connection, current: undefined } }).read(f.invocation, { threadId: "thread-a" }), "configuration");
    expect(f.reads()).toBe(0);
    expect(f.state.legacyReads).toBe(0);
  } finally { await f.harness.dispose(); }
});

test("every scope coordinate is matched before ledger access and snapshot checked again", async () => {
  const f = await threadFixture();
  try {
    const base: AuthorizedThreadScope = { orgId: "org-a", connectionId: "connection-a", revision: "1", hostId: "machine-a", threadId: "thread-a", runnerId: "runner-a" };
    for (const key of Object.keys(base)) {
      const authority: ThreadReadAuthority = { withRead: async (_, __, read) => read({ ...base, [key]: "other" }) };
      await rejected(new ThreadWorker({ ...f.ports, authority }).read(f.invocation, { threadId: "thread-a" }), "request_failed");
    }
    expect(f.reads()).toBe(0);
    for (const key of ["revision", "hostId"] as const) {
      const original = f.state[key];
      const ledger: ThreadDeliveryLedger = { ...f.ledger, list: async (...args) => {
        const result = await f.ledger.list(...args); f.state[key] = key === "revision" ? "2" : "machine-b"; return result;
      } };
      await rejected(new ThreadWorker({ ...f.ports, ledger }).read(f.invocation, { threadId: "thread-a" }), "request_failed");
      f.state[key] = original;
    }
  } finally { await f.harness.dispose(); }
});

test("approval URL comes from Keep and exactly matches configured canonical origin and path", () => {
  const origin = "https://keep.invalid", path = "/console/approvals/approval-a";
  expect(approvalUrl(origin + path, origin, "approval-a")).toBe(origin + path);
  for (const raw of ["https://evil.invalid" + path, origin + path + "#x", origin + path + "?redirect=x",
    "https://user@keep.invalid" + path, origin + "/console/approvals/other", origin + path + "/", "javascript:alert(1)", path])
    expect(() => approvalUrl(raw, origin, "approval-a")).toThrow("invalid_response");
  for (const configured of [origin + "/", "http://keep.invalid", "https://user@keep.invalid"])
    expect(() => approvalUrl(origin + path, configured, "approval-a")).toThrow("invalid_response");
});

test("cancellation while completing the final connection snapshot discards the result", async () => {
  const f = await threadFixture(), controller = new AbortController();
  try {
    let listed = false;
    const ledger: ThreadDeliveryLedger = { ...f.ledger, list: async (...args) => {
      const result = await f.ledger.list(...args); listed = true; return result;
    } };
    // mock: connection provider finishes its external read after cancellation.
    const connection = { ...f.connection, current: async (signal?: AbortSignal) => {
      const result = await f.connection.current!(signal);
      if (listed) controller.abort();
      return result;
    } };
    await rejected(new ThreadWorker({ ...f.ports, ledger, connection }).read(f.invocation, { threadId: "thread-a" }, controller.signal), "request_failed");
  } finally { await f.harness.dispose(); }
});

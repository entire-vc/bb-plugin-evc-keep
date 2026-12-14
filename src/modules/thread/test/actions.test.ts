import { expect, test } from "vitest";
import { rejected } from "../../mapping/test/fixture";
import { ThreadWorker } from "../worker";
import { actionFixture } from "./action-fixture";
const input = { threadId: "thread-a", requestId: "request-a" };
const approval = { ...input, target: "external" };

test("request status joins only scoped ledger metadata; verify needs no target", async () => {
  const f = await actionFixture();
  try {
    expect((await f.thread.request(f.invocation, input)).target?.path).toBe("/app/runtime.env");
    f.state.operation = "verify";
    const result = await f.thread.request(f.invocation, input);
    expect(result.secret.name).toBe("Database");
    expect(result.host).toBe("machine-a");
    expect(result.target).toBeUndefined();
    expect(f.calls).toEqual(["get", "poll", "get", "poll"]);
  } finally { await f.harness.dispose(); }
});

test("missing capabilities and forged caller/selectors never reach delivery", async () => {
  const f = await actionFixture();
  try {
    for (const key of ["connection", "runners", "ledger", "authority", "delivery"] as const)
      await rejected(new ThreadWorker({ ...f.ports, [key]: undefined }).request(f.invocation, input), "configuration");
    await rejected(new ThreadWorker({ ...f.ports, browser: undefined }).openApproval(f.invocation, approval), "configuration");
    await rejected(new ThreadWorker({ ...f.ports, connection: { ...f.connection, current: undefined } }).request(f.invocation, input), "configuration");
    await rejected(f.thread.request({}, input), "request_failed");
    await rejected(f.thread.request(f.invocation, { ...input, threadId: "thread-b" }), "request_failed");
    await rejected(f.thread.request(f.invocation, { ...input, origin: "https://evil.invalid" }), "request_failed");
    await rejected(f.thread.openApproval(f.invocation, { ...approval, target: "panel" }), "request_failed");
    expect(f.calls).toEqual([]);
    expect(f.scopeState.legacyReads).toBe(0);
  } finally { await f.harness.dispose(); }
});

test("every authorized action scope coordinate is checked before ledger lookup", async () => {
  const f = await actionFixture();
  try {
    const base = { orgId: "org-a", connectionId: "connection-a", revision: "1", threadId: "thread-a", hostId: "machine-a", runnerId: "runner-a" };
    for (const key of Object.keys(base)) {
      const authority = { withRead: async (_: object, __: string, read: (scope: typeof base) => Promise<unknown>) => read({ ...base, [key]: "other" }) };
      await rejected(new ThreadWorker({ ...f.ports, authority: authority as typeof f.ports.authority }).request(f.invocation, input), "request_failed");
    }
    expect(f.calls).toEqual([]);
  } finally { await f.harness.dispose(); }
});

test("missing and mismatched ledger ownership refuse before network; response id is bound", async () => {
  const f = await actionFixture();
  try {
    await rejected(f.thread.request(f.invocation, { ...input, requestId: "foreign" }), "request_failed");
    f.state.requestId = "other";
    await rejected(f.thread.request(f.invocation, input), "request_failed");
    expect(f.calls).toEqual(["get", "get"]);
    f.state.requestId = "request-a"; f.state.responseId = "other";
    await rejected(f.thread.request(f.invocation, input), "request_failed");
    f.state.responseId = "request-a";
    expect((await f.thread.request(f.invocation, input)).request_id).toBe("request-a");
  } finally { await f.harness.dispose(); }
});

test("context changes after ledger/poll and before browser side effect refuse", async () => {
  const f = await actionFixture();
  try {
    f.onGet(() => { f.scopeState.revision = "2"; });
    await rejected(f.thread.request(f.invocation, input), "request_failed");
    expect(f.calls).toEqual(["get"]);
    f.onGet(() => {}); f.scopeState.revision = "1";
    f.onPoll(() => { f.scopeState.origin = "https://other.invalid"; });
    await rejected(f.thread.request(f.invocation, input), "request_failed");
    f.onPoll(() => {}); f.scopeState.origin = "https://keep.invalid";
    f.onOpen(() => { f.scopeState.hostId = "machine-b"; });
    await rejected(f.thread.openApproval(f.invocation, approval), "request_failed");
    expect(f.opened).toEqual([]);
    f.onOpen(() => {}); f.scopeState.hostId = "machine-a";
    await f.thread.openApproval(f.invocation, approval);
    expect(f.opened).toEqual([{ url: f.state.url, target: "external" }]);
  } finally { await f.harness.dispose(); }
});

test("fresh host permission is required after provider awaits", async () => {
  const f = await actionFixture();
  try {
    let permitted = true;
    const authority: typeof f.ports.authority = { withRead: (...args) => {
      if (!permitted) throw Error("revoked");
      return f.ports.authority.withRead(...args);
    } };
    f.onOpen(() => { permitted = false; });
    const worker = new ThreadWorker({ ...f.ports, authority });
    await rejected(worker.openApproval(f.invocation, approval), "request_failed");
    expect(f.opened).toEqual([]);
    f.onOpen(() => {}); permitted = true;
    await worker.openApproval(f.invocation, approval);
    expect(f.opened.length).toBe(1);
  } finally { await f.harness.dispose(); }
});

test("only delivery approval opens a configured-origin native external browser", async () => {
  const f = await actionFixture();
  try {
    f.state.operation = "verify";
    await rejected(f.thread.openApproval(f.invocation, approval), "request_failed");
    expect(f.calls).toEqual(["get"]);
    f.state.operation = "delivery";
    const good = f.state.url;
    for (const url of [good.replace("keep.invalid", "evil.invalid"), good + "?redirect=x", good + "#x", "javascript:alert(1)", "https://keep.invalid/settings"] ) {
      f.state.url = url;
      await rejected(f.thread.openApproval(f.invocation, approval), "request_failed");
    }
    expect(f.opened).toEqual([]);
    f.state.url = good;
    await f.thread.openApproval(f.invocation, approval);
    expect(f.opened).toEqual([{ url: good, target: "external" }]);
    expect(f.c.detects([f.opened, f.harness.logEntries, f.harness.realtimeSignals])).toBe(false);
  } finally { await f.harness.dispose(); }
});

test("late provider replies after abort cannot render status or open a browser", async () => {
  const f = await actionFixture();
  try {
    for (const kind of ["status", "approval"] as const) {
      const controller = new AbortController();
      if (kind === "status") f.onPoll(() => controller.abort());
      else f.onOpen(() => controller.abort());
      await rejected(kind === "status" ? f.thread.request(f.invocation, input, controller.signal) :
        f.thread.openApproval(f.invocation, approval, controller.signal), "request_failed");
    }
    expect(f.opened).toEqual([]);
  } finally { await f.harness.dispose(); }
});

test("independent resolver freshness catches a stale issuer scope", async () => {
  const f = await actionFixture();
  try {
    const base = { orgId: "org-a", connectionId: "connection-a", revision: "1", threadId: "thread-a", hostId: "machine-a", runnerId: "runner-a" };
    const authority: typeof f.ports.authority = { withRead: async (_, __, read) => read(base) };
    const worker = new ThreadWorker({ ...f.ports, authority });
    f.onGet(() => { f.scopeState.hostId = "machine-b"; });
    await rejected(worker.request(f.invocation, input), "request_failed");
    expect(f.calls).toEqual(["get"]);
    f.onGet(() => {}); f.scopeState.hostId = "machine-a";
    expect((await worker.request(f.invocation, input)).host).toBe("machine-a");
  } finally { await f.harness.dispose(); }
});

test("abort during the final snapshot is checked before result or native open", async () => {
  const f = await actionFixture();
  try {
    for (const kind of ["status", "approval"] as const) {
      const controller = new AbortController(); let reads = 0;
      // mock: external snapshot provider finishes after cancellation.
      const connection = { ...f.connection, current: async (signal?: AbortSignal) => {
        const value = await f.connection.current!(signal);
        if (++reads === 3) controller.abort();
        return value;
      } };
      const worker = new ThreadWorker({ ...f.ports, connection });
      await rejected(kind === "status" ? worker.request(f.invocation, input, controller.signal) :
        worker.openApproval(f.invocation, approval, controller.signal), "request_failed");
      expect(reads).toBe(3);
    }
    expect(f.opened).toEqual([]);
  } finally { await f.harness.dispose(); }
});

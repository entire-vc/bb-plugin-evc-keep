import { expect, test } from "vitest";
import { fixture, context, input, denied } from "./fixture";
import { consoleApproval } from "../approval";
import { project } from "../../../client/projection";
import * as s from "../schemas";

test("request → pending → external console approval → status → verify; every surface is projected", async () => {
  const f = await fixture();
  try {
    for (const form of f.c.forms) {
      f.state.form = form;
      const list = await f.worker.list({}, context), status = await f.worker.status({ name: input.name }, context);
      const request = await f.worker.request(input, context);
      expect(request.ok).toBe(false);
      expect(request.approval?.status).toBe("requested");
      expect(Object.keys(request).sort().join(",")).toBe("approval,ok,request_id");
      expect(await f.worker.poll({ request_id: request.request_id }, context)).toEqual(request);
      await f.worker.openApproval({ request_id: request.request_id }, context, f.openExternal);
      expect(f.state.opened.at(-1)).toBe("https://keep.example/console/approvals/approval-a");
      expect(f.state.approved).toBe(false);
      f.approveInExternalConsole();
      const completed = await f.worker.poll({ request_id: request.request_id }, context);
      expect(completed.ok).toBe(true);
      const verified = await f.worker.check({ name: input.name }, context);
      expect(verified.carriers[0].fingerprint_match).toBe(true);
      await f.worker.poll({ request_id: verified.request_id }, context);
      const storage = await Promise.all((await f.bb.storage.kv.list()).map(key => f.bb.storage.kv.get(key)));
      expect(f.c.detects([list, status, request, completed, verified, f.state.writes, storage,
        f.harness.realtimeSignals, f.harness.logEntries]), "canary reached delivery surface").toBe(false);
      expect(JSON.stringify(storage).includes("length")).toBe(false);
      expect(JSON.stringify(storage).includes("fingerprint")).toBe(false);
      f.state.approved = false;
    }
    expect(f.state.calls.filter(c => c.op === "request").length).toBe(6);
    const body = f.state.calls.find(c => c.op === "request")?.body as Record<string, unknown>;
    expect(body.runner_id).toBe("runner-a");
    expect(body.target).toEqual({ kind: "env-file", path: "/work/config", field: "CONFIG_TOKEN", uid: 1000, gid: 1000, mode: "0600" });
    expect("reason" in body || "context" in body).toBe(false);
    expect(f.state.calls.find(c => c.op === "identity")?.body).toEqual({ orgId: "org-a", hostId: "host-a", runnerId: "runner-a" });
  } finally { await f.harness.dispose(); }
});

test("runner/thread/request/callback injection is denied before transport", async () => {
  const f = await fixture();
  try {
    for (const extra of [{ runner_id: "foreign" }, { threadId: "foreign" }, { request_id: "foreign" },
      { approve: true }, { callback: "approve" }, { uid: 0 }, { gid: 0 }, { field: "AGENT_TOKEN" }, { value: "forbidden" },
      { orgId: "other" }, { connectionId: "other" }, { hostId: "other" }, { origin: "https://evil.example" }]) {
      await denied(f.worker.request({ ...input, ...extra }, context));
    }
    expect(f.state.calls.length).toBe(0);
    for (const value of [{ ...input, target_kind: "exec" }, { ...input, path: "../config" },
      { ...input, path: "/work/../config" }, { ...input, path: "/work/config\n" }, { ...input, reason: "" }])
      await denied(f.worker.request(value, context));
    expect(f.state.calls.length).toBe(0);
    f.state.mappedThread = "thread-other";
    await denied(f.worker.request(input, context));
    expect(f.state.calls.some(c => c.op === "request")).toBe(false);
  } finally { await f.harness.dispose(); }
});

test("foreign thread, request, organization and runner cannot poll or open approval", async () => {
  const f = await fixture();
  try {
    const request = await f.worker.request(input, context);
    await denied(f.worker.poll({ request_id: "unknown-request" }, context));
    await denied(f.worker.poll({ request_id: request.request_id }, { threadId: "thread-other" }));
    f.state.mappedThread = "thread-other";
    await denied(f.worker.poll({ request_id: request.request_id }, { threadId: "thread-other" }));
    await denied(f.worker.openApproval({ request_id: request.request_id }, { threadId: "thread-other" }, f.openExternal));
    f.state.mappedThread = "thread-a";
    f.state.org = "org-other";
    await denied(f.worker.poll({ request_id: request.request_id }, context));
    f.state.org = "org-a"; f.state.connectionId = "connection-other";
    await denied(f.worker.poll({ request_id: request.request_id }, context));
    f.state.connectionId = "connection-a"; f.state.runner = "runner-other";
    await denied(f.worker.poll({ request_id: request.request_id }, context));
    expect(f.state.calls.filter(c => c.op === "poll").length).toBe(0);
    expect(f.state.opened.length).toBe(0);
    f.state.runner = "runner-a";
    expect((await f.worker.poll({ request_id: request.request_id }, context)).request_id).toBe(request.request_id);
    f.state.responseId = "foreign-request";
    await denied(f.worker.poll({ request_id: request.request_id }, context));
  } finally { await f.harness.dispose(); }
});

test("replaced approval origins never reach an external browser", async () => {
  const f = await fixture();
  try {
    const request = await f.worker.request(input, context);
    for (const url of ["https://evil.example/console/approvals/approval-a", "https://keep.example.evil/console/approvals/approval-a",
      "https://keep.example@evil.example/console/approvals/approval-a", "http://keep.example/console/approvals/approval-a",
      "https://keep.example/console/approvals/approval-a?token=hidden", "https://keep.example/other", "//keep.example/console/approvals/a"]) {
      f.state.url = url;
      await denied(f.worker.openApproval({ request_id: request.request_id }, context, f.openExternal));
    }
    expect(f.state.opened.length).toBe(0);
    f.state.url = "https://keep.example/console/approvals/approval-a";
    await f.worker.openApproval({ request_id: request.request_id }, context, f.openExternal);
    expect(f.state.opened.length).toBe(1);
  } finally { await f.harness.dispose(); }
});

test("failure at each step never retains raw data or exception text", async () => {
  const f = await fixture();
  try {
    for (const op of ["connection", "resolve", "secrets", "identity", "field", "request"]) {
      f.state.fail = op;
      let error: unknown;
      try { await f.worker.request(input, context); } catch (e) { error = e; }
      expect(String(error)).toBe("KeepError: request_failed");
      expect(f.c.detects([String(error), f.state.writes, f.harness.logEntries, f.harness.realtimeSignals])).toBe(false);
    }
    f.state.fail = "";
    const request = await f.worker.request(input, context);
    for (const op of ["poll", "browser"]) {
      f.state.fail = op;
      await denied(f.worker.openApproval({ request_id: request.request_id }, context, f.openExternal));
    }
    for (const op of ["verify"]) {
      f.state.fail = op;
      await denied(f.worker.check({ name: input.name }, context));
    }
    f.state.fail = "carriers";
    await denied(f.worker.status({ name: input.name }, context));
    expect(f.c.detects(f.state.writes)).toBe(false);
  } finally { await f.harness.dispose(); }
});

test("ownership uses the trusted tuple; missing or invalid identity denies before POST", async () => {
  const f = await fixture();
  try {
    for (const invalid of [undefined, -1, 2147483648, 1.5, "1000", NaN]) {
      f.state.uid = invalid;
      await denied(f.worker.request(input, context));
      f.state.uid = 1000; f.state.gid = invalid;
      await denied(f.worker.request(input, context));
      f.state.gid = 1000;
    }
    expect(f.state.calls.some(c => c.op === "request")).toBe(false);
    f.state.uid = 2147483647; f.state.gid = 0;
    await f.worker.request(input, context);
    expect(f.state.calls.find(c => c.op === "request")?.body).toMatchObject({ target: { uid: 2147483647, gid: 0 } });
  } finally { await f.harness.dispose(); }
});

test("mapping and connection are refreshed after identity lookup and before browser action", async () => {
  const f = await fixture();
  try {
    for (const field of ["runner", "host", "org", "connectionId", "revision"] as const) {
      const original = f.state[field];
      f.state.effects.identity = () => { f.state[field] = "changed"; };
      await denied(f.worker.request(input, context));
      f.state[field] = original;
    }
    expect(f.state.calls.some(c => c.op === "request")).toBe(false);
    delete f.state.effects.identity;
    const request = await f.worker.request(input, context);
    f.state.effects.poll = () => { f.state.connectionId = "reconnected"; };
    await denied(f.worker.openApproval({ request_id: request.request_id }, context, f.openExternal));
    expect(f.state.opened.length).toBe(0);
    f.state.connectionId = "connection-a"; delete f.state.effects.poll;
    await f.worker.openApproval({ request_id: request.request_id }, context, f.openExternal);
    expect(f.state.opened.length).toBe(1);
  } finally { await f.harness.dispose(); }
});

test("schema is mandatory; unknown nested fields and dynamic error text are excluded", () => {
  expect(() => project(undefined as never, {})).toThrow();
  expect(() => project(s.result, { ok: false, request_id: "id", error_class: "provider text" })).toThrow("invalid_response");
  expect(() => project(s.result, { request_id: "id" })).toThrow("invalid_response");
  expect(consoleApproval("https://keep.example", "https://keep.example/console/approvals/a")).toBe("https://keep.example/console/approvals/a");
});

test("configured selector is required, validated for each kind and fixed after submit", async () => {
  const f = await fixture();
  try {
    for (const kind of ["env-file", "mcp-config"]) {
      const invalid = [undefined, 42, "", "A=value", "a.*", "a[0]", "a..b", "a\n", "a".repeat(257),
        ...(kind === "env-file" ? ["a.b", "0KEY", "a".repeat(129)] : [Array(17).fill("a").join(".")])];
      for (const field of invalid) {
        f.state.field = field;
        await denied(f.worker.request({ ...input, target_kind: kind }, context));
      }
      expect(f.state.calls.some(c => c.op === "request")).toBe(false);
    }
    for (const [kind, field] of [["env-file", "_TOKEN_1"], ["mcp-config", "mcpServers.example.env.EXAMPLE_TOKEN"]]) {
      f.state.field = field;
      const pending = await f.worker.request({ ...input, target_kind: kind }, context);
      expect(f.state.calls.filter(c => c.op === "field").at(-1)?.body).toEqual({ orgId: "org-a",
        connectionId: "connection-a", hostId: "host-a", runnerId: "runner-a", secretId: "secret-a",
        kind, path: "/work/config" });
      expect(f.state.calls.filter(c => c.op === "request").at(-1)?.body).toMatchObject({ target: { kind, field } });
      const lookups = f.state.calls.filter(c => c.op === "field").length;
      f.state.field = "CHANGED";
      await f.worker.openApproval({ request_id: pending.request_id }, context, f.openExternal);
      await f.worker.poll({ request_id: pending.request_id }, context);
      expect(f.state.calls.filter(c => c.op === "field").length).toBe(lookups);
      expect(JSON.stringify(f.state.writes).includes(field)).toBe(false);
    }
  } finally { await f.harness.dispose(); }
});

test("selector lookup cannot race a change in trusted destination tuple", async () => {
  const f = await fixture();
  try {
    for (const key of ["runner", "host", "org", "connectionId"] as const) {
      const original = f.state[key];
      f.state.effects.field = () => { f.state[key] = "changed"; };
      await denied(f.worker.request(input, context));
      f.state[key] = original;
    }
    expect(f.state.calls.some(c => c.op === "request")).toBe(false);
    delete f.state.effects.field;
    await f.worker.request(input, context);
    expect(f.state.calls.filter(c => c.op === "request").length).toBe(1);
  } finally { await f.harness.dispose(); }
});

test("reservation exists before POST and credential revision invalidates request ownership", async () => {
  const f = await fixture();
  try {
    const pending = await f.worker.request(input, context);
    expect(f.state.reservations).toEqual([true]);
    f.state.revision = "credential-changed";
    await denied(f.worker.poll({ request_id: pending.request_id }, context));
    await denied(f.worker.openApproval({ request_id: pending.request_id }, context, f.openExternal));
    expect(f.state.opened.length).toBe(0);
    f.state.revision = "revision-a";
    expect((await f.worker.poll({ request_id: pending.request_id }, context)).request_id).toBe(pending.request_id);
  } finally { await f.harness.dispose(); }
});

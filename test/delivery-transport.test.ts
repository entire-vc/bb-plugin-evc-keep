import { expect, test } from "vitest";
import { z } from "zod";
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import { DeliveryTransport } from "../src/client/delivery";
import { KeepClient } from "../src/client/http";
import { KeepError } from "../src/client/projection";
import { registerDeliveryConnection } from "../src/delivery-connection";
import { registerServer } from "../src/server";
import { SdkAdapter } from "../src/sdk";
import { fixture, deliveryBody, verifyBody, verifyPath, destination } from "./delivery-transport-fixture";

test("registered runtime executes exact HTTP request, external approval, status and verification", async () => {
  const f = await fixture();
  try {
    const { api } = await f.snapshot();
    expect(await api.secrets("org-a")).toEqual({ items: [{ id: "secret-a", name: "DATABASE", class: "dev" }] });
    expect(await api.carriers("org-a", "secret-a")).toEqual({ items: [destination] });
    const pending = await api.requestDelivery(deliveryBody) as { ok: boolean; approval: { status: string; url: string } };
    expect(pending.ok).toBe(false); expect(pending.approval.status).toBe("requested");
    expect(pending.approval.url).toBe("https://keep.invalid/console/approvals/approval-a");
    expect((await api.deployment("request-a") as { ok: boolean }).ok).toBe(false);
    // mock: human decision on the external Keep console, not a plugin callback.
    f.state.approved = true;
    expect((await api.deployment("request-a") as { ok: boolean }).ok).toBe(true);
    f.state.approved = false;
    expect((await api.verify("org-a", "secret-a", verifyBody) as { ok: boolean }).ok).toBe(false);
    f.state.approved = true;
    const verified = await api.verifyStatus("org-a", "secret-a", "verify-a") as { ok: boolean; carriers: Array<{ status: string }> };
    expect(verified.ok).toBe(true); expect(verified.carriers[0].status).toBe("match");
    expect(f.state.calls.map(c => [c.method, c.path, c.body])).toEqual([
      ["GET", "/orgs/org-a/secrets?scope_level=org&scope_id=org-a", undefined],
      ["GET", "/orgs/org-a/secrets/secret-a/carriers", undefined],
      ["POST", "/v1/deployments", deliveryBody], ["GET", "/v1/deployments/request-a", undefined],
      ["GET", "/v1/deployments/request-a", undefined], ["POST", verifyPath, verifyBody],
      ["GET", `${verifyPath}/verify-a`, undefined],
    ]);
    expect(f.state.calls.every(c => c.authorized)).toBe(true);
    expect(f.reads() > f.state.calls.length).toBe(true);
    expect(await f.harness.callRpc("scaffold", {})).toMatchObject({ status: "scaffold" });
  } finally { await f.close(); }
});

test("native SQLite snapshot survives provider restart and changes identity/revision at lifecycle boundaries", async () => {
  const f = await fixture();
  try {
    const initial = await f.snapshot();
    registerDeliveryConnection({ services: f.services });
    const restarted = await f.snapshot();
    expect([restarted.connectionId, restarted.revision]).toEqual([initial.connectionId, initial.revision]);
    expect(Object.keys(initial).sort()).toEqual(["api", "connectionId", "orgId", "origin", "revision"]);
    expect(JSON.stringify(initial).includes("credential")).toBe(false);
    expect(Object.keys(initial.api)).toEqual([]);
    for (const change of [{}, { org_id: "org-b" }, { origin: "https://other.invalid" }]) {
      const previous = await f.snapshot();
      f.save(change);
      const next = await f.snapshot();
      expect(next.connectionId === previous.connectionId).toBe(true);
      expect(next.revision !== previous.revision).toBe(true);
      expect(await previous.api.requestDelivery(deliveryBody).then(() => false, () => true)).toBe(true);
    }
    f.save({ origin: "https://keep.invalid" }, true);
    expect((await f.snapshot()).connectionId !== initial.connectionId).toBe(true);
    expect(f.state.calls.length).toBe(0);
    const stored = f.db.prepare("SELECT * FROM native_connection").all();
    expect(f.c.detects(stored) || f.credential.detects(stored)).toBe(false);
    // Removing the additive runtime service leaves the saved native metadata intact.
    delete f.services.deliveryConnection;
    expect((await f.harness.callRpc("scaffold", {}) as { status: string }).status).toBe("scaffold");
    expect(f.db.prepare("SELECT count(*) AS n FROM native_connection").get()).toEqual({ n: 1 });
  } finally { await f.close(); }
});

test("absent current capability, disconnected boundary and cross-org access fail closed", async () => {
  const { bb, harness } = createFakePluginHost({ pluginId: "evc-keep" });
  try {
    const services = registerServer(bb);
    expect(await services.deliveryConnection!.current().then(() => false, e => String(e) === "KeepError: configuration")).toBe(true);
    let legacyReads = 0;
    services.connection = { client: async () => { legacyReads++; throw new Error(); },
      organization: async () => { legacyReads++; return "org-a"; } };
    expect(await services.deliveryConnection!.current().then(() => false, () => true)).toBe(true);
    expect(legacyReads).toBe(0);
  } finally { await harness.dispose(); }
  const f = await fixture();
  try {
    const { api } = await f.snapshot();
    expect(await api.secrets("org-b").then(() => false, () => true)).toBe(true);
    expect(await api.carriers("org-b", "secret-a").then(() => false, () => true)).toBe(true);
    f.db.prepare("DELETE FROM native_connection").run();
    expect(await f.snapshot().then(() => false, e => String(e) === "KeepError: configuration")).toBe(true);
    expect(await api.requestDelivery(deliveryBody).then(() => false, () => true)).toBe(true);
    expect(f.state.calls.length).toBe(0);
  } finally { await f.close(); }
});

test("credential acquisition and response completion recheck snapshot freshness", async () => {
  const f = await fixture();
  try {
    const { api } = await f.snapshot();
    f.state.duringCredential = () => f.save();
    expect(await api.requestDelivery(deliveryBody).then(() => false, () => true)).toBe(true);
    expect(f.state.calls.length).toBe(0);
    f.state.duringCredential = undefined;
    const current = await f.snapshot();
    f.state.beforeFetch = () => f.save();
    expect(await current.api.verify("org-a", "secret-a", verifyBody).then(() => false, () => true)).toBe(true);
    expect(f.state.calls.length).toBe(1);
    f.state.beforeFetch = undefined;
    const fresh = await f.snapshot();
    expect((await fresh.api.verify("org-a", "secret-a", verifyBody) as { request_id: string }).request_id).toBe("verify-a");
  } finally { await f.close(); }
});

test("strict wire bodies reject agent extras, invalid selectors, paths and request IDs before HTTP", async () => {
  const expectKeepError = async (operation: Promise<unknown>, code: KeepError["code"]) => {
    const rejectedWithCode = await operation.then(
      () => false,
      (error: unknown) => error instanceof KeepError && error.code === code,
    );
    expect(rejectedWithCode, `expected KeepError ${code}`).toBe(true);
  };
  const f = await fixture();
  try {
    const { api } = await f.snapshot();
    const { field: _field, ...base } = deliveryBody.target;
    const file = { ...base, kind: "file" };
    const yaml = { ...base, kind: "yaml-scalar" };
    const invalid = [{ ...deliveryBody, reason: "local" }, { ...deliveryBody, context: { session_ref: "thread-a" } },
      { ...deliveryBody, target: { ...deliveryBody.target, value: "forbidden" } },
      { ...deliveryBody, target: { ...deliveryBody.target, uid: -1 } },
      { ...deliveryBody, target: { ...deliveryBody.target, field: "BAD=VALUE" } },
      { ...deliveryBody, target: { ...deliveryBody.target, path: "/work/../config" } },
      { ...deliveryBody, target: { ...deliveryBody.target, mode: "0777" } },
      ...[null, "", undefined, "UNUSED"].map(field => ({ ...deliveryBody, target: { ...file, field } })),
      { ...deliveryBody, target: { ...file, unit: "" } },
      { ...deliveryBody, target: yaml },
      ...["a[0].b", "a[name=*].b", "a..b", "a\n", "a".repeat(257)].map(field =>
        ({ ...deliveryBody, target: { ...yaml, field } })),
      { ...deliveryBody, target: { ...yaml, field: "a.b", consumer: "" } },
      { ...deliveryBody, request_id: "../foreign" }];
    for (const body of invalid) expect(await api.requestDelivery(body).then(() => false, () => true)).toBe(true);
    const reads = f.reads();
    for (const body of [{ ...verifyBody, secret: "secret-a" }, { ...verifyBody, value: "forbidden" }, {}]) {
      await expectKeepError(api.verify("org-a", "secret-a", body), "invalid_response");
    }
    await expectKeepError(api.verify("org-b", "secret-a", verifyBody), "configuration");
    await expectKeepError(api.verifyStatus("org-b", "secret-a", "verify-a"), "configuration");
    for (const id of ["", "..", "x/../../x", "x?token=y", "https://foreign.invalid"]) {
      expect(await api.deployment(id).then(() => false, () => true)).toBe(true);
      await expectKeepError(api.verify("org-a", id, verifyBody), "invalid_response");
      await expectKeepError(api.verifyStatus("org-a", id, "verify-a"), "invalid_response");
      await expectKeepError(api.verifyStatus("org-a", "secret-a", id), "invalid_response");
    }
    expect(f.reads()).toBe(reads);
    expect(f.state.calls.length).toBe(0);
    await api.requestDelivery({ ...deliveryBody, target: { ...deliveryBody.target, kind: "mcp-config", field: "server.env.TOKEN" } });
    await api.requestDelivery({ ...deliveryBody, target: file });
    await api.requestDelivery({ ...deliveryBody, target: { ...yaml, field: "services[name=api.v1].token" } });
    expect(f.state.calls.length).toBe(3);
  } finally { await f.close(); }
});

test("origin, empty credentials, redirects and foreign responses never escape the boundary", async () => {
  let calls = 0;
  for (const baseUrl of ["http://keep.invalid", "https://user:pass@keep.invalid", "https://keep.invalid/path",
    "https://keep.invalid/?token=x", "https://keep.invalid/#fragment"]) {
    expect(() => new DeliveryTransport({ baseUrl, credential: async () => "synthetic" },
      { orgId: "org-a", origin: new URL(baseUrl).origin, assertCurrent: async () => {} })).toThrow("configuration");
  }
  const options = { baseUrl: "https://keep.invalid", credential: async () => "", fetch: async () => {
    calls++; return Response.json({ ok: true, request_id: "request-a" }); } };
  const binding = { orgId: "org-a", origin: "https://keep.invalid", assertCurrent: async () => {} };
  expect(() => new DeliveryTransport(options, { ...binding, origin: "https://foreign.invalid" })).toThrow("configuration");
  expect(await new DeliveryTransport(options, binding).deployment("request-a").then(() => false, () => true)).toBe(true);
  expect(calls).toBe(0);
  const f = await fixture();
  try {
    const { api } = await f.snapshot();
    for (const failure of ["redirect", "foreign-response", "redirected-response"]) {
      f.state.failure = failure;
      expect(await api.requestDelivery(deliveryBody).then(() => false, () => true)).toBe(true);
    }
    expect(f.state.foreignCalls).toBe(0);
    f.state.failure = "";
    await api.requestDelivery(deliveryBody);
    expect(f.state.calls.every(c => c.authorized)).toBe(true);
  } finally { await f.close(); }
});

test("request IDs, approval URLs and status projections are bound to the submitted operation", async () => {
  const f = await fixture();
  try {
    const { api } = await f.snapshot();
    f.state.responseId = "foreign-request";
    for (const run of [() => api.requestDelivery(deliveryBody), () => api.deployment("request-a"),
      () => api.verify("org-a", "secret-a", verifyBody), () => api.verifyStatus("org-a", "secret-a", "verify-a")]) {
      expect(await run().then(() => false, () => true)).toBe(true);
    }
    f.state.responseId = "";
    for (const url of ["https://foreign.invalid/console/approvals/approval-a", "https://keep.invalid/wrong",
      "https://keep.invalid/console/approvals/other", "https://keep.invalid/console/approvals/approval-a?token=x"]) {
      f.state.approvalUrl = url;
      expect(await api.requestDelivery(deliveryBody).then(() => false, () => true)).toBe(true);
    }
    f.state.approvalUrl = "";
    expect((await api.deployment("request-a") as { ok: boolean }).ok).toBe(false);
  } finally { await f.close(); }
});

test("six encodings of raw HTTP bodies/errors/credentials stay out of every SDK surface and SQLite", async () => {
  const f = await fixture();
  try {
    let api = (await f.snapshot()).api;
    const adapter = new SdkAdapter(f.bb), empty = z.object({}).strict();
    // Permissive outer output ensures the test exercises the runtime transport,
    // not a second schema that would conceal a missing transport projection.
    const output = z.unknown();
    adapter.rpc("transportProbe", empty, output, () => api.deployment("request-a"));
    adapter.tool("transportProbe", "Synthetic transport probe", empty, output, () => api.deployment("request-a"));
    for (let encoding = 0; encoding < 6; encoding++) {
      f.state.encoding = encoding;
      f.save({}, false, f.credential.forms[encoding]);
      api = (await f.snapshot()).api;
      for (const failure of ["", "network", "http", "json", "schema"]) {
        f.state.failure = failure;
        let rpc: unknown;
        try { rpc = await f.harness.callRpc("transportProbe", {}); } catch (error) { rpc = String(error); }
        const tool = await f.harness.callAgentTool("transportProbe", {}, { threadId: "thread-a" });
        let result: unknown;
        try { result = await api.deployment("request-a"); } catch (error) { result = String(error); }
        adapter.publish("transportProbe", output, result);
        await adapter.store("transportProbe", output, result);
        adapter.log(failure ? "request_failed" : "loaded");
        const surfaces = [result, rpc, tool, adapter.cli(output, result), f.harness.realtimeSignals,
          await f.bb.storage.kv.get("transportProbe"), f.harness.logEntries,
          f.db.prepare("SELECT * FROM native_connection").all(), f.harness.registrations.settingsDescriptors];
        expect(f.c.detects(surfaces) || f.credential.detects(surfaces), "runtime surface leaked").toBe(false);
        if (failure) expect(result === "KeepError: request_failed").toBe(true);
        else expect(typeof result === "object" && (result as { request_id: string }).request_id === "request-a").toBe(true);
      }
    }
    expect(f.state.calls.length > 0 && f.harness.realtimeSignals.length === 30).toBe(true);
  } finally { await f.close(); }
});

test("aborted invocations cannot obtain a snapshot or send HTTP", async () => {
  const f = await fixture();
  try {
    const controller = new AbortController();
    const { api } = await f.snapshot(); controller.abort(new Error(f.c.forms[0]));
    expect(await f.services.deliveryConnection!.current(controller.signal).then(() => false, () => true)).toBe(true);
    expect(await api.requestDelivery(deliveryBody, controller.signal).then(() => false, e => String(e) === "KeepError: request_failed")).toBe(true);
    expect(f.state.calls.length).toBe(0);
  } finally { await f.close(); }
});

test("arbitrary secret classes and all seven carrier target kinds work on read while write stays restricted", async () => {
  const allKinds = ["env-file", "file", "launchd-env", "systemd-credential", "mcp-config", "hermes-config", "yaml-scalar"] as const;
  let routeResponse: unknown = [];
  const client = new KeepClient({
    baseUrl: "https://keep.invalid",
    credential: async () => "synthetic",
    fetch: async input => {
      const path = new URL(String(input)).pathname;
      if (path.endsWith("/secrets")) return Response.json([{ id: "s1", name: "STAGING", class: "staging" }, { id: "s2", name: "BACKUP", class: "backup" }]);
      if (path.endsWith("/carriers")) {
        return Response.json(allKinds.map((kind, i) => ({
          id: `c-${i}`, host: "host-a", target: { kind, path: `/etc/keep/${i}` }, status: "registered",
        })));
      }
      return Response.json(routeResponse);
    },
  });
  const api = client.deliveryApi({ orgId: "org-a", origin: "https://keep.invalid", assertCurrent: async () => {} });
  expect(await api.secrets("org-a")).toEqual({ items: [{ id: "s1", name: "STAGING", class: "staging" }, { id: "s2", name: "BACKUP", class: "backup" }] });
  const carriers = await api.carriers("org-a", "s1") as { items: Array<{ target: { kind: string } }> };
  expect(carriers.items.map(item => item.target.kind)).toEqual([...allKinds]);
  routeResponse = {
    ok: false, request_id: "verify-all",
    carriers: allKinds.map((kind, i) => ({ id: `c-${i}`, host: "host-a", target: { kind, path: `/etc/keep/${i}` }, status: "pending" })),
  };
  const verified = await api.verifyStatus("org-a", "s1", "verify-all") as { carriers: Array<{ target: { kind: string } }> };
  expect(verified.carriers.map(item => item.target.kind)).toEqual([...allKinds]);
  for (const kind of allKinds) {
    if (["env-file", "mcp-config", "file", "yaml-scalar"].includes(kind)) continue;
    await expect(api.requestDelivery({ ...deliveryBody, target: { ...deliveryBody.target, kind } })).rejects.toThrow("invalid_response");
  }
});

test("deployment status accepts HTTP 403 only for validated rejected/expired approvals", async () => {
  let status = 403;
  let payload: unknown = {};
  const client = new KeepClient({
    baseUrl: "https://keep.invalid",
    credential: async () => "synthetic",
    fetch: async () => Response.json(payload, { status }),
  });
  const api = client.deliveryApi({ orgId: "org-a", origin: "https://keep.invalid", assertCurrent: async () => {} });

  for (const approvalStatus of ["rejected", "expired"] as const) {
    payload = {
      ok: false, request_id: "req-1", error_class: "policy_denied",
      approval: { id: "app-1", status: approvalStatus, url: "https://keep.invalid/console/approvals/app-1" },
    };
    expect(await api.deployment("req-1")).toEqual(payload);
    payload = { error_class: "permission_denied", message: `deployment approval ${approvalStatus}`, request_id: "http-rid-1" };
    expect(await api.deployment("req-1")).toEqual({ ok: false, request_id: "req-1", error_class: "permission_denied" });
  }

  for (const bad of [
    { ok: true, request_id: "req-1", approval: { id: "app-1", status: "rejected", url: "https://keep.invalid/console/approvals/app-1" } },
    { ok: false, request_id: "req-1", approval: { id: "app-1", status: "requested", url: "https://keep.invalid/console/approvals/app-1" } },
    { ok: false, request_id: "other", approval: { id: "app-1", status: "rejected", url: "https://keep.invalid/console/approvals/app-1" } },
    { ok: false, request_id: "req-1", approval: { id: "app-1", status: "rejected", url: "https://evil.invalid/console/approvals/app-1" } },
    { ok: false, request_id: "req-1", approval: { id: "app-1", status: "rejected", url: "https://keep.invalid/console/approvals/other" } },
    { error_class: "permission_denied", message: "deployment denied by policy", request_id: "http-rid-1" },
    { error_class: "internal", message: "deployment approval rejected", request_id: "http-rid-1" },
  ]) {
    payload = bad;
    await expect(api.deployment("req-1")).rejects.toThrow("request_failed");
  }
});

test("only deployment submits with a recognized HTTP 403 header yield policy diagnostics", async () => {
  const rejectedBody = {
    ok: false, request_id: "req-1", error_class: "policy_denied",
    approval: { id: "app-1", status: "rejected", url: "https://keep.invalid/console/approvals/app-1" },
  };
  let status = 403;
  let readiness = "unknown";
  const client = new KeepClient({
    baseUrl: "https://keep.invalid",
    credential: async () => "synthetic",
    fetch: async () => Response.json(rejectedBody, { status, headers: { "Keep-Deploy-Readiness": readiness } }),
  });
  const api = client.deliveryApi({ orgId: "org-a", origin: "https://keep.invalid", assertCurrent: async () => {} });
  for (const call of [
    () => api.secrets("org-a"),
    () => api.carriers("org-a", "secret-a"),
    () => api.requestDelivery({ ...deliveryBody, request_id: "req-1" }),
    () => api.verify("org-a", "secret-a", { request_id: "req-1" }),
    () => api.verifyStatus("org-a", "secret-a", "req-1"),
  ]) {
    await expect(call()).rejects.toThrow("request_failed");
  }
  readiness = "policy_denied";
  await expect(api.requestDelivery(deliveryBody)).rejects.toThrow("delivery_policy_denied");
  await expect(api.secrets("org-a")).rejects.toThrow("request_failed");
  status = 503;
  await expect(api.requestDelivery(deliveryBody)).rejects.toThrow("request_failed");
});

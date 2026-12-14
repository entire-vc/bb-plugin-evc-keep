import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import { loadPluginApp } from "@get-bb/plugin-sdk/testing/app";
import plugin from "../src/server";
import app from "../src/app";
import { KeepClient } from "../src/client/http";
import { moduleIds } from "../src/module";
import { fixture, org, origin } from "../src/modules/connection/test/fixture";
import { canary } from "./canary";

test("SDK loads both entries, scaffold RPC and single CLI registry", async () => {
  // mock: external boundary — BB SDK host; its real SQLite storage is used.
  const { bb, harness } = createFakePluginHost({ pluginId: "evc-keep" });
  try {
    plugin(bb);
    expect(await harness.callRpc("scaffold", {})).toEqual({ status: "scaffold", modules: moduleIds });
    const result = await harness.runCli(["scaffold"]);
    expect(result.exitCode).toBe(0);
    expect(JSON.parse(result.stdout).modules).toEqual(moduleIds);
    const ui = await loadPluginApp(app);
    expect(ui.navPanels.map(panel => panel.id)).toEqual(["keep"]);
    expect(ui.tabs.map(tab => tab.id)).toEqual(["inventory-metadata", "keep"]);
  } finally { await harness.dispose(); }
});

test.each([
  ["org", org],
  ["proj", "12345678-1234-4234-9234-123456789abd"],
])("CLI reads the approved %s scope using the pinned Keep metadata contract", async (level, scopeId) => {
  // Wire fields from Keep 34f986bacd2a78c834df591ba730deaf5ba5c8cd, plus synthetic leak probes.
  const f = fixture(), c = canary(), probe = c.forms[0], scope = `${level}:${scopeId}`;
  const id = "12345678-1234-4234-9234-123456789abe";
  const base = `/orgs/${org}/secrets`;
  const created_at = "2026-11-28T12:00:00.123456Z";
  const secret = { id, scope, name: "BBK_METADATA_FIXTURE", class: "dev", type: "generic",
    store: { id: "12345678-1234-4234-9234-123456789abf", name: "fixture", provider: "builtin" },
    created_at, updated_at: created_at, expires_at: null, rotate_every: null, rotation_due_at: null };
  const version = { version: "v1", created_at, status: "current" };
  const carrier = { id: "12345678-1234-4234-9234-123456789ab0", secret_id: id, host: "fixture",
    target: { kind: "file", path: "/synthetic" }, status: "registered", fingerprint_match: true };
  const routes = new Map<string, unknown>([
    [`${base}?scope_level=${level}&scope_id=${scopeId}`, [{ ...secret, provider_ref: probe, value: probe }]],
    [`${base}/${id}/versions`, [{ ...version, fingerprint: probe, length: 99 }]],
    [`${base}/${id}/carriers`, [{ ...carrier, org_id: org, version: "v1", provenance: "deployment",
      target: { ...carrier.target, field: "fixture", value: probe } }]],
  ]);
  const requested: string[] = [];
  const http: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    if (!url.pathname.startsWith("/orgs/")) return f.transport(input, init);
    const path = url.pathname + url.search;
    requested.push(path);
    if (url.origin !== origin || new Headers(init?.headers).get("Authorization") !== `Bearer ${f.approved().token}`)
      return new Response(null, { status: 401 });
    return routes.has(path) ? Response.json(routes.get(path)) : new Response(null, { status: 400 });
  };
  expect(c.detects([...routes.values()]), "leak probe positive control").toBe(true);
  const root = await mkdtemp(join(tmpdir(), "keep-metadata-contract-")), dataDir = join(root, "profile");
  await mkdir(dataDir);
  const { bb, harness } = createFakePluginHost({ pluginId: "evc-keep", dataDir });
  vi.stubEnv("KEEP_BB_CREDENTIAL_DIRECTORY", join(root, "credentials"));
  vi.stubGlobal("fetch", http);
  const clock = vi.spyOn(Date, "now").mockImplementation(f.now);
  try {
    plugin(bb);
    expect((await harness.runCli(["login", "--url", origin])).exitCode).toBe(0);
    f.advance(5000);
    f.setPoll({ ...f.approved(), scope });
    const status = await harness.runCli(["status"]);
    expect(status.exitCode).toBe(0);
    expect(JSON.parse(status.stdout)).toMatchObject({ status: "connected", org_id: org, scope });

    const result = await harness.runCli(["secrets", "--json"]);
    expect(c.detects([result, harness.logEntries, harness.realtimeSignals]), "CLI metadata leaked").toBe(false);
    f.clean([status, result, harness.logEntries, harness.realtimeSignals]);
    expect(result.exitCode, "secrets --json must succeed after approval").toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({ items: [{ ...secret, versions: [version], carriers: [carrier] }] });
    expect(requested.sort()).toEqual([...routes.keys()].sort());
  } finally {
    clock.mockRestore();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    await harness.dispose();
    await rm(root, { recursive: true, force: true });
  }
});

test("typed HTTP methods project nested metadata and keep credentials in headers only", async () => {
  const c = canary();
  let count = 0;
  // mock: external boundary — Keep HTTP; no business service or database replaced.
  const fetcher: typeof fetch = async (input, init) => {
    count++;
    expect(String(input).includes(c.forms[0])).toBe(false);
    expect(init?.redirect).toBe("error");
    expect(init?.cache).toBe("no-store");
    expect(init?.headers && (init.headers as Record<string, string>).Authorization === `Bearer ${c.forms[0]}`).toBe(true);
    const url = new URL(String(input));
    const path = url.pathname;
    let data: unknown;
    if (path.endsWith("/versions")) data = [{ version: "v1", status: "current", fingerprint: c.forms[1], length: 99 }];
    else if (path.endsWith("/carriers")) data = [{ id: "c", secret_id: "s", runner_id: "r", host: "test", target: { kind: "env-file", path: "/synthetic", credential: c.forms[0] }, status: "registered" }];
    else if (path.endsWith("/runners")) data = { items: [{ id: "r", name: "runner", host: "test", status: "online" }] };
    else if (path.includes("/deployments/")) data = { ok: true, request_id: "q" };
    else if (path.endsWith("/secrets")) {
      expect(Object.fromEntries(url.searchParams)).toEqual({ scope_level: "org", scope_id: "org" });
      data = [{ id: "s", name: "test", value: c.forms[0] }];
    }
    else data = { id: "s", name: "test", value: c.forms[0] };
    return Response.json(Array.isArray(data) ? data : { ...data as object, credential: c.forms[0], fingerprint: c.forms[1], length: 99 });
  };
  const client = new KeepClient({ baseUrl: "https://keep.invalid", credential: async () => c.forms[0], fetch: fetcher });
  const results = await Promise.all([client.secrets("org"), client.secret("org", "s"), client.versions("org", "s"),
    client.carriers("org", "s"), client.runners("org"), client.deployment("q")]);
  expect(count).toBe(6);
  expect(c.detects(results), "HTTP projection leaked").toBe(false);
  expect(results[0].items.length).toBe(1);
});

test("HTTP failures never retain bodies, headers, parser values or upstream errors", async () => {
  const c = canary();
  const failures: (typeof fetch)[] = [
    async () => new Response(c.forms[0], { status: 401, headers: { "X-Error": c.forms[0] } }),
    async () => { throw new Error(c.forms[0]); },
    async () => Response.json({ value: c.forms[0] }),
    async () => new Response(c.forms[0]),
  ];
  for (const fetcher of failures) {
    const client = new KeepClient({ baseUrl: "https://keep.invalid", credential: async () => c.forms[0], fetch: fetcher });
    let error: unknown;
    try { await client.secrets("org"); } catch (caught) { error = caught; }
    expect(String(error) === "KeepError: request_failed", "fixed HTTP error code").toBe(true);
    expect(c.detects([String(error), error])).toBe(false);
  }
  for (const baseUrl of ["", "http://keep.invalid", "https://user:pass@keep.invalid", "https://keep.invalid/?token=synthetic", "https://keep.invalid/#fragment"]) {
    expect(() => new KeepClient({ baseUrl, credential: async () => "" })).toThrow("configuration");
  }
});

test("KeepClient composes caller signal with a 15s timeout", async () => {
  const timeoutController = new AbortController();
  const timeoutSpy = vi.spyOn(AbortSignal, "timeout").mockImplementation(ms => {
    expect(ms).toBe(15_000);
    return timeoutController.signal;
  });
  const seenSignals: (AbortSignal | null | undefined)[] = [];
  const fetcher: typeof fetch = (_input, init) => {
    seenSignals.push(init?.signal);
    if (seenSignals.length === 1) return Promise.resolve(Response.json([{ id: "s", name: "test" }]));
    if (seenSignals.length === 2) {
      timeoutController.abort(new DOMException("Timed out", "TimeoutError"));
      return Promise.reject(init?.signal?.reason);
    }
    return new Promise((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => reject(init.signal?.reason), { once: true });
    });
  };
  try {
    const client = new KeepClient({ baseUrl: "https://keep.invalid", credential: async () => "token", fetch: fetcher });
    const caller = new AbortController();
    await client.secrets("org", caller.signal);
    expect(seenSignals[0]).toBeDefined();
    expect(seenSignals[0]).not.toBe(caller.signal);
    expect(seenSignals[0]?.aborted).toBe(false);

    await expect(client.secrets("org", caller.signal)).rejects.toThrow("request_failed");
    expect(seenSignals[1]?.aborted).toBe(true);
    expect(caller.signal.aborted).toBe(false);

    const nextTimeout = new AbortController();
    timeoutSpy.mockReturnValue(nextTimeout.signal);
    const caller2 = new AbortController();
    const pending = client.secrets("org", caller2.signal);
    await vi.waitFor(() => expect(seenSignals.length).toBe(3));
    caller2.abort();
    await expect(pending).rejects.toThrow("request_failed");
    expect(seenSignals[2]?.aborted).toBe(true);
    expect(nextTimeout.signal.aborted).toBe(false);
  } finally {
    timeoutSpy.mockRestore();
  }
});

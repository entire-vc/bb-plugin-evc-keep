import { expect, test, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import { defineCli } from "@get-bb/plugin-sdk";
import { KeepClient } from "../../../client/http";
import { CatalogCoordinator } from "../../../client/catalog-cache";
import { SdkAdapter } from "../../../sdk";
import { setup } from "../server";
import { keepMapping } from "../../mapping/worker";
import { canary } from "../../../../test/canary";
import { connect, fixture as connectionFixture } from "../../connection/test/fixture";
import { fixture } from "./fixture";
import type { SharedServices } from "../../../module";

test("HTTP through RPC and real CLI parser projects all six canaries, stores only settings, and fixes failures", async () => {
  const c = canary(), data = fixture();
  const { bb, harness } = createFakePluginHost({ pluginId: "evc-keep" });
  let form = c.forms[0], fail = false, reads = 0;
  // mock: external boundary — Keep HTTP, including metadata owned by the request provider.
  const http: typeof fetch = async input => {
    reads++;
    if (fail) throw new Error(form);
    const path = new URL(String(input)).pathname;
    const item = data.items.find(s => path.includes(`/secrets/${s.id}/`));
    const items = path.endsWith("/versions") ? item!.versions.map(v => ({ ...v, fingerprint: form, length: 99 })) :
      path.endsWith("/carriers") ? item!.carriers.map(v => ({ ...v, target: { ...v.target, credential: form }, value: form })) :
      path.endsWith("/requests") ? data.requests.map(r => ({ ...r, credential: form })) : data.items.map(s => ({ ...s, value: form }));
    return Response.json(path.endsWith("/requests") ? { items, token: form } : items);
  };
  const client = new KeepClient({ baseUrl: "https://keep.invalid", credential: async () => c.forms[0], fetch: http });
  const module = setup({ host: bb, adapter: new SdkAdapter(bb), client: options => new KeepClient(options), services: {
    connection: { client: async () => client, organization: async () => "org", origin: async () => "https://keep.invalid" },
    inventoryRequests: { list: async () => (await http("https://keep.invalid/requests")).json() },
  } });
  bb.cli.register(defineCli({ name: "keep", summary: "Keep metadata", commands: module.commands! }));
  try {
    for (form of c.forms) {
      const rpc = await harness.callRpc("inventory", {});
      const outputs = [];
      for (const args of [["secrets"], ["secrets", "--json"], ["requests"], ["requests", "--json"]]) {
        const output = await harness.runCli(args);
        expect(output.exitCode).toBe(0); outputs.push(output);
        expect(output.stdout.includes(args[0] === "secrets" ? "Database" : "request-pending")).toBe(true);
      }
      expect(c.detects([rpc, outputs, harness.logEntries, harness.realtimeSignals]), "inventory RPC/CLI/log leak").toBe(false);
    }
    expect(reads).toBeGreaterThan(20);
    const catalogReads = reads;
    expect(await harness.callRpc("inventorySettings", { reminderDays: 7, location: "sidebar" })).toEqual({ reminderDays: 7, location: "sidebar" });
    expect(await harness.callRpc("inventoryViewSettings", {})).toEqual({ reminderDays: 7, location: "sidebar" });
    const acceptedUnknown = await harness.callRpc("inventoryViewSettings", { credential: c.forms[0] }).then(() => true, () => false);
    expect(acceptedUnknown).toBe(false);
    expect(reads).toBe(catalogReads);
    const configured = (await harness.callRpc("inventory", {})) as { settings: unknown };
    expect(c.detects(configured), "settings storage leak").toBe(false);
    expect(configured.settings).toEqual({ reminderDays: 7, location: "sidebar" });
    await expect(harness.callRpc("inventorySettings", { reminderDays: -1, location: "panel" })).rejects.toThrow();
    await expect(harness.callRpc("inventorySettings", { reminderDays: 7, location: "sidebar", credential: c.forms[0] })).rejects.toThrow();
    fail = true;
    for (form of c.forms) {
      await expect(harness.callRpc("inventory", {})).rejects.toThrow("request_failed");
      for (const args of [["secrets"], ["secrets", "--json"], ["requests"], ["requests", "--json"]]) {
        const output = await harness.runCli(args);
        expect(output.exitCode).toBe(1);
        expect(output.stderr).toBe("request_failed");
        expect(c.detects(output), "CLI stderr leak").toBe(false);
      }
      expect(c.detects([harness.logEntries, harness.realtimeSignals]), "error log leak").toBe(false);
    }
  } finally { await harness.dispose(); }
});

test("missing connection or request capability fails closed without pretending an empty success", async () => {
  const { bb, harness } = createFakePluginHost({ pluginId: "evc-keep" });
  const services: SharedServices = {};
  try {
    const module = setup({ host: bb, adapter: new SdkAdapter(bb), client: options => new KeepClient(options), services });
    bb.cli.register(defineCli({ name: "keep", summary: "Keep metadata", commands: module.commands! }));
    expect(await harness.runCli(["secrets"])).toMatchObject({ exitCode: 1, stderr: "request_failed" });
    await expect(harness.callRpc("inventory", {})).rejects.toThrow("request_failed");
    // mock: external boundary — an accessible Keep API with an empty secret list.
    const client = new KeepClient({ baseUrl: "https://keep.invalid", credential: async () => "synthetic",
      fetch: async () => Response.json([]) });
    services.connection = { client: async () => client, organization: async () => "org" };
    expect(await harness.runCli(["requests"])).toMatchObject({ exitCode: 1, stderr: "requests_unavailable" });
    expect(await harness.runCli(["secrets"])).toMatchObject({ exitCode: 0, stdout: "No secrets" });
  } finally { await harness.dispose(); }
});

test("Inventory RPC returns only disconnected status before approval and after logout", async () => {
  const { bb, harness } = createFakePluginHost({ pluginId: "evc-keep" });
  const f = connectionFixture();
  try {
    const module = setup({ host: bb, adapter: new SdkAdapter(bb), client: options => new KeepClient(options),
      services: { connection: f.engine } });
    bb.cli.register(defineCli({ name: "keep", summary: "Keep metadata", commands: module.commands! }));

    const expectDisconnected = async () => {
      const result = await harness.callRpc("inventory", {}).catch(() => undefined);
      expect(result).toEqual({ status: "disconnected" });
      f.clean(result);
      expect(await harness.runCli(["secrets", "--json"])).toMatchObject({ exitCode: 1, stderr: "request_failed" });
    };
    await expectDisconnected();
    expect(f.observations().inventoryRequests).toBe(0);

    await connect(f);
    expect(await harness.callRpc("inventory", {})).toMatchObject({ items: [], requests: [], requestsAvailable: false });
    expect(f.observations()).toMatchObject({ inventoryRequests: 1, authenticated: true });

    await f.engine.logout();
    await expectDisconnected();
    expect(f.observations().inventoryRequests).toBe(1);
  } finally { await harness.dispose(); }
});

test("skips redundant version calls when current_version is set and exposes current version in CLI", async () => {
  const { bb, harness } = createFakePluginHost({ pluginId: "evc-keep" });
  const calls: string[] = [];
  const http: typeof fetch = async input => {
    const path = new URL(String(input)).pathname;
    calls.push(path);
    if (path.endsWith("/secrets")) {
      return Response.json([
        { id: "sec-with-ver", name: "WITH_VER", current_version: "v9" },
        { id: "sec-without-ver", name: "WITHOUT_VER" },
      ]);
    }
    if (path.endsWith("/sec-without-ver/versions")) {
      return Response.json([{ version: "v4", status: "current" }]);
    }
    if (path.endsWith("/carriers")) {
      return Response.json([]);
    }
    throw new Error(`unexpected path ${path}`);
  };
  const client = new KeepClient({ baseUrl: "https://keep.invalid", credential: async () => "synthetic", fetch: http });
  const module = setup({ host: bb, adapter: new SdkAdapter(bb), client: o => new KeepClient(o), services: {
    connection: { client: async () => client, organization: async () => "org-1" },
  } });
  bb.cli.register(defineCli({ name: "keep", summary: "Keep metadata", commands: module.commands! }));
  try {
    const cli = await harness.runCli(["secrets"]);
    expect(cli.exitCode).toBe(0);
    expect(cli.stdout).toContain("WITH_VER\t-\tv9\t");
    expect(cli.stdout).toContain("WITHOUT_VER\t-\tv4\t");
    expect(calls).not.toContain("/orgs/org-1/secrets/sec-with-ver/versions");
    expect(calls).toContain("/orgs/org-1/secrets/sec-without-ver/versions");
  } finally { await harness.dispose(); }
});

test("25 secrets against burst-20 rate limiter produces 0 HTTP 429s, bounds concurrency, shares 30s cache, and invalidates cleanly", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  const orgId = randomUUID();
  const connectionId = randomUUID();
  let revision = randomUUID();
  const runnerId = randomUUID();
  let tokens = 20;
  let lastRefill = Date.now();
  let inFlight = 0;
  let maxInFlight = 0;
  let http429s = 0;
  let totalCatalogCalls = 0;

  const secretList = Array.from({ length: 25 }, (_, i) => ({
    id: `sec-${i}`,
    name: `SECRET_${i}`,
    class: "staging",
    ...(i < 15 ? { current_version: `v${i + 1}` } : {}),
  }));

  const http: typeof fetch = async input => {
    const url = new URL(String(input));
    const path = url.pathname;
    if (path.endsWith("/mappings")) {
      return Response.json({
        org_id: orgId, connection_id: connectionId, revision,
        host_id: "host-a", runner_id: runnerId, runner_status: "online",
        confirmed_at: "2026-12-11T00:00:00Z",
      });
    }
    totalCatalogCalls++;
    inFlight++;
    maxInFlight = Math.max(maxInFlight, inFlight);
    try {
      const now = Date.now();
      tokens = Math.min(20, tokens + (now - lastRefill) / 1000);
      lastRefill = now;
      if (tokens < 1) {
        http429s++;
        return new Response(JSON.stringify({ error_class: "rate_limited" }), { status: 429 });
      }
      tokens -= 1;
      if (path.endsWith("/secrets")) return Response.json(secretList);
      if (path.endsWith("/versions")) return Response.json([{ version: "v1", status: "current" }]);
      if (path.endsWith("/carriers")) {
        const secretId = path.split("/")[4];
        return Response.json([{
          id: `car-${secretId}`, secret_id: secretId, host: "host-a", runner_id: runnerId,
          target: { kind: "env-file", path: `/etc/${secretId}.env` }, status: "registered",
        }]);
      }
      return new Response(null, { status: 404 });
    } finally {
      inFlight--;
    }
  };

  const client = new KeepClient({
    baseUrl: "https://keep.invalid",
    metadataScope: { orgId, scope: `org:${orgId}` },
    credential: async () => "synthetic",
    fetch: http,
  });
  const catalog = new CatalogCoordinator();
  const connection = {
    client: async () => client,
    organization: async () => orgId,
    current: async () => ({ client, orgId, connectionId, revision, origin: "https://keep.invalid" }),
  };
  const { bb, harness } = createFakePluginHost({
    pluginId: "evc-keep",
    sdk: {
      threads: { get: ({ threadId }: { threadId: string }) => ({ id: threadId, environmentId: "env-a", hostId: "host-a" }) },
      environments: { get: ({ environmentId }: { environmentId: string }) => ({ id: environmentId, hostId: "host-a" }) },
    },
  });
  setup({ host: bb, adapter: new SdkAdapter(bb), client: o => new KeepClient(o), services: { connection, catalog } });
  const mapping = keepMapping(bb, connection, catalog);

  const pump = async <T>(promise: Promise<T>): Promise<T> => {
    let settled = false;
    void promise.then(() => { settled = true; }, () => { settled = true; });
    for (let i = 0; i < 120 && !settled; i++) {
      await vi.advanceTimersByTimeAsync(1000);
    }
    return promise;
  };

  try {
    const first = await pump(harness.callRpc("inventory", {})) as { items: unknown[] };
    expect(first.items).toHaveLength(25);
    expect(http429s).toBe(0);
    expect(maxInFlight).toBeLessThanOrEqual(3);
    // 1 secrets + 10 versions (15 skipped) + 25 carriers = 36 requests.
    expect(totalCatalogCalls).toBe(36);

    const callsAfterFirst = totalCatalogCalls;
    // Repeated inventory and thread machine reads within 30s use the cache.
    const second = await harness.callRpc("inventory", {}) as { items: unknown[] };
    expect(second.items).toHaveLength(25);
    const threadRead = await mapping.read("thread-a");
    expect(threadRead.secrets).toHaveLength(25);
    expect(totalCatalogCalls).toBe(callsAfterFirst);

    // Explicit invalidation (e.g., on delivery/disconnect) clears cache.
    catalog.invalidate({ origin: "https://keep.invalid", orgId, connectionId, revision });
    await pump(harness.callRpc("inventory", {}));
    expect(totalCatalogCalls).toBe(callsAfterFirst + 36);
    expect(http429s).toBe(0);

    // Revision change misses old cache key.
    const callsBeforeRevision = totalCatalogCalls;
    revision = randomUUID();
    await pump(harness.callRpc("inventory", {}));
    expect(totalCatalogCalls).toBe(callsBeforeRevision + 36);
    expect(http429s).toBe(0);

    // TTL expiry after 30s refreshes metadata.
    const callsBeforeTtl = totalCatalogCalls;
    await vi.advanceTimersByTimeAsync(30_001);
    await pump(harness.callRpc("inventory", {}));
    expect(totalCatalogCalls).toBe(callsBeforeTtl + 36);
    expect(http429s).toBe(0);
  } finally {
    vi.useRealTimers();
    await harness.dispose();
  }
});

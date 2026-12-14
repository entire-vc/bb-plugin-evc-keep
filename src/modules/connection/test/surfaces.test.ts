import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import { defineCli } from "@get-bb/plugin-sdk";
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import { SdkAdapter } from "../../../sdk";
import { KeepClient } from "../../../client/http";
import type { SharedServices } from "../../../module";
import { registerConnection, setup } from "../server";
import { fixture, origin, org } from "./fixture";

function host(worker?: ReturnType<typeof fixture>["engine"], dataDir?: string) {
  // mock: external BB host; its native SQLite handle is opened below, not mocked.
  const { bb, harness } = createFakePluginHost({ pluginId: "evc-keep", dataDir });
  const services: SharedServices = {};
  const context = { host: bb, adapter: new SdkAdapter(bb), services, client: (options: ConstructorParameters<typeof KeepClient>[0]) => new KeepClient(options) };
  const module = worker ? registerConnection(context, worker) : setup(context);
  bb.cli.register(defineCli({ name: "keep", summary: "Keep", commands: module.commands! }));
  return { bb, harness, services };
}
test("CLI/RPC lifecycle exposes only safe status; protected slot is excluded from dumps", async () => {
  const f = fixture(), { bb, harness, services } = host(f.engine);
  try {
    const cli = await harness.runCli(["login", "--url", origin]);
    expect(cli.exitCode).toBe(0); expect(JSON.parse(cli.stdout).status).toBe("pending");
    const pending = await harness.callRpc("connectionStatus", {});
    f.advance(5000); f.setPoll(f.approved());
    const approved = await harness.runCli(["status"]);
    expect(JSON.parse(approved.stdout).status).toBe("connected");
    expect(await services.connection!.organization()).toBe(org);
    expect(await (await services.connection!.client()).secrets(org)).toEqual({ items: [] });
    expect(harness.registrations.rpcMethods.sort()).toEqual(["connectionLogout", "connectionPoll", "connectionStart", "connectionStatus"]);
    expect(harness.registrations.agentTools).toHaveLength(0);
    expect(harness.realtimeSignals).toHaveLength(0); expect(harness.logEntries).toHaveLength(0);
    const kv = await bb.storage.kv.list(); expect(kv).toEqual([]);
    const tables = bb.storage.database().prepare("SELECT name FROM sqlite_master WHERE type='table'").all();
    expect(tables).toEqual([]);
    expect(harness.registrations.settingsDescriptors).toEqual({});
    const disconnected = await harness.callRpc("connectionLogout", {});
    expect(disconnected).toEqual({ status: "disconnected" });
    expect(f.observations()).toMatchObject({ revoked: true, hasStored: false });
    f.clean([cli, pending, approved, disconnected, harness.realtimeSignals, harness.logEntries,
      harness.registrations.settingsDescriptors, kv, tables]);
  } finally { await harness.dispose(); }
});
test("CLI login accepts an explicit HTTPS address without token input or a default address", async () => {
  const f = fixture(), { harness } = host(f.engine);
  try {
    expect((await harness.runCli(["login"])).exitCode).toBe(1);
    expect((await harness.runCli(["login", "--url", origin, "--token", "synthetic"])).exitCode).toBe(1);
    expect((await harness.runCli(["login", "--url", "http://keep.example.test"])).exitCode).toBe(1);
    expect((await harness.runCli(["login", "--url", origin])).exitCode).toBe(0);
    await expect(harness.callRpc("connectionStart", { origin, label: "BB", token: "synthetic" })).rejects.toThrow();
    expect((await harness.runCli(["logout"])).exitCode).toBe(0);
    expect(await f.engine.status()).toEqual({ status: "disconnected" });
  } finally { await harness.dispose(); }
});
test("the normal worker entrypoint restores its own profile, with no BB credential write surface", async () => {
  const root = await mkdtemp(join(tmpdir(), "keep-connection-"));
  const profile = join(root, "bb-profile"), otherProfile = join(root, "bb-other");
  await Promise.all([mkdir(profile), mkdir(otherProfile)]);
  const f = fixture();
  vi.stubEnv("KEEP_BB_CREDENTIAL_DIRECTORY", join(root, "credentials"));
  vi.stubGlobal("fetch", f.transport);
  const clock = vi.spyOn(Date, "now").mockImplementation(f.now);
  const first = host(undefined, profile);
  let restarted: ReturnType<typeof host> | undefined, other: ReturnType<typeof host> | undefined;
  try {
    expect((await first.harness.runCli(["login"])).exitCode).toBe(1);
    const invalidSettings: Record<string, string>[] = [
      { keep_origin: "http://keep.example.test" }, { keep_origin: "keep://synthetic" }, { token: "synthetic" },
    ];
    for (const invalid of invalidSettings) {
      expect(await first.harness.setSettings(invalid).then(() => true, () => false)).toBe(false);
    }
    await first.harness.setSettings({ keep_origin: origin });
    const login = await first.harness.runCli(["login"]);
    expect(login.exitCode).toBe(0);
    f.advance(5000); f.setPoll(f.approved());
    const approved = await first.harness.callRpc("connectionPoll", {});
    expect(approved).toMatchObject({ status: "connected" });
    const firstKeys = await first.bb.storage.kv.list();
    const firstValues = await Promise.all(firstKeys.map(key => first.bb.storage.kv.get(key)));
    f.clean([first.harness.logEntries, first.harness.registrations.settingsDescriptors, firstValues]);
    await first.harness.dispose();
    restarted = host(undefined, profile);
    other = host(undefined, otherProfile);
    const manual = await restarted.harness.runCli(["login", "--url", origin, "--token", "synthetic"]);
    expect(manual.exitCode).toBe(1);
    await expect(restarted.harness.callRpc("connectionStart", { origin, label: "BB", token: "synthetic" })).rejects.toThrow();
    expect(await restarted.services.connection?.organization()).toBe(org);
    const restored = await restarted.harness.callRpc("connectionStatus", {});
    expect(restored).toEqual(approved);
    const isolated = await other.harness.callRpc("connectionStatus", {});
    expect(isolated).toEqual({ status: "disconnected" });
    expect((await other.harness.runCli(["logout"])).exitCode).toBe(0);
    expect(await (await restarted.services.connection!.client()).secrets(org)).toEqual({ items: [] });
    const settings = restarted.harness.registrations.settingsDescriptors;
    const kv = await restarted.bb.storage.kv.list();
    const database = restarted.bb.storage.database().prepare("SELECT name FROM sqlite_master WHERE type='table'").all();
    expect(Object.keys(settings)).toEqual(["keep_origin"]);
    expect(kv).toEqual([]);
    expect(database).toEqual([]);
    const logout = await restarted.harness.runCli(["logout"]);
    expect(logout.exitCode).toBe(0);
    expect(f.observations()).toMatchObject({ revoked: true, revokeCount: 1 });
    expect(await restarted.harness.callRpc("connectionStatus", {})).toEqual({ status: "disconnected" });
    f.clean([login, approved, manual, restored, isolated, settings, kv, database, logout,
      restarted.harness.logEntries, restarted.harness.realtimeSignals, restarted.harness.registrations.agentTools]);
  } finally {
    await Promise.all([restarted ? undefined : first.harness.dispose(), restarted?.harness.dispose(), other?.harness.dispose()]);
    clock.mockRestore();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    await rm(root, { recursive: true, force: true });
  }
});
test("RPC and CLI network failures do not carry upstream details", async () => {
  const f = fixture(), { harness } = host(f.engine); f.setNetworkError();
  try {
    const cli = await harness.runCli(["login", "--url", origin]);
    expect(cli.exitCode).toBe(1); expect(cli.stderr).toBe("request_failed");
    const error = await harness.callRpc("connectionStart", { origin, label: "BB" })
      .then(() => new Error("unexpected success"), error => error as Error);
    f.clean([cli, String(error), harness.logEntries]);
    expect(String(error).includes("request_failed")).toBe(true);
  } finally { await harness.dispose(); }
});

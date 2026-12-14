import { z } from "zod";
import type { ModuleContext, ModuleSetup } from "../../module";
import { KeepError, project } from "../../client/projection";
import { CatalogCoordinator, mapConcurrent, type CatalogKey } from "../../client/catalog-cache";
import { inventoryContract, itemSchema, requestsSchema, settingsSchema, safeInventory, type Settings } from "./model";

declare module "../../module" {
  interface SharedServices { inventoryRequests?: { list(signal?: AbortSignal): Promise<unknown> } }
}
export function createReader(ctx: ModuleContext) {
  const settings = ctx.host.settings.define({
    inventoryReminderDays: { type: "number", label: "Remind before expiry (days)", default: 14,
      experimental_schema: z.number().int().min(0).max(3650) },
    inventoryLocation: { type: "select", label: "Open metadata in", options: ["panel", "sidebar", "external"], default: "panel" },
  });
  async function readSettings() {
    const configured = await settings.get();
    return { reminderDays: configured.inventoryReminderDays, location: configured.inventoryLocation };
  }
  async function read(signal?: AbortSignal) {
    const connection = ctx.services.connection;
    if (!connection) throw new KeepError("configuration");
    const client = await connection.client(signal);
    const [org, configured] = await Promise.all([connection.organization(), readSettings()]);
    const snap = await connection.current?.(signal).catch(() => undefined);
    const catalog = ctx.services.catalog ?? (ctx.services.catalog = new CatalogCoordinator());
    const key: CatalogKey | undefined = snap && snap.orgId === org
      ? { origin: snap.origin, orgId: snap.orgId, connectionId: snap.connectionId, revision: snap.revision }
      : undefined;
    const bucket = key ? undefined : catalog.newEphemeralBucket();
    const secrets = await catalog.secrets(client, org, key, signal, bucket);
    // Bound concurrency and avoid redundant version lookups when current_version is present.
    const items = await mapConcurrent(secrets, catalog.concurrency, async s => {
      const [versions, carriers] = await Promise.all([
        s.current_version ? Promise.resolve([]) : catalog.versions(client, org, s.id, key, signal, bucket),
        catalog.carriers(client, org, s.id, key, signal, bucket),
      ]);
      return { ...s, versions, carriers };
    }, signal);
    const requests = ctx.services.inventoryRequests ? project(requestsSchema, await ctx.services.inventoryRequests.list(signal)).items : [];
    return safeInventory({ items, requests, requestsAvailable: !!ctx.services.inventoryRequests,
      consoleOrigin: snap?.origin ?? await connection.origin?.() ?? null,
      settings: configured });
  }
  async function save(value: Settings) {
    const safe = project(settingsSchema, value);
    await settings.experimental_set({ inventoryReminderDays: safe.reminderDays, inventoryLocation: safe.location });
    return safe;
  }
  return { read, readSettings, save };
}
export const setup: ModuleSetup = ctx => {
  const reader = createReader(ctx);
  ctx.adapter.rpc("inventory", inventoryContract.inventory.input, inventoryContract.inventory.output, async (_, signal) => {
    try { return await reader.read(signal); }
    catch (error) {
      if (error instanceof KeepError && error.code === "disconnected") return { status: "disconnected" };
      throw error;
    }
  });
  ctx.adapter.rpc("inventoryViewSettings", inventoryContract.inventoryViewSettings.input, inventoryContract.inventoryViewSettings.output,
    () => reader.readSettings());
  ctx.adapter.rpc("inventorySettings", settingsSchema.strict(), settingsSchema, value => reader.save(value));
  const command = (requests: boolean) => ({ summary: requests ? "List my delivery requests" : "List secret metadata",
    options: { json: { type: "boolean" as const, description: "Print metadata as JSON" } },
    run: async (input: { options: Record<string, unknown> }, cli: { signal?: AbortSignal }) => {
      try {
        const data = await reader.read(cli.signal);
        if (requests && !data.requestsAvailable) return { exitCode: 1, stderr: "requests_unavailable" };
        if (input.options.json) return requests ? ctx.adapter.cli(requestsSchema, { items: data.requests }) :
          ctx.adapter.cli(z.object({ items: z.array(itemSchema) }), { items: data.items });
        const lines = requests ? data.requests.map(r => [r.request_id, r.approval?.status ?? (r.ok ? "delivered" : "error"), r.version ?? "-"].join("\t")) :
          data.items.map(s => {
            const currentVersion = s.current_version ?? s.versions.find(v => v.status === "current")?.version;
            return [s.name, s.class ?? "-", currentVersion ?? "not set", s.rotation_due_at ?? s.expires_at ?? "-", s.carriers.length].join("\t");
          });
        return { exitCode: 0, stdout: lines.join("\n") || (requests ? "No requests" : "No secrets") };
      } catch { return { exitCode: 1, stderr: "request_failed" }; }
    },
  });
  return { id: "inventory", commands: { secrets: command(false), requests: command(true) } };
};

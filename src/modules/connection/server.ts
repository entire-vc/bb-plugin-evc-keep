import type { ModuleContext, ModuleSetup } from "../../module";
import { z } from "zod";
import { checkedOrigin, connectionRpc, type ConnectionStatus } from "./contracts";
import { ConnectionEngine } from "./engine";
import { connectionCommands } from "./cli";
import { createCredentialStore } from "./credential-store";

export function registerConnection(ctx: ModuleContext, worker: ConnectionEngine,
  readOrigin: () => Promise<string | undefined> = async () => undefined) {
  ctx.services.connection ??= worker;
  worker.setInvalidator(() => ctx.services.catalog?.invalidate());
  for (const name of Object.keys(connectionRpc) as (keyof typeof connectionRpc)[]) {
    const { input, output } = connectionRpc[name];
    ctx.adapter.rpc<unknown, ConnectionStatus>(name, input, output, async (value, signal) => {
      if (name === "connectionStart") return worker.start(value, signal);
      if (name === "connectionPoll") return worker.poll(signal);
      if (name === "connectionLogout") return worker.logout();
      return worker.status();
    });
  }
  return { id: "connection" as const, commands: connectionCommands(worker, readOrigin) };
}
export const setup: ModuleSetup = ctx => {
  const settings = ctx.host.settings.define({ keep_origin: { type: "string", label: "Keep address",
    experimental_schema: z.string().refine(value => {
      try { checkedOrigin(value); return true; }
      catch { return false; }
    }, "Enter an HTTPS origin") } });
  const store = createCredentialStore(() => ctx.host.server.experimental_dataDir, ctx.host.pluginId);
  return registerConnection(ctx, new ConnectionEngine(store), async () => (await settings.get()).keep_origin);
};

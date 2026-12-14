import type { BbPluginApi, PluginCliCommand } from "@get-bb/plugin-sdk";
import { defineCli } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { SdkAdapter } from "./sdk";
import { KeepClient } from "./client/http";
import { CatalogCoordinator } from "./client/catalog-cache";
import { scaffold } from "./client/schemas";
import { KeepError } from "./client/projection";
import { setup as connection } from "./modules/connection/server";
import { setup as inventory } from "./modules/inventory/server";
import { setup as delivery } from "./modules/delivery/server";
import { setup as tools } from "./modules/tools/server";
import { setup as thread } from "./modules/thread/server";
import { registerDeliveryConnection } from "./delivery-connection";
import type { SharedServices } from "./module";

export function registerServer(host: BbPluginApi, services: SharedServices = {}) {
  const adapter = new SdkAdapter(host);
  services.catalog ??= new CatalogCoordinator();
  registerDeliveryConnection({ services });
  const modules = [connection, inventory, delivery, tools, thread].map(setup =>
    setup({ host, adapter, services, client: options => new KeepClient(options) }));
  const state = () => ({ status: "scaffold" as const, modules: modules.map(module => module.id) });
  adapter.rpc("scaffold", z.object({}).strict(), scaffold, async () => state());
  const commands: Record<string, PluginCliCommand> = {
    scaffold: { summary: "Show loaded modules", run: () => adapter.cli(scaffold, state()) },
  };
  for (const module of modules) for (const [name, command] of Object.entries(module.commands ?? {})) {
    if (commands[name]) throw new KeepError("configuration");
    commands[name] = command;
  }
  host.cli.register(defineCli({ name: "keep", summary: "Keep metadata and delivery requests", commands }));
  adapter.log("loaded");
  return services;
}
export default function plugin(host: BbPluginApi) { registerServer(host); }

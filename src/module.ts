import type { BbPluginApi, PluginCliCommand } from "@get-bb/plugin-sdk";
import type { ComponentType } from "react";
import type { definePluginApp } from "@get-bb/plugin-sdk/app";
import type { SdkAdapter } from "./sdk";
import type { KeepClient, ClientOptions } from "./client/http";
import type { CatalogCoordinator } from "./client/catalog-cache";
import type { ConnectionSnapshot } from "./delivery-connection";

export const moduleIds = ["connection", "inventory", "delivery", "tools", "thread"] as const;
export type ModuleId = typeof moduleIds[number];
export interface ModuleContext {
  host: BbPluginApi; adapter: SdkAdapter; client(options: ClientOptions): KeepClient;
  services: SharedServices;
}
// Module augmentation adds capabilities without editing this registry.
export interface SharedServices { connection?: ConnectionProvider; runners?: RunnerResolver; catalog?: CatalogCoordinator }
export interface ServerModule { id: ModuleId; commands?: Record<string, PluginCliCommand> }
export type ModuleSetup = (ctx: ModuleContext) => ServerModule;
export interface PanelProps { threadId?: string; view?: string; secretId?: string }
export type ModulePanel = ComponentType<PanelProps>;
export type AppSetup = Parameters<typeof definePluginApp>[0];
export interface ConnectionProvider {
  client(signal?: AbortSignal): Promise<KeepClient>;
  organization(): Promise<string>;
  current?(signal?: AbortSignal): Promise<ConnectionSnapshot>;
  origin?(): Promise<string>;
}
export interface RunnerResolver {
  resolve(ctx: { threadId: string; signal?: AbortSignal }): Promise<{ threadId: string; hostId: string; runnerId: string }>;
}

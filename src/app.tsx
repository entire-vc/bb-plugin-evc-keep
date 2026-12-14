import { useEffect, useState } from "react";
import { definePluginApp, type ExperimentalThreadTabProps, type PluginNavPanelProps } from "@get-bb/plugin-sdk/app";
import { Panel as Connection } from "./modules/connection/ui";
import { Panel as Inventory } from "./modules/inventory/ui";
import { Panel as Thread } from "./modules/thread/ui";
import * as connectionApp from "./modules/connection/ui";
import * as inventoryApp from "./modules/inventory/ui";
import * as deliveryApp from "./modules/delivery/ui";
import * as toolsApp from "./modules/tools/ui";
import * as threadApp from "./modules/thread/ui";
import "./style.css";

const panels = { Connection, Inventory, Requests: Inventory, Rotation: Inventory };
export function KeepPanel({ subPath = "" }: Partial<PluginNavPanelProps>) {
  const [active, setActive] = useState<keyof typeof panels>("Connection");
  let secretId: string | undefined;
  try { if (subPath.startsWith("inventory/")) secretId = decodeURIComponent(subPath.slice(10)); } catch { /* Invalid route: show the list. */ }
  useEffect(() => { if (secretId) setActive("Inventory"); }, [secretId]);
  const Panel = panels[active];
  return <main className="keep-shell">
    <header><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 21V7l3-4h8l3 4v14H5ZM9 21v-6h6v6M8 8h2m4 0h2M8 11h2m4 0h2" /></svg>
      <div><h1>Keep</h1><p>Metadata and delivery requests</p></div></header>
    <nav aria-label="Keep sections">{(Object.keys(panels) as (keyof typeof panels)[]).map(name =>
      <button key={name} aria-current={active === name ? "page" : undefined} onClick={() => setActive(name)}>{name}</button>)}</nav>
    <section aria-label={active}><Panel view={active} secretId={secretId} /></section>
  </main>;
}
export default definePluginApp(app => {
  for (const module of [connectionApp, inventoryApp, deliveryApp, toolsApp, threadApp]) module.setupApp(app);
  app.slots.navPanel({ id: "keep", title: "Keep", path: "keep", icon: "evc-keep/keep", component: KeepPanel,
    experimental_useBadge: inventoryApp.useInventoryBadge });
  app.slots.experimental_tab({ id: "keep", title: "Keep", icon: "evc-keep/keep", layout: "padded",
    context: { kind: "thread" }, availability: "fixed", component: (props: ExperimentalThreadTabProps) => <Thread threadId={props.threadId} /> });
});

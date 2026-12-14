import { useEffect, useState } from "react";
import { experimental_useRpcQuery, experimental_useAppPanel, experimental_useFixedTabTarget, useBbNavigate, useRpc } from "@get-bb/plugin-sdk/app";
import type { ModulePanel, AppSetup } from "../../module";
import { badge, expiry, filterItems, safeInventory, inventoryContract, type Inventory, type Settings, type Item } from "./model";
import "./style.css";

function useInventory() {
  const query = experimental_useRpcQuery({ contract: inventoryContract, method: "inventory", input: {} });
  const disconnected = query.data && "status" in query.data;
  let data: Inventory | undefined;
  try { if (query.data && !disconnected && !query.error) data = safeInventory(query.data); } catch { /* Fixed message below. */ }
  const settings = experimental_useRpcQuery({ contract: inventoryContract, method: "inventoryViewSettings", input: {}, enabled: !!data });
  return { ...query, data: data && { ...data, settings: settings.data ?? data.settings }, refreshSettings: settings.refetch };
}
function useClock() {
  const [now, setNow] = useState(Date.now);
  useEffect(() => { const timer = setInterval(() => setNow(Date.now()), 60_000); return () => clearInterval(timer); }, []);
  return now;
}
export function useInventoryBadge() {
  const { data } = useInventory();
  const now = useClock(), count = data ? badge(data, now) : 0;
  return count ? { count, label: `${count} pending requests and expired secrets` } : null;
}
const date = (value?: string | null) => value ? new Date(value).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" }) : "Not set";
function ExternalLink({ href, children }: { href: string; children: React.ReactNode }) {
  // An explicit target is browser-owned, bypassing BB's embedded-browser preference.
  return <a href={href} target="_blank" rel="noopener noreferrer">{children}</a>;
}
function SecretCard({ item, now, days, origin, external, open }: { item: Item; now: number; days: number; origin: string | null; external: boolean; open(): void }) {
  const currentVersion = item.current_version ?? item.versions.find(v => v.status === "current")?.version;
  return <article className="keep-inventory-card">
    <header><div><h3>{item.name}</h3><span>{item.class ?? "Unclassified"} · {item.type ?? "Secret"}</span></div>
      <span className="keep-deadline" data-status={expiry(item, now, days)}>{expiry(item, now, days)}</span></header>
    <p>{item.description}</p>
    {!currentVersion && <p>Value not set — set it in Keep.</p>}
    <dl><div><dt>Current version</dt><dd>{currentVersion ?? "Not set"}</dd></div>
      <div><dt>Expires</dt><dd>{date(item.expires_at)}</dd></div><div><dt>Rotation due</dt><dd>{date(item.rotation_due_at)}</dd></div>
      <div><dt>Updated</dt><dd>{date(item.updated_at)}</dd></div></dl>
    <details><summary>Versions ({item.versions.length})</summary><ul>{item.versions.map(v =>
      <li key={v.version}>{v.version} · {v.status} · {date(v.created_at)}{v.created_by ? ` · ${v.created_by}` : ""}</li>)}</ul></details>
    <details open={item.carriers.some(c => c.fingerprint_match === false)}><summary>Carriers ({item.carriers.length})</summary>
      <ul>{item.carriers.map(c => <li key={c.id}><strong>{c.host}</strong> · {c.status}<br />{c.target.kind}: {c.target.path}
        <br />{c.fingerprint_match === false ? "Verification mismatch" : c.fingerprint_match === true ? "Verification matches" : "Not verified"} · {date(c.last_verified_at)}</li>)}</ul>
    </details>
    <footer>{external ? origin ? <ExternalLink href={`${origin}/console`}>Open metadata</ExternalLink> : <span>Connect to Keep to open its console.</span> :
      <button onClick={open}>Open metadata</button>}{origin && <ExternalLink href={`${origin}/console`}>Open in Keep</ExternalLink>}</footer>
  </article>;
}
export const Panel: ModulePanel = ({ view = "Inventory", secretId }) => {
  const query = useInventory(), now = useClock();
  const rpc = useRpc(), navigate = useBbNavigate(), panel = experimental_useAppPanel();
  const [search, setSearch] = useState(""), [klass, setClass] = useState(""), [host, setHost] = useState("");
  const [error, setError] = useState("");
  const data = query.data;
  if (!data) return <div className="keep-inventory" role="status"><p>{query.isLoading ? "Loading metadata…" : "Metadata unavailable. Connect to Keep or try again."}</p>
    <button disabled={query.isFetching} onClick={() => void query.refetch()}>Refresh metadata</button></div>;
  const save = async (settings: Settings) => {
    setError("");
    try { await rpc.call("inventorySettings", settings); await query.refreshSettings(); } catch { setError("Settings could not be saved."); }
  };
  const open = (item: Item) => {
    setError("");
    if (data.settings.location === "panel") navigate.toPluginPanel("keep", { subPath: `inventory/${item.id}` });
    else if (data.settings.location === "sidebar") {
      if (!panel.openTab({ tab: metadataTab, target: { secretId: item.id } }))
        setError("Sidebar unavailable on this surface. Open the Keep panel.");
    }
  };
  const items = filterItems(data.items, search, klass, host, view === "Rotation").filter(item => !secretId || item.id === secretId);
  const classes = [...new Set(data.items.map(s => s.class).filter(Boolean))].sort();
  const hosts = [...new Set(data.items.flatMap(s => s.carriers.map(c => c.host)))].sort();
  return <div className="keep-inventory">
    {secretId && <button onClick={() => navigate.toPluginPanel("keep")}>All secrets</button>}
    <div className="keep-inventory-toolbar"><span role="status">{badge(data, now)} pending requests and expired secrets</span>
      <button disabled={query.isFetching} onClick={() => void query.refetch()}>Refresh metadata</button></div>
    {error && <p role="alert">{error}</p>}
    <details className="keep-inventory-settings"><summary>View settings</summary>
      <label>Remind before expiry (days)<input type="number" min="0" max="3650" defaultValue={data.settings.reminderDays} key={data.settings.reminderDays}
        onBlur={e => { const days = e.currentTarget.valueAsNumber; if (Number.isInteger(days) && days >= 0 && days <= 3650) void save({ ...data.settings, reminderDays: days }); else setError("Enter days from 0 to 3650."); }} /></label>
      <label>Open metadata in<select value={data.settings.location} onChange={e => void save({ ...data.settings, location: e.target.value as Settings["location"] })}>
        <option value="panel">Panel</option><option value="sidebar">Sidebar</option><option value="external">External browser</option></select></label>
      {data.consoleOrigin && <ExternalLink href={`${data.consoleOrigin}/console`}>Open Keep console</ExternalLink>}
    </details>
    {view === "Requests" ? <section aria-label="Delivery requests">
      {!data.requestsAvailable ? <p>Delivery requests unavailable.</p> : data.requests.length === 0 ? <p>No delivery requests.</p> : data.requests.map(r =>
        <article className="keep-inventory-card" key={r.request_id}><h3>{r.request_id}</h3>
          <p>{r.approval?.status === "requested" ? "Waiting" : r.error_class ? "Error" : r.approval?.status === "rejected" ? "Denied" : r.approval?.status === "expired" ? "Expired" : r.ok ? "Delivered" : "Approved"} · {r.version}</p>
          {r.error_class && <p>{r.error_class}</p>}{r.approval?.url && <ExternalLink href={r.approval.url}>Open approval in Keep</ExternalLink>}</article>)}
    </section> : <>
      <div className="keep-inventory-filters"><label>Search<input type="search" value={search} onChange={e => setSearch(e.target.value)} /></label>
        <label>Class<select value={klass} onChange={e => setClass(e.target.value)}><option value="">All classes</option>{classes.map(c => <option key={c}>{c}</option>)}</select></label>
        <label>Host<select value={host} onChange={e => setHost(e.target.value)}><option value="">All hosts</option>{hosts.map(h => <option key={h}>{h}</option>)}</select></label></div>
      <p role="status">{items.length} of {data.items.length} secrets · earliest deadline first</p>
      {items.length ? items.map(item => <SecretCard key={item.id} item={item} now={now} days={data.settings.reminderDays} origin={data.consoleOrigin}
        external={data.settings.location === "external"} open={() => open(item)} />) : <p>No matching secrets. Adjust the filters.</p>}
    </>}
  </div>;
};
export const metadataTab = { id: "inventory-metadata", context: { kind: "nav-panel" as const, panelId: "keep" }, availability: "fixed" as const,
  experimental_target: { validate: (value: unknown): value is { secretId: string } =>
    typeof value === "object" && value !== null && Object.keys(value).length === 1 && "secretId" in value && typeof value.secretId === "string" && value.secretId.length > 0 } };
function Sidebar() {
  const target = experimental_useFixedTabTarget(metadataTab);
  return <Panel secretId={target?.target.secretId} />;
}
export const setupApp: AppSetup = app => {
  app.slots.experimental_tab({ title: "Keep metadata", icon: "evc-keep/keep", layout: "padded",
    ...metadataTab, component: Sidebar });
};

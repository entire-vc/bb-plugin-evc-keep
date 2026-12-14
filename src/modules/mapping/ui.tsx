import { useState } from "react";
import type { MappingView } from "./schemas";
export { mappingView, type MappingView } from "./schemas";

// A permission hint controls presentation only. The host must authorize writes.
export function MappingPanel({ machine, save }: { machine: MappingView; save(runnerId: string): Promise<void> }) {
  const [editing, setEditing] = useState(false), [selected, setSelected] = useState(machine.runnerId ?? "");
  const [query, setQuery] = useState(""), [busy, setBusy] = useState(false), [error, setError] = useState(false);
  const allowed = machine.canWrite;
  const active = machine.inventory.filter(item => item.status !== "revoked");
  const current = active.find(item => item.id === machine.runnerId);
  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (!allowed || busy || !active.some(item => item.id === selected)) return;
    setBusy(true); setError(false);
    try { await save(selected); setEditing(false); } catch { setError(true); }
    finally { setBusy(false); }
  }
  return <section className="keep-machine" aria-label="Thread machine">
    <div><span className="keep-caption">Thread machine</span><strong>{machine.hostId}</strong>
      <p>Runner: {current ? current.name : "machine not mapped"}</p></div>
    {allowed && !editing && <button onClick={() => setEditing(true)}>{current ? "Change runner" : "Map runner"}</button>}
    {!allowed && <p>Mapping is managed by a BB administrator.</p>}
    {allowed && editing && <form onSubmit={submit}>
      <label>Find runner<input value={query} onChange={event => setQuery(event.target.value)} /></label>
      <label>Keep runner<select value={selected} onChange={event => setSelected(event.target.value)} disabled={busy}>
        <option value="">Select runner</option>{active.filter(item => item.id === selected ||
          `${item.name} ${item.host}`.toLocaleLowerCase().includes(query.toLocaleLowerCase())).map(item =>
          <option key={item.id} value={item.id}>{item.name} · {item.host} ({item.status})</option>)}</select></label>
      {active.length === 0 && <p>No runners available in Keep.</p>}
      <div className="keep-actions"><button type="submit" disabled={busy || !selected}>{busy ? "Saving…" : "Save mapping"}</button>
        <button type="button" disabled={busy} onClick={() => setEditing(false)}>Cancel</button></div>
      {error && <p role="alert">Could not save mapping. Check permissions and try again.</p>}
    </form>}
  </section>;
}

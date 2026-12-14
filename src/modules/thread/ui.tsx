import { useEffect, useRef, useState } from "react";
import type { ModulePanel } from "../../module";
import { ConnectedThreadPanel } from "./context-ui";
import { project } from "../../client/projection";
import { MappingPanel, mappingView, type MappingView } from "../mapping/ui";
import { requestCard, threadView, type LedgerEntry, type RequestCard, type ThreadView } from "./schemas";
import "./ui.css";

// This external host binding is intentionally not installed by the current SDK.
// No generic client RPC or plugin metadata may manufacture host authority.
export interface ThreadUiApi {
  mapping(input: { threadId: string }, signal?: AbortSignal): Promise<unknown>;
  read(input: { threadId: string }, signal?: AbortSignal): Promise<unknown>;
  request(input: { threadId: string; requestId: string }, signal?: AbortSignal): Promise<unknown>;
  map(input: { threadId: string; runnerId: string }, signal?: AbortSignal): Promise<unknown>;
  openApproval(input: { threadId: string; requestId: string; target: "external" }, signal?: AbortSignal): Promise<void>;
}
const states = { submitting: "Preparing", submitted: "Sent to Keep", failed: "Submission failed" };
const approvalStates: Record<string, string> = { requested: "Awaiting approval", approved: "Approved", rejected: "Rejected", expired: "Expired" };
function RequestTile({ entry, hostId, threadId, api, signal }: { entry: LedgerEntry; hostId: string; threadId: string; api: ThreadUiApi; signal: AbortSignal }) {
  const [card, setCard] = useState<RequestCard>(), [busy, setBusy] = useState(false), [error, setError] = useState(false);
  async function action(kind: "status" | "approval") {
    setBusy(true); setError(false);
    try {
      if (kind === "approval") await api.openApproval({ threadId, requestId: entry.requestId, target: "external" }, signal);
      else {
        const result = project(requestCard, await api.request({ threadId, requestId: entry.requestId }, signal));
        if (result.request_id !== entry.requestId || result.host !== hostId) throw new Error();
        if (!signal.aborted) setCard(result);
      }
    } catch { if (!signal.aborted) setError(true); }
    finally { if (!signal.aborted) setBusy(false); }
  }
  const metadata = card ?? entry;
  const status = card ? (card.approval ? approvalStates[card.approval.status] ?? "Status unavailable" : card.ok ? "Completed" : "Error") : states[entry.state];
  return <article className="keep-request" aria-label={`Request ${entry.requestId}`}>
    <div className="keep-request-heading"><h3>{metadata.secret.name}</h3><span className="keep-request-state">{status}</span></div>
    <dl><div><dt>Class</dt><dd>{metadata.secret.class ?? "Not set"}</dd></div><div><dt>Host</dt><dd>{hostId}</dd></div>
      <div className="keep-path"><dt>Path</dt><dd><code>{metadata.target?.path ?? "Not set"}</code></dd></div></dl>
    <p className="keep-caption">{entry.operation === "verify" ? "Verify" : "Delivery"} · {entry.requestId}</p>
    <div className="keep-actions"><button className="keep-primary" disabled={busy || entry.state !== "submitted"} onClick={() => void action("approval")}>Open approval in Keep</button>
      <button disabled={busy || entry.state !== "submitted"} onClick={() => void action("status")}>Refresh status</button></div>
    {error && <p role="alert">Action failed. Check Keep access and try again.</p>}
  </article>;
}
function ThreadContent({ threadId, api }: { threadId: string; api: ThreadUiApi }) {
  const [machine, setMachine] = useState<MappingView>(), [view, setView] = useState<ThreadView>();
  const [error, setError] = useState(false), [loading, setLoading] = useState(true), [attempt, setAttempt] = useState(0);
  const [query, setQuery] = useState(""), [status, setStatus] = useState("");
  const pending = useRef<AbortController>(undefined);
  useEffect(() => {
    const controller = new AbortController(); pending.current = controller;
    setMachine(undefined); setView(undefined); setLoading(true); setError(false);
    void (async () => {
      try {
        const mapping = project(mappingView, await api.mapping({ threadId }, controller.signal));
        if (mapping.threadId !== threadId) throw new Error();
        if (controller.signal.aborted) return;
        setMachine(mapping);
        if (!mapping.runnerId) return;
        const result = project(threadView, await api.read({ threadId }, controller.signal));
        if (result.threadId !== threadId || result.hostId !== mapping.hostId || result.runnerId !== mapping.runnerId) throw new Error();
        if (!controller.signal.aborted) setView(result);
      } catch { if (!controller.signal.aborted) setError(true); }
      finally { if (!controller.signal.aborted) setLoading(false); }
    })();
    return () => controller.abort();
  }, [threadId, api, attempt]);
  const items = view?.items.filter(item => (!status || item.state === status) &&
    `${item.secret.name} ${item.requestId} ${item.target?.path ?? ""}`.toLocaleLowerCase().includes(query.toLocaleLowerCase())) ?? [];
  return <>
    {machine && <MappingPanel key={`${machine.hostId}/${machine.runnerId}`} machine={machine} save={async runnerId => {
      await api.map({ threadId, runnerId }, pending.current?.signal);
      if (!pending.current?.signal.aborted) setAttempt(value => value + 1);
    }} />}
    {loading && <p role="status">Loading thread data…</p>}
    {error && <div role="alert"><p>Thread data unavailable. Check connection and access permissions.</p><button onClick={() => setAttempt(value => value + 1)}>Retry</button></div>}
    {!loading && !error && machine && !machine.runnerId && <p>Map the machine to a runner to view deliveries for this thread.</p>}
    {view && <section aria-label="Thread deliveries"><div className="keep-list-heading"><h2>Thread deliveries</h2><span>{items.length} of {view.items.length}</span></div>
      <div className="keep-filters"><label>Find delivery<input type="search" value={query} onChange={event => setQuery(event.target.value)} placeholder="Secret, request, or path" /></label>
        <label>State<select value={status} onChange={event => setStatus(event.target.value)}><option value="">All states</option>
          {Object.entries(states).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label></div>
      {items.length === 0 && <p>{view.items.length ? "No deliveries match the selected filters." : "No deliveries in this thread yet."}</p>}
      {items.map(entry => <RequestTile key={entry.requestId} entry={entry} hostId={view.hostId} threadId={threadId} api={api} signal={pending.current!.signal} />)}
    </section>}
  </>;
}
export function ThreadPanel({ threadId, api }: { threadId?: string; api?: ThreadUiApi }) {
  return <main className="keep-thread"><header><h1>Keep</h1><p>Current thread deliveries</p></header>
    {!threadId ? <p>Open Keep inside a thread tab.</p> : !api ? <p role="status">Thread data unavailable. A supported Keep connection is required.</p> :
      <ThreadContent key={threadId} threadId={threadId} api={api} />}</main>;
}
export const Panel: ModulePanel = ({ threadId }) => threadId ?
  <ConnectedThreadPanel threadId={threadId} /> : <ThreadPanel />;
export const setupApp: import("../../module").AppSetup = () => {};

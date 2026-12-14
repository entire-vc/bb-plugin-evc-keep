import { useCallback, useEffect, useState } from "react";
import { useRpc, useSettings } from "@get-bb/plugin-sdk/app";
import { project } from "../../client/projection";
import { keepConsoleLinks, threadContext, type ThreadContext } from "./context";
import "./ui.css";

export function ThreadContextPanel({ threadId, load, configuredOrigin }: {
  threadId: string; load: (input: { threadId: string }, signal: AbortSignal) => Promise<unknown>;
  configuredOrigin?: string;
}) {
  const [context, setContext] = useState<ThreadContext>();
  useEffect(() => {
    const controller = new AbortController();
    setContext(undefined);
    void load({ threadId }, controller.signal).then(result => {
      const current = project(threadContext.output, result);
      if (current.threadId !== threadId) throw new Error("configuration");
      if (!controller.signal.aborted) setContext(current);
    }).catch(() => { if (!controller.signal.aborted) setContext({ threadId }); });
    return () => controller.abort();
  }, [threadId, load]);
  if (!context) return <p role="status">Loading thread data…</p>;
  if (context.threadId !== threadId || !("origin" in context)) return <p role="status">Thread data unavailable. Check the Keep connection.</p>;
  let links;
  try { links = keepConsoleLinks(context, configuredOrigin); }
  catch { return <p role="status">Check the Keep connection address.</p>; }
  return <>
    <section className="keep-machine" aria-label="Thread machine">
      <div><span className="keep-caption">Thread machine</span><strong>{context.hostId}</strong>
        <p>Runner: {context.runner ? `${context.runner.id} (${context.runner.status})` : "machine not mapped"}</p></div>
      <a href={links.mapping} target="_blank" rel="noopener noreferrer">Open mapping in Keep</a>
    </section>
    {context.runner && <section aria-label="Secret metadata">
      <h2>Secret metadata</h2>
      {context.secrets === null ? <p role="status">Metadata unavailable.</p> : context.secrets.length === 0 ?
        <p>No carriers registered for this machine.</p> :
        <ul>{context.secrets.map(item => <li key={item.id}>
          <strong>{item.name}</strong> {item.class} <code>{item.path}</code> {item.status}
        </li>)}</ul>}
    </section>}
    <section aria-label="Thread deliveries">
      <a href={links.approvals} target="_blank" rel="noopener noreferrer">Open approvals in Keep</a>
    </section>
  </>;
}

export function ConnectedThreadPanel({ threadId }: { threadId: string }) {
  const rpc = useRpc();
  const settings = useSettings();
  const load = useCallback((input: { threadId: string }) => rpc.call("threadContext", input), [rpc]);
  const value = settings.values?.keep_origin;
  return <main className="keep-thread"><header><h1>Keep</h1><p>Thread machine and deliveries</p></header>
    {settings.isLoading ? <p role="status">Loading Keep settings…</p> :
      <ThreadContextPanel key={threadId} threadId={threadId} load={load}
        configuredOrigin={typeof value === "string" && value ? value : undefined} />}
  </main>;
}

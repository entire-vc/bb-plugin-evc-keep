import { useEffect, useMemo, useRef, useState } from "react";
import { useRpc, useSettings } from "@get-bb/plugin-sdk/app";
import type { ModulePanel } from "../../module";
import { checkedBrowserUri, checkedOrigin, safeStatus, type ConnectionStatus } from "./contracts";
import "./ui.css";

export interface ConnectionUiApi {
  start(input: { origin: string; label: string }): Promise<unknown>;
  status(): Promise<unknown>; poll(): Promise<unknown>; logout(): Promise<unknown>;
}
export function ConnectionPanel({ api, configuredOrigin, openExternal }: {
  api?: ConnectionUiApi; configuredOrigin?: string; openExternal?: (uri: string) => Promise<void>;
}) {
  const [state, setState] = useState<ConnectionStatus>({ status: "disconnected" });
  const [enteredOrigin, setOrigin] = useState<string>(), [busy, setBusy] = useState(!!api), [error, setError] = useState(false);
  const origin = enteredOrigin ?? configuredOrigin ?? "";
  const alive = useRef(true), generation = useRef(0);
  const pending = state.status === "pending" || state.status === "slow_down";
  const apply = (raw: unknown, expectedOrigin?: string) => {
    const next = safeStatus(raw);
    if (next.origin) {
      next.origin = checkedOrigin(next.origin);
      if (expectedOrigin && next.origin !== expectedOrigin) throw new Error();
    }
    if (next.status === "pending" || next.status === "slow_down") {
      if (!next.user_code || !next.origin || !next.verification_uri) throw new Error();
      next.verification_uri = checkedBrowserUri(next.verification_uri, next.origin, next.user_code);
    }
    setState(next);
  };
  async function perform(action: () => Promise<unknown>, expectedOrigin?: string) {
    const current = ++generation.current; setBusy(true); setError(false);
    try { const raw = await action(); if (alive.current && current === generation.current) apply(raw, expectedOrigin); }
    catch { if (alive.current && current === generation.current) setError(true); }
    finally { if (alive.current && current === generation.current) setBusy(false); }
  }
  useEffect(() => {
    alive.current = true;
    if (api) void perform(() => api.status());
    return () => { alive.current = false; generation.current++; };
  }, [api]);
  useEffect(() => {
    if (!api || !pending || busy) return;
    let disposed = false; const current = generation.current;
    const tick = async () => {
      try {
        const raw = await api.poll();
        if (!disposed && current === generation.current) { apply(raw, state.origin); setError(false); }
      } catch { if (!disposed && current === generation.current) setError(true); }
      finally { if (!disposed) timer = setTimeout(tick, 1000); }
    };
    let timer = setTimeout(tick, 1000);
    return () => { disposed = true; clearTimeout(timer); };
  }, [api, pending, busy, state.origin]);
  const start = () => {
    try {
      const value = checkedOrigin(origin);
      if (!api) throw new Error();
      void perform(() => api.start({ origin: value, label: "BB" }), value);
    } catch { setError(true); }
  };
  const open = async () => {
    try {
      if (!openExternal || !state.verification_uri || !state.origin || !state.user_code) throw new Error();
      await openExternal(checkedBrowserUri(state.verification_uri, state.origin, state.user_code));
      if (alive.current) setError(false);
    } catch { if (alive.current) setError(true); }
  };
  return <div className="keep-connection" aria-busy={busy}>
    <h2>{state.status === "connected" ? "Keep is connected" : "Connect Keep"}</h2>
    {error && <p role="alert">The request failed. Try again.</p>}
    {!api && <p role="status">Browser connection is unavailable in this BB installation.</p>}
    {state.status === "connected" ? <>
      <dl><dt>Keep address</dt><dd>{state.origin}</dd><dt>Organization</dt><dd>{state.org_id}</dd>
        <dt>Scope</dt><dd>{state.scope}</dd><dt>Expires</dt><dd>{state.expires_at}</dd></dl>
      <button type="button" disabled={busy} onClick={() => api && void perform(() => api.logout())}>Disconnect</button>
    </> : pending ? <>
      <p>Confirm this code in Keep.</p><output className="keep-connection-code" aria-label="Confirmation code">{state.user_code}</output>
      <p className="keep-connection-origin">{state.origin}</p>
      <p role="status">{state.status === "slow_down" ? "Keep asked us to wait. Checking less often." : "Waiting for approval in Keep…"}</p>
      <div className="keep-connection-actions">{openExternal ?
        <button className="keep-connection-primary" type="button" disabled={busy} onClick={() => void open()}>Open Keep for approval</button> :
        <a className="keep-connection-primary" href={state.verification_uri} target="_blank" rel="noopener noreferrer">Open Keep for approval</a>}
        <button type="button" disabled={busy} onClick={() => api && void perform(() => api.logout())}>Cancel</button></div>
    </> : <>
      {state.status === "denied" && <p role="status">Connection was denied. Start again to request approval.</p>}
      {state.status === "expired" && <p role="status">The code expired. Start again for a new code.</p>}
      {state.status === "request_failed" && <p role="status">Disconnect failed. Check the connection in Keep.</p>}
      <label htmlFor="keep-connection-origin">Keep address</label>
      <input id="keep-connection-origin" type="url" inputMode="url" autoComplete="off" spellCheck={false}
        value={origin} onChange={event => setOrigin(event.target.value)} disabled={busy || !api} required />
      <button className="keep-connection-primary" type="button" disabled={busy || !api || !origin.trim()} onClick={start}>Connect through browser</button>
      {error && api && <button type="button" disabled={busy} onClick={() => void perform(() => api.status())}>Retry status</button>}
    </>}
  </div>;
}
export const Panel: ModulePanel = () => {
  const rpc = useRpc();
  const { values } = useSettings();
  const api = useMemo<ConnectionUiApi>(() => ({
    start: input => rpc.call("connectionStart", input),
    status: () => rpc.call("connectionStatus", {}),
    poll: () => rpc.call("connectionPoll", {}),
    logout: () => rpc.call("connectionLogout", {}),
  }), [rpc]);
  return <ConnectionPanel api={api} configuredOrigin={typeof values?.keep_origin === "string" ? values.keep_origin : undefined} />;
};
export const setupApp: import("../../module").AppSetup = () => {};

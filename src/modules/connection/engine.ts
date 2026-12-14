import { z } from "zod";
import { KeepClient } from "../../client/http";
import type { ConnectionSnapshot } from "../../delivery-connection";
import { KeepError, project } from "../../client/projection";
import { checkedBrowserUri, checkedOrigin, safeStatus, startInput, type ConnectionStatus } from "./contracts";
import { storedConnection, pollResponse, startResponse } from "./worker-contract";

// Worker-only contract shared by the connection engine and its credential store.
export interface PrivateConnection extends z.infer<typeof storedConnection> { origin: string }
export interface CredentialStore {
  read(): Promise<PrivateConnection | undefined>;
  save(connection: PrivateConnection): Promise<void>;
  clear(): Promise<void>;
}
interface Pending { origin: string; deviceCode: string; userCode: string; uri: string;
  expires: number; interval: number; next: number; slow: boolean }
export class ConnectionEngine {
  #store: CredentialStore;
  #fetch: typeof fetch;
  #now: () => number;
  #pending?: Pending;
  #state: ConnectionStatus = { status: "disconnected" };
  #queue: Promise<unknown> = Promise.resolve();
  #onInvalidate?: () => void;
  constructor(store: CredentialStore, fetcher: typeof fetch = fetch, now = Date.now) {
    this.#store = store; this.#fetch = fetcher; this.#now = now;
  }
  setInvalidator(fn: () => void) {
    this.#onInvalidate = fn;
  }
  // Serialize lifecycle operations: logout cannot race a successful poll's save.
  #serial<T>(run: () => Promise<T>): Promise<T> {
    const next = this.#queue.then(run);
    this.#queue = next.catch(() => {});
    return next;
  }
  async #request(origin: string, path: string, method: string, body?: unknown, token?: string, signal?: AbortSignal, allowUnauthorized = false) {
    try {
      signal?.throwIfAborted();
      const response = await this.#fetch(origin + path, { method, redirect: "error", cache: "no-store",
        signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(15_000)]) : AbortSignal.timeout(15_000),
        headers: { Accept: "application/json", ...(body ? { "Content-Type": "application/json" } : {}),
          ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        ...(body ? { body: JSON.stringify(body) } : {}) });
      if (allowUnauthorized && response.status === 401) return null;
      if (!response.ok) throw new Error();
      const result: unknown = await response.json();
      // Once read, an approval must reach save/cleanup even if the RPC cancels.
      return result;
    } catch { throw new KeepError("request_failed"); }
  }
  async #saved(allowExpired = false) {
    try {
      const value = await this.#store.read();
      if (!value) return;
      const parsed = project(storedConnection, value);
      const origin = checkedOrigin(value.origin);
      if (!allowExpired && Date.parse(parsed.expires_at) <= this.#now()) throw new Error();
      return { ...parsed, origin };
    } catch { throw new KeepError("configuration"); }
  }
  async status(): Promise<ConnectionStatus> {
    if (this.#pending) {
      if (this.#pending.expires <= this.#now()) {
        this.#pending = undefined; this.#state = { status: "expired" };
      } else return safeStatus({ status: this.#pending.slow ? "slow_down" : "pending", origin: this.#pending.origin,
        user_code: this.#pending.userCode, verification_uri: this.#pending.uri });
    }
    const saved = await this.#saved(true);
    if (!saved) return safeStatus(this.#state);
    if (Date.parse(saved.expires_at) <= this.#now()) return safeStatus({ status: "expired" });
    return safeStatus({ status: "connected", origin: saved.origin, org_id: saved.org_id,
      scope: saved.scope, expires_at: saved.expires_at });
  }
  start(input: unknown, signal?: AbortSignal) {
    return this.#serial(async () => {
      const data = project(startInput, input), origin = checkedOrigin(data.origin);
      const existing = await this.#saved(true);
      if (existing && Date.parse(existing.expires_at) > this.#now()) throw new KeepError("configuration");
      const reconnectConnectionId = existing?.origin === origin ? existing.connection_id : undefined;
      this.#pending = undefined; this.#state = { status: "disconnected" };
      const payload = { client: "bb-plugin", label: data.label,
        ...(reconnectConnectionId ? { reconnect_connection_id: reconnectConnectionId } : {}) };
      const raw = await this.#request(origin, "/v1/auth/device/start", "POST", payload, undefined, signal);
      const response = project(startResponse, raw);
      checkedBrowserUri(response.verification_uri, origin);
      const uri = checkedBrowserUri(response.verification_uri_complete, origin, response.user_code);
      if (existing) {
        try { await this.#store.clear(); } catch { throw new KeepError("request_failed"); }
        this.#onInvalidate?.();
      }
      const now = this.#now();
      this.#pending = { origin, deviceCode: response.device_code, userCode: response.user_code, uri,
        expires: now + response.expires_in * 1000, interval: response.interval * 1000,
        next: now + response.interval * 1000, slow: false };
      return this.status();
    });
  }
  poll(signal?: AbortSignal) {
    return this.#serial(async () => {
      const pending = this.#pending;
      if (!pending || this.#now() < pending.next || this.#now() >= pending.expires) return this.status();
      pending.next = this.#now() + pending.interval;
      const raw = await this.#request(pending.origin, "/v1/auth/device/poll", "POST", { device_code: pending.deviceCode }, undefined, signal);
      const response = project(pollResponse, raw);
      if (response.status === "approved") {
        if (Date.parse(response.expires_at) <= this.#now()
          || Date.parse(response.expires_at) > this.#now() + 90 * 86400_000 + 5 * 60_000) {
          try { await this.#request(pending.origin, "/v1/tokens/self", "DELETE", undefined, response.token); } catch {}
          throw new KeepError("invalid_response");
        }
        this.#pending = undefined;
        try {
          await this.#store.save({ ...response, origin: pending.origin });
          this.#onInvalidate?.();
        }
        catch {
          // A failed native write may have partially succeeded. Revoke the minted
          // credential and clear the protected slot before reporting failure.
          try { await this.#request(pending.origin, "/v1/tokens/self", "DELETE", undefined, response.token); } catch {}
          try { await this.#store.clear(); } catch {}
          this.#onInvalidate?.();
          this.#state = { status: "request_failed" };
          throw new KeepError("request_failed");
        }
      } else if (response.status === "expired_token" || response.status === "access_denied") {
        this.#pending = undefined;
        this.#state = { status: response.status === "expired_token" ? "expired" : "denied" };
      } else if (response.status === "slow_down") {
        pending.slow = true; pending.interval += 5000; pending.next = this.#now() + pending.interval;
      } else if (response.status === "authorization_pending") {
        pending.slow = false;
      }
      return this.status();
    });
  }
  logout() {
    return this.#serial(async () => {
      this.#pending = undefined;
      let failure = false;
      try {
        const saved = await this.#saved(true);
        if (saved) {
          const raw = await this.#request(saved.origin, "/v1/tokens/self", "DELETE", undefined, saved.token, undefined, true);
          if (raw !== null) project(z.object({ ok: z.literal(true), request_id: z.string() }), raw);
        }
      } catch { failure = true; }
      finally {
        try { await this.#store.clear(); } catch { failure = true; }
        this.#onInvalidate?.();
        this.#state = { status: failure ? "request_failed" : "disconnected" };
      }
      if (failure) throw new KeepError("request_failed");
      return this.status();
    });
  }
  async origin() { const saved = await this.#saved(); if (!saved) throw new KeepError("configuration"); return saved.origin; }
  async organization() { const saved = await this.#saved(); if (!saved) throw new KeepError("configuration"); return saved.org_id; }
  async client(signal?: AbortSignal): Promise<KeepClient> {
    const saved = await this.#saved();
    if (signal?.aborted) throw new KeepError("configuration");
    if (!saved) throw new KeepError("disconnected");
    return this.#client(saved);
  }
  async current(signal?: AbortSignal): Promise<ConnectionSnapshot> {
    const connection = await this.#saved();
    if (signal?.aborted || !connection?.connection_id || !connection.revision) throw new KeepError("configuration");
    return Object.freeze({ client: this.#client(connection), orgId: connection.org_id, origin: connection.origin,
      connectionId: connection.connection_id, revision: connection.revision });
  }
  #client(connection: PrivateConnection) {
    const metadataScope = { orgId: connection.org_id, scope: connection.scope };
    return new KeepClient({ baseUrl: connection.origin, fetch: this.#fetch, metadataScope, credential: async () => {
      const saved = await this.#saved();
      if (!saved || saved.origin !== connection.origin || saved.token !== connection.token
        || saved.org_id !== connection.org_id || saved.scope !== connection.scope || saved.connection_id !== connection.connection_id
        || saved.revision !== connection.revision) throw new KeepError("configuration");
      return saved.token;
    } });
  }
}

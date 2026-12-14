import type { PluginStorage } from "@get-bb/plugin-sdk";
import type { z } from "zod";
import { KeepError, project } from "../../client/projection";
import * as s from "./schemas";

export type AuthorizedThreadScope = z.infer<typeof s.scope>;
export type LedgerEntry = z.infer<typeof s.ledgerEntry>;
// Only the host authority may interpret this opaque handle. No JSON claim,
// plugin token or TypeScript assertion proves the caller's principal.
export type HostInvocation = unknown;
export interface ThreadReadAuthority {
  withRead<T>(invocation: HostInvocation, threadId: string,
    read: (scope: AuthorizedThreadScope) => Promise<T>): Promise<T>;
}
export interface ThreadDeliveryLedger {
  list(invocation: HostInvocation, input: { threadId: string }, signal?: AbortSignal): Promise<{ items: LedgerEntry[] }>;
  get(invocation: HostInvocation, input: { threadId: string; requestId: string }, signal?: AbortSignal): Promise<LedgerEntry>;
}
export interface DeliveryLedgerWriter {
  reserve(scope: AuthorizedThreadScope, entry: LedgerEntry, signal?: AbortSignal): Promise<void>;
  settle(scope: AuthorizedThreadScope, requestId: string, state: "submitted" | "failed", signal?: AbortSignal): Promise<void>;
}
export class DeliveryLedger implements ThreadDeliveryLedger, DeliveryLedgerWriter {
  constructor(private readonly options: { storage: Pick<PluginStorage, "database">;
    current(threadId: string, signal?: AbortSignal): Promise<AuthorizedThreadScope>;
    authority(): ThreadReadAuthority | undefined }) {
    this.options.storage.database().exec(`CREATE TABLE IF NOT EXISTS keep_delivery_ledger (
      request_id TEXT PRIMARY KEY, scope TEXT NOT NULL, entry TEXT NOT NULL)`);
  }
  private async safe<T>(signal: AbortSignal | undefined, run: () => Promise<T> | T): Promise<T> {
    try { signal?.throwIfAborted(); return await run(); } catch { throw new KeepError("request_failed"); }
  }
  private authorize(row: AuthorizedThreadScope, current: AuthorizedThreadScope) {
    const authorized = JSON.stringify(project(s.scope, row)) === JSON.stringify(project(s.scope, current));
    if (!authorized) throw new KeepError("request_failed");
  }
  private row(scope: AuthorizedThreadScope, requestId: string): LedgerEntry {
    const row = this.options.storage.database().prepare("SELECT scope, entry FROM keep_delivery_ledger WHERE request_id=?")
      .get(project(s.id, requestId)) as { scope: string; entry: string } | undefined;
    if (!row) throw new KeepError("request_failed");
    this.authorize(project(s.scope, JSON.parse(row.scope)), scope);
    return project(s.ledgerEntry, JSON.parse(row.entry));
  }
  reserve(scope: AuthorizedThreadScope, entry: LedgerEntry, signal?: AbortSignal) {
    return this.safe(signal, () => {
      const owner = project(s.scope, scope), value = project(s.reserveEntry, entry);
      const db = this.options.storage.database();
      db.transaction(() => db.prepare("INSERT INTO keep_delivery_ledger(request_id,scope,entry) VALUES(?,?,?)")
        .run(value.requestId, JSON.stringify(owner), JSON.stringify(value)))();
    });
  }
  settle(scope: AuthorizedThreadScope, requestId: string, state: "submitted" | "failed", signal?: AbortSignal) {
    return this.safe(signal, () => {
      const db = this.options.storage.database();
      db.transaction(() => {
        const entry = this.row(project(s.scope, scope), requestId);
        const value = project(s.ledgerEntry, { ...entry, state });
        db.prepare("UPDATE keep_delivery_ledger SET entry=? WHERE request_id=?").run(JSON.stringify(value), requestId);
      })();
    });
  }
  // Internal worker read, never exported as an RPC/tool/CLI handler.
  owned(scope: AuthorizedThreadScope, requestId: string, signal?: AbortSignal) {
    return this.safe(signal, () => this.row(project(s.scope, scope), requestId));
  }
  private async read<T>(invocation: HostInvocation, threadId: string, signal: AbortSignal | undefined,
    run: (scope: AuthorizedThreadScope) => T) {
    const authority = this.options.authority();
    if (!authority) throw new KeepError("configuration");
    return authority.withRead(invocation, threadId, async granted => {
      const current = project(s.scope, await this.options.current(threadId, signal));
      this.authorize(granted, current);
      const result = run(current);
      this.authorize(current, await this.options.current(threadId, signal));
      signal?.throwIfAborted();
      return result;
    });
  }
  list(invocation: HostInvocation, input: { threadId: string }, signal?: AbortSignal) {
    return this.safe(signal, () => {
      const args = project(s.ledgerListInput, input);
      return this.read(invocation, args.threadId, signal, scope => {
        const rows = this.options.storage.database().prepare("SELECT entry FROM keep_delivery_ledger WHERE scope=? ORDER BY request_id LIMIT 101")
          .all(JSON.stringify(scope)) as { entry: string }[];
        if (rows.length > 100) throw new KeepError("request_failed");
        return { items: rows.map(row => project(s.ledgerEntry, JSON.parse(row.entry))) };
      });
    });
  }
  get(invocation: HostInvocation, input: { threadId: string; requestId: string }, signal?: AbortSignal) {
    return this.safe(signal, () => {
      const args = project(s.ledgerGetInput, input);
      return this.read(invocation, args.threadId, signal, scope => this.row(scope, args.requestId));
    });
  }
}

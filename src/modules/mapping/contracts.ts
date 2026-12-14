import type { KeepClient } from "../../client/http";
import type { ConnectionProvider } from "../../module";
import { KeepError } from "../../client/projection";
import { z } from "zod";

export interface ConnectionSnapshot {
  readonly client: KeepClient;
  readonly orgId: string;
  readonly connectionId: string;
  readonly revision: string;
  readonly origin: string;
}
export type SnapshotProvider = ConnectionProvider & {
  current?(signal?: AbortSignal): Promise<ConnectionSnapshot>;
};
export type MappingScope = Pick<ConnectionSnapshot, "orgId" | "connectionId" | "revision"> & { hostId: string };
export type AuthorizedThreadScope = MappingScope & { threadId: string; runnerId: string };
// The future host owns provenance. An object/type alone never grants authority.
export type HostInvocation = object;
export interface ThreadReadAuthority {
  withRead<T>(invocation: HostInvocation, threadId: string,
    read: (scope: AuthorizedThreadScope) => Promise<T>): Promise<T>;
}
const text = z.string().min(1).max(128);
const identity = z.object({ orgId: text, connectionId: text, revision: text, origin: z.string() });
export async function snapshot(provider?: SnapshotProvider, signal?: AbortSignal): Promise<ConnectionSnapshot> {
  if (!provider?.current) throw new KeepError("configuration");
  try {
    const result = await provider.current(signal);
    const fields = identity.parse(result), url = new URL(fields.origin);
    if (url.protocol !== "https:" || fields.origin !== url.origin || url.username || url.password)
      throw new Error();
    return { ...fields, client: result.client };
  } catch { throw new KeepError("configuration"); }
}
export function sameScope(expected: object, actual: object) {
  const row = actual as Record<string, unknown>;
  if (Object.entries(expected).some(([key, value]) => row[key] !== value)) throw new KeepError("configuration");
}
export async function unchanged(provider: SnapshotProvider, saved: ConnectionSnapshot, signal?: AbortSignal) {
  const current = await snapshot(provider, signal);
  sameScope({ orgId: saved.orgId, connectionId: saved.connectionId, revision: saved.revision, origin: saved.origin }, current);
}

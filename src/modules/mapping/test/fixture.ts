import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import { KeepClient } from "../../../client/http";
import { canary } from "../../../../test/canary";
import { resolveMachine } from "../worker";
import type { SnapshotProvider } from "../contracts";
import { expect } from "vitest";

export async function rejected(promise: Promise<unknown>, code: string) {
  let error: unknown;
  try { await promise; } catch (caught) { error = caught; }
  expect(error instanceof Error && error.message === code, "operation must refuse with a closed error").toBe(true);
}

export function fixture() {
  const state = { hostId: "machine-a", orgId: "org-a", connectionId: "connection-a", revision: "1",
    origin: "https://keep.invalid", status: "online", admin: true, legacyReads: 0, requests: 0 };
  const c = canary();
  // mock: external BB host thread/environment API, not plugin internals or DB.
  const { bb, harness } = createFakePluginHost({ sdk: {
    threads: { get: ({ threadId }) => ({ id: threadId, environmentId: threadId, pluginMetadata: { hostId: "forged" } }) },
    environments: { get: ({ environmentId }) => ({ id: environmentId, hostId: environmentId === "thread-b" ? "machine-b" : state.hostId }) },
  } });
  // Mock the Keep inventory HTTP boundary.
  const client = new KeepClient({ baseUrl: state.origin, credential: async () => c.forms[0], fetch: async () => {
    state.requests++;
    const response = Response.json({ items: ["runner-a", "runner-b"].map(id => ({ id, name: id, host: "host", status: state.status, value: c.forms[0] })) });
    return response;
  } });
  const connection: SnapshotProvider = {
    client: async () => { state.legacyReads++; return client; },
    organization: async () => { state.legacyReads++; return state.orgId; },
    current: async () => ({ client, orgId: state.orgId, connectionId: state.connectionId, revision: state.revision, origin: state.origin }),
  };
  const invocation = {};
  // External mapping state for tests of the archived ledger/UI ports.
  const mappings = new Map<string, string>();
  const key = (hostId: string) => JSON.stringify([state.orgId, state.connectionId, state.revision, hostId]);
  const worker = {
    async write(handle: unknown, { threadId, runnerId }: { threadId: string; runnerId: string }, signal?: AbortSignal) {
      if (handle !== invocation || !state.admin) throw new Error("request_failed");
      const machine = await resolveMachine(bb, threadId, signal);
      mappings.set(key(machine.hostId), runnerId);
    },
    async resolve({ threadId, signal }: { threadId: string; signal?: AbortSignal }) {
      const machine = await resolveMachine(bb, threadId, signal);
      const runnerId = mappings.get(key(machine.hostId));
      if (!runnerId || state.status === "revoked") throw new Error("request_failed");
      return { ...machine, runnerId };
    },
  };
  return { state, c, bb, harness, client, connection, invocation, worker, rows: () => [...mappings.entries()] };
}

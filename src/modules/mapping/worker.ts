import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { CatalogCoordinator, mapConcurrent } from "../../client/catalog-cache";
import { project, KeepError } from "../../client/projection";
import { snapshot, unchanged, sameScope, type SnapshotProvider, type ConnectionSnapshot } from "./contracts";

const id = z.string().min(1).max(128);
const thread = z.object({ id, environmentId: id });
const environment = z.object({ id, hostId: id });

export async function resolveMachine(host: BbPluginApi, threadId: string, signal?: AbortSignal) {
  try {
    const selectedId = project(id, threadId);
    const selected = project(thread, await host.sdk.threads.get({ threadId: selectedId, signal }));
    if (selected.id !== selectedId) throw new KeepError("invalid_response");
    const current = project(environment, await host.sdk.environments.get({ environmentId: selected.environmentId, signal }));
    if (current.id !== selected.environmentId) throw new KeepError("invalid_response");
    return { threadId: selected.id, hostId: current.hostId };
  } catch { throw new KeepError("request_failed"); }
}

export function keepMapping(host: BbPluginApi, connection: SnapshotProvider, catalog = new CatalogCoordinator()) {
  async function machineSecrets(current: ConnectionSnapshot, runnerId: string, signal?: AbortSignal) {
    const { client, orgId, origin, connectionId, revision } = current;
    const key = { origin, orgId, connectionId, revision };
    const timeout = AbortSignal.timeout(60_000);
    const deadline = signal ? AbortSignal.any([signal, timeout]) : timeout;
    const items = await catalog.secrets(client, orgId, key, deadline);
    const perSecret = await mapConcurrent(items, catalog.concurrency, async secret => {
      deadline.throwIfAborted();
      const carriers = await catalog.carriers(client, orgId, secret.id, key, deadline);
      const matches = [];
      for (const carrier of carriers) {
        if (carrier.runner_id !== runnerId || carrier.secret_id !== secret.id) continue;
        matches.push({ id: carrier.id, name: secret.name, class: secret.class,
          path: carrier.target.path, status: carrier.status });
      }
      return matches;
    }, deadline);
    return perSecret.flat();
  }
  async function lookup(threadId: string, signal?: AbortSignal, includeSecrets = false) {
    const current = await snapshot(connection, signal);
    const machine = await resolveMachine(host, threadId, signal);
    const scope = { orgId: current.orgId, connectionId: current.connectionId,
      revision: current.revision, hostId: machine.hostId };
    const mapping = await current.client.hostMapping(scope, signal);
    let secrets = null;
    if (includeSecrets && mapping) {
      secrets = await machineSecrets(current, mapping.runner_id, signal).catch(() => null);
      if (secrets) {
        const fresh = await current.client.hostMapping(scope, signal);
        if (fresh?.runner_id !== mapping.runner_id || fresh.confirmed_at !== mapping.confirmed_at)
          throw new KeepError("configuration");
      }
    }
    sameScope(machine, await resolveMachine(host, threadId, signal));
    await unchanged(connection, current, signal);
    signal?.throwIfAborted();
    return { machine, mapping, secrets, origin: current.origin, connectionId: current.connectionId };
  }
  return {
    read: (threadId: string, signal?: AbortSignal) => lookup(threadId, signal, true),
    async resolve({ threadId, signal }: { threadId: string; signal?: AbortSignal }) {
      const { machine, mapping } = await lookup(threadId, signal);
      if (!mapping) throw new KeepError("host_mapping_missing");
      return { ...machine, runnerId: mapping.runner_id };
    },
  };
}

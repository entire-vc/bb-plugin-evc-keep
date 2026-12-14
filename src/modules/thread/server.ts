import type { ModuleSetup } from "../../module";
import { keepMapping } from "../mapping/worker";
import { threadContext } from "./context";
import { snapshot, type SnapshotProvider, type ThreadReadAuthority } from "../mapping/contracts";
import { ThreadWorker, type ThreadDeliveryLedger } from "./worker";
import type { ThreadActionPorts, ThreadDeliveryActions } from "./actions";

// Internal assembly ports only: a supported host adapter must own these providers.
// Their presence/type is not proof of identity; each authority owns verification.
export interface ThreadAccess {
  read?: ThreadReadAuthority; browser?: ThreadActionPorts["browser"];
}
declare module "../../module" {
  interface SharedServices {
    thread?: ThreadWorker; threadAccess?: ThreadAccess;
  }
}
// Consumer view of the delivery owner's additive shared-service exports.
interface DeliveryServices { delivery?: ThreadDeliveryActions; deliveryLedger?: ThreadDeliveryLedger }

export const setup: ModuleSetup = ({ host, services, adapter }) => {
  const delivery = services as typeof services & DeliveryServices;
  const connection: SnapshotProvider = {
    client: async signal => (await snapshot(connection, signal)).client,
    organization: async () => (await snapshot(connection)).orgId,
    get current() {
      const provider = services.connection as SnapshotProvider | undefined;
      return provider?.current?.bind(provider);
    },
  };
  const mapping = keepMapping(host, connection, services.catalog);
  services.runners = mapping;
  adapter.rpc("threadContext", threadContext.input, threadContext.output, async ({ threadId }, signal) => {
    try {
      const { machine, mapping: row, secrets, origin, connectionId } = await mapping.read(threadId, signal);
      return { threadId, origin, connectionId, hostId: machine.hostId, secrets,
        runner: row && { id: row.runner_id, status: row.runner_status } };
    } catch { return { threadId }; }
  });
  services.thread = new ThreadWorker({ connection,
    get runners() { return services.runners; },
    get ledger() { return delivery.deliveryLedger; },
    get authority() { return services.threadAccess?.read; },
    get delivery() { return delivery.delivery; },
    get browser() { return services.threadAccess?.browser; },
  });
  // The metadata RPC provides no relay to mapping writes or the delivery ledger.
  return { id: "thread" };
};

import type { ModuleContext } from "./module";
import type { KeepClient } from "./client/http";
import type { DeliveryApi } from "./client/delivery";
import { id } from "./client/delivery-schemas";
import { KeepError, project } from "./client/projection";

// Supplied atomically by the saved native connection boundary, never by tools,
// metadata or a series of legacy reads. IDs/revisions must survive restart.
export interface ConnectionSnapshot {
  readonly client: KeepClient; readonly orgId: string; readonly connectionId: string;
  readonly revision: string; readonly origin: string;
}
export interface DeliveryConnection {
  readonly api: DeliveryApi; readonly orgId: string; readonly connectionId: string;
  readonly revision: string; readonly origin: string;
}
export interface DeliveryConnectionProvider { current(signal?: AbortSignal): Promise<DeliveryConnection> }

export function registerDeliveryConnection({ services }: Pick<ModuleContext, "services">): DeliveryConnectionProvider {
  const read = async (signal?: AbortSignal) => {
    try {
      signal?.throwIfAborted();
      if (!services.connection?.current) throw new Error();
      const value = await services.connection.current(signal);
      signal?.throwIfAborted();
      return { client: value.client, orgId: project(id, value.orgId),
        connectionId: project(id, value.connectionId), revision: project(id, value.revision), origin: value.origin };
    } catch { throw new KeepError("configuration"); }
  };
  const provider: DeliveryConnectionProvider = { current: async signal => {
    const snapshot = await read(signal);
    const assertCurrent = async (signal?: AbortSignal) => {
      const current = await read(signal);
      if (current.orgId !== snapshot.orgId || current.connectionId !== snapshot.connectionId ||
        current.revision !== snapshot.revision || current.origin !== snapshot.origin) throw new KeepError("configuration");
    };
    try {
      const api = snapshot.client.deliveryApi({ orgId: snapshot.orgId, origin: snapshot.origin, assertCurrent });
      return Object.freeze({ api, orgId: snapshot.orgId, origin: snapshot.origin,
        connectionId: snapshot.connectionId, revision: snapshot.revision });
    } catch { throw new KeepError("configuration"); }
  } };
  services.deliveryConnection = provider;
  return provider;
}

declare module "./module" {
  interface SharedServices { deliveryConnection?: DeliveryConnectionProvider }
}

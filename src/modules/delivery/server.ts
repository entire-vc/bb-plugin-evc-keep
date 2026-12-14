import type { ModuleSetup } from "../../module";
import { KeepError } from "../../client/projection";
import { DeliveryWorker, type DeliveryIdentity, type DeliveryField } from "./worker";
import { DeliveryLedger, type DeliveryLedgerWriter, type ThreadDeliveryLedger, type ThreadReadAuthority } from "./ledger";
import { deliveryPolicy } from "./policy";
import { policyCheck } from "./cli";

declare module "../../module" {
  // A worker-only host capability must provide this port. A metadata client
  // alone cannot satisfy it; absence denies delivery before any request.
  interface SharedServices {
    delivery?: DeliveryWorker;
    deliveryIdentity?: DeliveryIdentity;
    deliveryField?: DeliveryField;
    deliveryLedger?: ThreadDeliveryLedger;
    deliveryLedgerWriter?: DeliveryLedgerWriter;
    deliveryThreadAuthority?: ThreadReadAuthority;
  }
}

export const setup: ModuleSetup = ({ services, host }) => {
  const policy = deliveryPolicy();
  services.deliveryIdentity ??= policy.identity;
  services.deliveryField ??= policy.field;
  const ledger = new DeliveryLedger({ storage: host.storage,
    current: (threadId, signal) => services.delivery!.scope({ threadId, signal }),
    authority: () => services.deliveryThreadAuthority });
  services.deliveryLedger = ledger;
  services.deliveryLedgerWriter = ledger;
  services.delivery = new DeliveryWorker({
    connection: async signal => {
      if (!services.deliveryConnection) throw new KeepError("configuration");
      return services.deliveryConnection.current(signal);
    },
    resolve: ctx => {
      if (!services.runners) throw new KeepError("configuration");
      return services.runners.resolve(ctx);
    },
    identity: (tuple, signal) => {
      if (!services.deliveryIdentity) throw new KeepError("configuration");
      return services.deliveryIdentity.resolve(tuple, signal);
    },
    field: (destination, signal) => {
      if (!services.deliveryField) throw new KeepError("configuration");
      return services.deliveryField.resolve(destination, signal);
    },
    ledger,
    onMutate: key => services.catalog?.invalidate(key),
  });
  return { id: "delivery", commands: { "policy-check": policyCheck } };
};

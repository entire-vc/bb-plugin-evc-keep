import { expect, test } from "vitest";
import { setup } from "../server";
import { SdkAdapter } from "../../../sdk";
import type { SharedServices } from "../../../module";
import { rejected } from "../../mapping/test/fixture";
import { actionFixture } from "./action-fixture";
import type { ThreadActionPorts } from "../actions";
import type { ThreadDeliveryLedger } from "../worker";
import { connectionId, keepFixture, runnerId } from "../../mapping/test/keep-fixture";

const input = { threadId: "thread-a", requestId: "request-a" };

test("ordinary thread RPC returns Keep runner metadata and has no mapping write or ledger routes", async () => {
  const f = keepFixture();
  try {
    const services: SharedServices = { connection: f.connection };
    setup({ host: f.bb, adapter: new SdkAdapter(f.bb), services, client: () => f.client });
    f.state.override = { fingerprint: f.c.forms[0], unexpected: f.c.forms[1] };
    const result = await f.harness.callRpc("threadContext", { threadId: "thread-a" });
    expect(f.c.detects([result, f.harness.logEntries]), "metadata RPC leaked a canary").toBe(false);
    expect(result).toEqual({ threadId: "thread-a", hostId: "host-a", origin: f.state.origin, connectionId,
      runner: { id: runnerId, status: "online" }, secrets: [] });
    const callAccepted = (method: string, input: object) => f.harness.callRpc(method, input).then(() => true, () => false);
    expect(await callAccepted("threadContext", { threadId: "thread-a", origin: "https://foreign.invalid", admin: true })).toBe(false);
    for (const method of ["mappingWrite", "threadLedgerList", "threadLedgerGet"]) {
      expect(await callAccepted(method, { threadId: "thread-b", admin: true })).toBe(false);
    }
    await rejected(services.thread!.read({ admin: true }, { threadId: "thread-b" }), "configuration");
    f.state.status = 410;
    expect(await f.harness.callRpc("threadContext", { threadId: "thread-a" })).toEqual({ threadId: "thread-a" });
  } finally { await f.harness.dispose(); }
});

test("late shared ports and provider removal affect the already assembled worker", async () => {
  const f = await actionFixture();
  try {
    const services: SharedServices = { connection: f.connection };
    setup({ host: f.bb, adapter: new SdkAdapter(f.bb), services, client: () => f.client });
    services.runners = f.worker;
    // mock: only the delivery-owner ports consumed by this module.
    const capabilities = services as Pick<ThreadActionPorts, "delivery"> & { deliveryLedger?: ThreadDeliveryLedger };
    capabilities.deliveryLedger = f.ports.ledger; capabilities.delivery = f.ports.delivery;
    services.threadAccess = { read: f.ports.authority, browser: f.ports.browser };
    expect((await services.thread!.request(f.invocation, input)).request_id).toBe("request-a");
    await services.thread!.openApproval(f.invocation, { ...input, target: "external" });
    expect(f.opened).toEqual([{ url: f.state.url, target: "external" }]);
    services.threadAccess = undefined;
    await rejected(services.thread!.request(f.invocation, input), "configuration");
    services.threadAccess = { read: f.ports.authority };
    capabilities.deliveryLedger = undefined;
    await rejected(services.thread!.read(f.invocation, { threadId: "thread-a" }), "configuration");
    capabilities.deliveryLedger = f.ports.ledger;
    const legacy = { ...f.connection, current: undefined };
    services.connection = legacy;
    await rejected(services.thread!.request(f.invocation, input), "configuration");
    expect(f.scopeState.legacyReads).toBe(0);
    const replacement = { ...f.connection, current: async () => ({ ...await f.connection.current!(), revision: "replacement" }) };
    services.connection = replacement;
    await rejected(services.thread!.request(f.invocation, input), "request_failed");
    services.connection = f.connection;
    expect((await services.thread!.request(f.invocation, input)).host).toBe("machine-a");
  } finally { await f.harness.dispose(); }
});

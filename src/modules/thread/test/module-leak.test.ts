import { expect, test } from "vitest";
import { setup } from "../server";
import { SdkAdapter } from "../../../sdk";
import type { SharedServices } from "../../../module";
import { actionFixture } from "./action-fixture";

test("module assembly keeps every encoded canary out of status and host surfaces", async () => {
  const f = await actionFixture();
  try {
    const services: SharedServices = { connection: f.connection, threadAccess: { read: f.ports.authority } };
    // mock: delivery-owner consumer ports, without pretending to implement its concrete worker.
    Object.assign(services, { delivery: f.ports.delivery, deliveryLedger: f.ports.ledger });
    setup({ host: f.bb, adapter: new SdkAdapter(f.bb), services, client: () => f.client });
    services.runners = f.worker;
    for (const form of f.c.forms) {
      f.state.form = form;
      expect(f.c.detects({ value: form }), "canary positive control").toBe(true);
      const result = await services.thread!.request(f.invocation, { threadId: "thread-a", requestId: "request-a" });
      expect(f.c.detects([result, f.harness.logEntries, f.harness.realtimeSignals]), "assembled closed response").toBe(false);
      expect(result.request_id).toBe("request-a");
    }
  } finally { await f.harness.dispose(); }
});

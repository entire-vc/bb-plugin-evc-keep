import { expect, test, vi } from "vitest";
import { setup } from "../server";
import { fixture, context, input, denied } from "./fixture";
import { SdkAdapter } from "../../../sdk";
import { KeepClient } from "../../../client/http";
import type { SharedServices } from "../../../module";

test("delivery requires a worker capability; a metadata client is insufficient", async () => {
  const f = await fixture();
  const services: SharedServices = {};
  vi.stubEnv("KEEP_BB_DELIVERY_POLICY_FILE", undefined);
  try {
    setup({ host: f.bb, adapter: new SdkAdapter(f.bb), services, client: options => new KeepClient(options) });
    await denied(services.delivery!.request(input, context));
    expect(f.state.calls.length).toBe(0);
    services.deliveryConnection = { current: async () => ({ api: f.api, orgId: "org-a",
      connectionId: "connection-a", revision: "revision-a", origin: "https://keep.example" }) };
    services.runners = { resolve: async ctx => ({ ...ctx, hostId: "host-a", runnerId: "runner-a" }) };
    await expect(services.delivery!.request(input, context)).rejects.toThrow("delivery_policy_missing");
    expect(f.state.calls.some(c => c.op === "request")).toBe(false);
    services.deliveryIdentity = { resolve: async () => ({ uid: 1000, gid: 1000 }) };
    await expect(services.delivery!.request(input, context)).rejects.toThrow("delivery_policy_missing");
    expect(f.state.calls.some(c => c.op === "request")).toBe(false);
    services.deliveryField = { resolve: async () => ({ field: "CONFIG_TOKEN" }) };
    const pending = await services.delivery!.request(input, context);
    expect(pending.approval?.status).toBe("requested");
    expect(f.c.detects([pending, f.harness.logEntries, f.harness.realtimeSignals])).toBe(false);
  } finally { vi.unstubAllEnvs(); await f.harness.dispose(); }
});

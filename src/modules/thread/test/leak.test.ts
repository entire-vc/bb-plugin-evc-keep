import { expect, test } from "vitest";
import { z } from "zod";
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import { SdkAdapter } from "../../../sdk";
import { canary } from "../../../../test/canary";
import { requestCard } from "../schemas";

test("thread request metadata cannot leak through plugin surfaces", async () => {
  const c = canary();
  expect(c.forms.every(form => c.detects({ value: form }))).toBe(true);
  const { bb, harness } = createFakePluginHost({ pluginId: "evc-keep" });
  const adapter = new SdkAdapter(bb);
  let response: unknown;
  adapter.rpc("threadProbe", z.object({}).strict(), requestCard, async () => response);
  try {
    for (const form of c.forms) {
      response = {
        request_id: "request-a", ok: false,
        secret: { id: "secret-a", name: "Database", class: "production", value: form },
        host: "machine-a", target: { kind: "env-file", path: "/app/runtime.env", value: form },
        approval: { id: "approval-a", status: "pending", credential: form },
        value: form, fingerprint: form, length: 123,
      };
      adapter.publish("threadProbe", requestCard, response);
      await adapter.store("threadProbe", requestCard, response);
      adapter.log("loaded");
      const output = await harness.callRpc("threadProbe", {});
      const surfaces = [output, harness.realtimeSignals, harness.logEntries,
        await bb.storage.kv.get("threadProbe"), adapter.cli(requestCard, response)];
      expect(c.detects(surfaces), "forbidden canary reached thread surfaces").toBe(false);
      expect((output as { request_id: string }).request_id).toBe("request-a");
    }
    expect(harness.realtimeSignals.length).toBe(6);
    expect(harness.logEntries.length).toBe(6);
  } finally { await harness.dispose(); }
});

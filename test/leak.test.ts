import { expect, test } from "vitest";
import { z } from "zod";
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import { project } from "../src/client/projection";
import { SdkAdapter } from "../src/sdk";
import { canary } from "./canary";

test("projection removes unexpected fields before every plugin surface", async () => {
  const c = canary();
  expect(c.forms.every(form => c.detects({ value: form }))).toBe(true);
  const { bb, harness } = createFakePluginHost({ pluginId: "evc-keep" });
  const schema = z.object({ ok: z.boolean() });
  let input: unknown;
  const adapter = new SdkAdapter(bb);
  const empty = z.object({}).strict();
  adapter.rpc("probe", empty, schema, async () => input);
  adapter.tool("probe", "Metadata projection probe", empty, schema, async () => input);
  adapter.rpc("failure", empty, schema, async () => { throw new Error(c.forms[0]); });
  adapter.tool("failure", "Error projection probe", empty, schema, async () => { throw new Error(c.forms[0]); });
  try {
    for (const form of c.forms) {
      input = { ok: true, value: form, credential: form, fingerprint: form, length: 123 };
      const safe = project(schema, input);
      adapter.publish("probe", schema, input);
      await adapter.store("probe", schema, input);
      adapter.log("loaded");
      const tool = await harness.callAgentTool("probe", {}, { threadId: "test" });
      const surfaces = [safe, await harness.callRpc("probe", {}), harness.realtimeSignals,
        await bb.storage.kv.get("probe"), harness.logEntries, tool, adapter.cli(schema, input)];
      expect(c.detects(surfaces), "forbidden canary reached a surface").toBe(false);
      expect(Object.keys(safe).sort().join(",")).toBe("ok");
    }
    expect(harness.realtimeSignals.length).toBe(6);
    expect(harness.logEntries.length).toBe(6);
    let error: unknown;
    try { await harness.callRpc("failure", {}); } catch (caught) { error = caught; }
    expect(error instanceof Error).toBe(true);
    expect(c.detects(String(error)), "RPC exception leaked").toBe(false);
    const failedTool = await harness.callAgentTool("failure", {}, { threadId: "test" });
    expect(c.detects(failedTool), "tool exception leaked").toBe(false);
    expect(failedTool).toEqual({ isError: true, content: [{ type: "text", text: "request_failed" }] });
  } finally { await harness.dispose(); }
});

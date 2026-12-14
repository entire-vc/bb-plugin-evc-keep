import { expect, test } from "vitest";
import { actionFixture } from "./action-fixture";

test("request actions remove six canary encodings before replies or host surfaces", async () => {
  const f = await actionFixture();
  try {
    expect(f.c.forms.every(form => f.c.detects({ value: form }))).toBe(true);
    for (const form of f.c.forms) {
      f.state.form = form;
      const result = await f.thread.request(f.invocation, { threadId: "thread-a", requestId: "request-a" });
      expect(f.c.detects([result, f.harness.logEntries, f.harness.realtimeSignals]), "canary reached action surface").toBe(false);
      expect(result.request_id).toBe("request-a");
    }
  } finally { await f.harness.dispose(); }
});

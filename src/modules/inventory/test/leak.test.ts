import { expect, test } from "vitest";
import { canary } from "../../../../test/canary";
import { projectInventory, safeInventory } from "../model";

test("inventory removes unknown fields recursively before UI, CLI or persistence", () => {
  const c = canary();
  expect(c.forms.every(form => c.detects({ value: form }))).toBe(true);
  for (const form of c.forms) {
    const input = { items: [{ id: "s", name: "Database", current_version: "v1", value: form,
      versions: [{ version: "v1", status: "current", fingerprint: form, length: 42 }],
      carriers: [{ id: "c", secret_id: "s", runner_id: "r", host: "test", status: "registered",
        target: { kind: "env-file", path: "/synthetic", credential: form }, fingerprint_match: true, unknown: form }],
    }], requests: [{ request_id: "q", ok: true, approval: { id: "a", status: "requested", token: form }, extra: form }],
    credential: form, settings: { reminderDays: 14, location: "panel", unknown: form } };
    const safe = projectInventory(input);
    expect(c.detects(safe), "forbidden canary reached inventory output").toBe(false);
    expect(c.detects(safeInventory(input)), "forbidden canary reached safe inventory output").toBe(false);
    expect(safe.items.length).toBe(1);
    expect(safe.items[0].carriers[0].fingerprint_match).toBe(true);
    expect(safe.requests.length).toBe(1);
  }
});

import { expect, test } from "vitest";
import { canary } from "../../../../test/canary";
import { project } from "../../../client/projection";
import { ledgerEntry } from "../schemas";

test("ledger projection removes six canary encodings before any surface", () => {
  const c = canary();
  expect(c.forms.every(form => c.detects({ value: form }))).toBe(true);
  for (const form of c.forms) {
    const output = project(ledgerEntry, {
      requestId: "request-a", operation: "delivery", state: "submitted",
      secret: { id: "secret-a", name: "Database", class: "prod", value: form },
      target: { kind: "env-file", path: "/app/runtime.env", credential: form },
      value: form, fingerprint: form, length: 42,
    });
    expect(c.detects(output), "forbidden data reached ledger projection").toBe(false);
    expect(output.requestId).toBe("request-a");
  }
});

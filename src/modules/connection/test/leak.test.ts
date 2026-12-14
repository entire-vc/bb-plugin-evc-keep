import { expect, test } from "vitest";
import { canary } from "../../../../test/canary";
import { safeStatus } from "../contracts";

test("connection status drops credentials and device codes in all six representations", () => {
  const c = canary();
  expect(c.forms.length).toBe(6);
  for (const form of c.forms) {
    for (const field of ["token", "device_code"]) {
      const injected = { status: "pending", [field]: form };
      expect(c.detects(injected), "leak detector must see the planted value").toBe(true);
      expect(c.detects(safeStatus(injected)), "private material reached connection status").toBe(false);
    }
  }
});

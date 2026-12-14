import { expect, test } from "vitest";
import { z } from "zod";
import { project } from "../../../client/projection";
import { canary } from "../../../../test/canary";

// Written before delivery code. Deliberate passthrough must fail without
// allowing Vitest's assertion renderer to print any generated value.
test("delivery projection rejects every encoded value and credential", () => {
  const c = canary();
  expect(c.forms.length).toBe(6);
  expect(c.forms.every(value => c.detects({ value }))).toBe(true);
  for (const value of c.forms) {
    const output = project(z.object({ ok: z.boolean(), request_id: z.string() }), {
      ok: false, request_id: "request", value, credential: value,
      fingerprint: value, length: 42, approval: { url: value },
    });
    expect(c.detects(output), "forbidden data reached delivery projection").toBe(false);
    expect(Object.keys(output).sort().join(",")).toBe("ok,request_id");
  }
});

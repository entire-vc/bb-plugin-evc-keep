import { randomBytes } from "node:crypto";

// Port of Keep internal/testutil/canary for this separate TypeScript repository.
// Values stay inside the test process; only boolean detection results escape.
export function canary() {
  const value = `synthetic+/${randomBytes(24).toString("hex")}= end`;
  const forms = [value, Buffer.from(value).toString("hex"),
    Buffer.from(value).toString("base64"), Buffer.from(value).toString("base64url"),
    encodeURIComponent(value), [...value].reverse().join("")];
  const detects = (input: unknown) => {
    const text = JSON.stringify(input).toLowerCase();
    return forms.some(form => text.includes(form.toLowerCase()));
  };
  return { forms, detects };
}

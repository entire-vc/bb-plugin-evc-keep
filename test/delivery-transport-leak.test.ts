import { expect, test } from "vitest";
import { KeepClient } from "../src/client/http";
import { canary } from "./canary";

for (let encoding = 0; encoding < 6; encoding++) {
  test(`delivery transport canary encoding ${encoding}`, async () => {
    const c = canary();
    const raw = { ok: false, request_id: "request-a", value: c.forms[encoding],
      credential: c.forms[encoding], fingerprint: c.forms[encoding], length: 42,
      healthcheck: { status: c.forms[encoding], checked_at: null } };
    // mock: external Keep HTTP boundary. No real credentials or values.
    const client = new KeepClient({ baseUrl: "https://keep.invalid",
      credential: async () => c.forms[encoding], fetch: async () => Response.json(raw) });
    const api = client.deliveryApi({ orgId: "org-a", origin: "https://keep.invalid", assertCurrent: async () => {} });
    const result = await api.deployment("request-a");
    expect(c.detects(raw), "positive detector control").toBe(true);
    expect(c.detects(result), "delivery transport leaked a canary").toBe(false);
    expect(Object.keys(result).sort().join(",")).toBe("ok,request_id");
  });
}

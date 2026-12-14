import { expect, test } from "vitest";
import { KeepClient } from "../src/client/http";
import { canary } from "./canary";

const orgId = "d8438ab1-e7fd-444a-bf68-f593bdf2cc33";
const connectionId = "1106569a-b27b-46c1-813e-3c4885100416";
const revision = "0b4b96ee-82a6-48b0-8d21-d26ca3388d9b";
const runnerId = "468d650d-2b7c-41d0-a6af-1d504de36fd0";

test("Keep mapping strips unknown fields and errors in all six canary encodings", async () => {
  const c = canary();
  const hostId = "host-a";
  const row = { org_id: orgId, connection_id: connectionId, revision, host_id: hostId,
    runner_id: runnerId, runner_status: "online", confirmed_at: "2026-12-11T00:00:00Z" };
  let transport: () => Promise<Response>;
  const client = new KeepClient({ baseUrl: "https://keep.invalid", credential: async () => c.forms[0],
    metadataScope: { orgId, scope: `org:${orgId}` }, fetch: () => transport() });
  for (const form of c.forms) {
    transport = async () => Response.json({ ...row, value: form, fingerprint: form, length: 42 });
    const output = await client.hostMapping({ orgId, connectionId, revision, hostId });
    expect(c.detects(output), "mapping metadata contained a canary").toBe(false);
    expect(output).toEqual(row);
    transport = async () => { throw new Error(form); };
    const error = await client.hostMapping({ orgId, connectionId, revision, hostId }).catch(String);
    expect(c.detects(error), "mapping error contained a canary").toBe(false);
    expect(error).toBe("KeepError: request_failed");
  }
});

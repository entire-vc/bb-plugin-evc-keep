import { expect, test } from "vitest";
import { KeepClient } from "../../../client/http";
import { rejected } from "./fixture";
import { keepFixture, orgId, connectionId, revision, runnerId, alternateRunner } from "./keep-fixture";

test("Keep alone selects runner for each SDK-selected machine, including databases with old rows", async () => {
  const f = keepFixture();
  try {
    const db = f.bb.storage.database();
    db.exec("CREATE TABLE keep_scoped_mapping (organization TEXT, connection_id TEXT, revision TEXT, host_id TEXT, runner_id TEXT)");
    db.prepare("INSERT INTO keep_scoped_mapping VALUES (?, ?, ?, ?, ?)").run(orgId, connectionId, revision, "host-a", alternateRunner);
    expect(await f.mapping.resolve({ threadId: "thread-a" })).toEqual({ threadId: "thread-a", hostId: "host-a", runnerId });
    expect(await f.mapping.resolve({ threadId: "thread-b" })).toEqual({ threadId: "thread-b", hostId: "host-b", runnerId: alternateRunner });
    expect(f.urls.map(url => [url.origin, url.pathname, url.searchParams.get("revision"), url.searchParams.get("host_id")])).toEqual(
      ["host-a", "host-b"].map(hostId => [f.state.origin, `/orgs/${orgId}/connections/${connectionId}/mappings`, revision, hostId]));
    f.state.status = 404;
    expect((await f.mapping.read("thread-a")).mapping).toBeNull();
    await expect(f.mapping.resolve({ threadId: "thread-a" })).rejects.toThrow("host_mapping_missing");
  } finally { await f.harness.dispose(); }
});

test.each([401, 409, 410, 503])("a Keep %d never falls back to a runner", async status => {
  const f = keepFixture();
  try {
    f.state.status = status;
    await expect(f.mapping.resolve({ threadId: "thread-a" })).rejects.toThrow("request_failed");
  } finally { await f.harness.dispose(); }
});

test.each(["org_id", "connection_id", "revision", "host_id"])("the mapping read binds %s to the request", async field => {
  const f = keepFixture();
  try {
    f.state.override = { [field]: alternateRunner };
    await rejected(f.mapping.resolve({ threadId: "thread-a" }), "invalid_response");
  } finally { await f.harness.dispose(); }
});

test.each(["threadOverride", "environmentOverride"] as const)("foreign SDK identity (%s) cannot select a machine", async field => {
  const f = keepFixture();
  try {
    f.state[field] = "foreign";
    await rejected(f.mapping.resolve({ threadId: "thread-a" }), "request_failed");
    expect(f.urls.length).toBe(0);
  } finally { await f.harness.dispose(); }
});

test.each(["hostId", "revision", "origin"] as const)("a %s change during the Keep call invalidates the result", async field => {
  const f = keepFixture();
  try {
    f.state.afterRead = () => { f.state[field] = "changed"; };
    await rejected(f.mapping.resolve({ threadId: "thread-a" }), "configuration");
  } finally { await f.harness.dispose(); }
});

test("cancelled mapping lookups cannot select a runner", async () => {
  const f = keepFixture();
  try {
    const controller = new AbortController();
    f.state.afterRead = () => controller.abort();
    const outcome = await f.mapping.resolve({ threadId: "thread-a", signal: controller.signal })
      .then(() => "resolved", () => "rejected");
    expect(outcome).toBe("rejected");
  } finally { await f.harness.dispose(); }
});

test("mapping reads require an exact organization credential scope", async () => {
  for (const metadataScope of [undefined, { orgId, scope: `ws:${orgId}` }, { orgId: runnerId, scope: `org:${orgId}` }]) {
    const client = new KeepClient({ baseUrl: "https://keep.invalid", metadataScope,
      credential: async () => "fixture", fetch: async () => { throw new Error("transport must not run"); } });
    await rejected(client.hostMapping({ orgId, connectionId, revision, hostId: "host-a" }), "configuration");
  }
});

test("machine metadata covers only the mapped runner and the carriers of each secret", async () => {
  const f = keepFixture();
  try {
    f.state.secrets = [{ id: "secret-a", name: "Service", class: "api", value: f.c.forms[0] }];
    const row = { id: "carrier-a", secret_id: "secret-a", runner_id: runnerId, host: "keep-host-name",
      target: { kind: "file", path: "/app/key", value: f.c.forms[1] }, status: "active", value: f.c.forms[2] };
    f.state.carriers = [row, { ...row, id: "wrong-runner", runner_id: alternateRunner },
      { ...row, id: "wrong-secret", secret_id: "other-secret" }];
    const result = await f.mapping.read("thread-a");
    expect(f.c.detects(result), "machine metadata leaked a canary").toBe(false);
    expect(result.secrets).toEqual([{ id: "carrier-a", name: "Service", class: "api", path: "/app/key", status: "active" }]);
    f.state.revision = "22222222-2222-4222-8222-222222222222";
    f.state.afterCarriers = () => { f.state.override = { runner_id: alternateRunner }; };
    await rejected(f.mapping.read("thread-a"), "configuration");
    f.state.status = 404;
    f.urls.length = 0;
    expect((await f.mapping.read("thread-a")).secrets).toBeNull();
    expect(f.urls.length).toBe(1);
  } finally { await f.harness.dispose(); }
});

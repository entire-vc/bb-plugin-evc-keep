import { expect, test } from "vitest";
import { checkedBrowserUri, checkedOrigin } from "../contracts";
import { fixture, start, connect, origin, org, code } from "./fixture";
import type { ConnectionProvider } from "../../../module";
import { registerDeliveryConnection } from "../../../delivery-connection";
const current = async (engine: ConnectionProvider, signal?: AbortSignal) => {
  expect(typeof engine.current, "worker provider must implement atomic current()").toBe("function");
  return engine.current!(signal);
};
const rejectedWith = async (request: Promise<unknown>, message: string) => {
  const rejected = await request.then(() => false, error => error instanceof Error && error.message === message);
  expect(rejected, "request must reject with the fixed error").toBe(true);
};

test("Device Flow positive control: approval, principal, logout, old client denied", async () => {
  const f = fixture();
  expect(await f.engine.status()).toEqual({ status: "disconnected" });
  const pending = await start(f);
  expect(pending).toEqual({ status: "pending", origin, user_code: code, verification_uri: origin + "/console/connect?code=" + code });
  f.clean(pending); f.clean(f.engine);
  f.advance(5000); f.setPoll(f.approved()); const status = await f.engine.poll();
  expect(status.status).toBe("connected"); f.clean(status); f.clean(f.engine);
  expect(await f.engine.organization()).toBe(org); expect(await f.engine.origin()).toBe(origin);
  const client = await f.engine.client();
  expect(await client.secrets(org)).toEqual({ items: [] });
  expect(f.observations().authenticated).toBe(true);
  expect(await f.engine.logout()).toEqual({ status: "disconnected" });
  expect(f.observations()).toMatchObject({ revokeCount: 1, revoked: true, hasStored: false });
  await expect(client.secrets(org)).rejects.toThrow("request_failed");
});

test("pending and slow_down enforce the server interval", async () => {
  const f = fixture(); await start(f); await f.engine.poll();
  expect(f.observations().pollCount).toBe(0);
  f.advance(5000); expect((await f.engine.poll()).status).toBe("pending");
  f.advance(5000); f.setPoll({ status: "slow_down" });
  expect((await f.engine.poll()).status).toBe("slow_down");
  f.advance(9999); await f.engine.poll(); expect(f.observations().pollCount).toBe(2);
  f.advance(1); await f.engine.poll(); expect(f.observations().pollCount).toBe(3);
  f.setPoll({ status: "authorization_pending" });
  f.advance(14999); expect((await f.engine.poll()).status).toBe("slow_down");
  expect(f.observations().pollCount).toBe(3);
  f.advance(1); expect((await f.engine.poll()).status).toBe("pending");
  expect(f.observations().pollCount).toBe(4);
});
test.each([["access_denied", "denied"], ["expired_token", "expired"]])("terminal state %s", async (remote, local) => {
  const f = fixture(); await start(f); f.advance(5000); f.setPoll({ status: remote });
  expect(await f.engine.poll()).toEqual({ status: local });
  await f.engine.poll(); expect(f.observations().pollCount).toBe(1);
  expect(f.observations().hasStored).toBe(false);
});
test("local expiration drops the private device code", async () => {
  const f = fixture(); await start(f); f.advance(600_000);
  expect(await f.engine.poll()).toEqual({ status: "expired" });
  expect(f.observations().pollCount).toBe(0); f.clean(f.engine);
});
test.each(["http://keep.example.test", "https://other.test/path", "https://name@keep.example.test", "https://keep.example.test/?secret=value", ""]) (
  "origin guard rejects input %s", async value => {
    expect(() => checkedOrigin(value)).toThrow("configuration");
    const f = fixture(); await expect(f.engine.start({ origin: value, label: "Desktop" })).rejects.toThrow();
  });
test.each(["https://evil.test/console/connect", origin + "/elsewhere", origin + "/console/connect#fragment",
  origin + "/console/connect?code=OTHER", origin + "/console/connect?code=ABCD-EFGH&extra=1", "javascript:alert(1)"])(
  "browser origin and URI guard rejects %s", async value => {
    expect(() => checkedBrowserUri(value, origin, code)).toThrow("invalid_response");
    const f = fixture(); f.setStart({ verification_uri_complete: value });
    await expect(start(f)).rejects.toThrow("invalid_response");
    expect(await f.engine.status()).toEqual({ status: "disconnected" });
  });
test.each(["keep_u_", "keep_s_", "keep_a_short", "wrong-profile", "expired", "overlong"])("token/profile/expiry guard: %s", async kind => {
  const f = fixture(); await start(f); f.advance(5000);
  const response = f.approved();
  if (kind === "wrong-profile") response.profile = "cli";
  else if (kind === "expired") response.expires_at = "2020-01-01T00:00:00Z";
  else if (kind === "overlong") response.expires_at = "2030-01-01T00:00:00Z";
  else response.token = response.token.replace("keep_a_", kind);
  f.setPoll(response); await rejectedWith(f.engine.poll(), "invalid_response");
  expect(f.observations().hasStored).toBe(false);
});
test("network error is a fixed template, never the upstream error", async () => {
  const f = fixture(); f.setNetworkError();
  const error = await start(f).then(() => new Error("unexpected success"), error => error as Error);
  f.clean({ message: error.message, stack: error.stack }); expect(error.message).toBe("request_failed");
});
test("failed self-revoke still clears the protected credential and reports failure", async () => {
  const f = fixture(); await connect(f); f.setRevokeError();
  await expect(f.engine.logout()).rejects.toThrow("request_failed");
  expect(f.observations()).toMatchObject({ revokeCount: 1, hasStored: false });
  expect(await f.engine.status()).toEqual({ status: "request_failed" });
});
test("native save failure revokes a minted credential and clears a partial write", async () => {
  const f = fixture(); await start(f); f.advance(5000); f.setPoll(f.approved()); f.setSaveError();
  await expect(f.engine.poll()).rejects.toThrow("request_failed");
  expect(f.observations()).toMatchObject({ revokeCount: 1, revoked: true, hasStored: false });
});
test("logout is serialized behind an in-flight approval", async () => {
  const f = fixture(); await start(f); f.advance(5000); f.setPoll(f.approved());
  let release!: () => void, entered!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const ready = new Promise<void>(resolve => { entered = resolve; });
  f.setPollHook(async () => { entered(); await gate; });
  const polling = f.engine.poll(); await ready; const logout = f.engine.logout(); release();
  await polling; await logout;
  expect(f.observations()).toMatchObject({ revokeCount: 1, revoked: true, hasStored: false });
});
test("already cancelled start never reaches transport", async () => {
  const f = fixture(); const controller = new AbortController(); controller.abort();
  await rejectedWith(f.engine.start({ origin, label: "BB" }, controller.signal), "request_failed");
  expect(await f.engine.status()).toEqual({ status: "disconnected" });
});
test("an old inventory client never sends a replacement connection credential to its old origin", async () => {
  const f = fixture(); await connect(f); const client = await f.engine.client();
  f.replaceStoredOrigin();
  await rejectedWith(client.secrets(org), "request_failed");
  expect(f.observations().inventoryRequests).toBe(0);
});
test("cancellation after reading approval preserves its credential for logout self-revoke", async () => {
  const f = fixture(), controller = new AbortController();
  await start(f); f.advance(5000); f.setPoll(f.approved());
  f.setAfterJsonHook(() => controller.abort());
  const approved = await f.engine.poll(controller.signal).then(value => value.status === "connected", () => false);
  expect(approved, "a parsed approval must reach protected save or cleanup").toBe(true);
  expect(controller.signal.aborted).toBe(true);
  await f.engine.logout();
  expect(f.observations()).toMatchObject({ revokeCount: 1, revoked: true, hasStored: false });
});

test("atomic snapshot uses one protected record, survives restart and has no public credential", async () => {
  const f = fixture(); await connect(f); const before = f.reads();
  const snapshot = await current(f.engine);
  expect(f.reads() - before).toBe(1);
  expect(snapshot.orgId).toBe(org); expect(snapshot.origin).toBe(origin);
  expect(snapshot.connectionId).toMatch(/^[0-9a-f-]{36}$/); expect(snapshot.revision).toMatch(/^[0-9a-f-]{36}$/);
  expect(Object.isFrozen(snapshot)).toBe(true);
  f.clean(snapshot); f.clean(f.engine); f.clean(await f.engine.status());
  const restarted = await current(f.restart());
  expect([restarted.orgId, restarted.origin, restarted.connectionId, restarted.revision])
    .toEqual([snapshot.orgId, snapshot.origin, snapshot.connectionId, snapshot.revision]);
  expect(await restarted.client.secrets(org)).toEqual({ items: [] });
  expect(f.observations().authenticated).toBe(true);
  await f.engine.logout(); await connect(f); const reconnected = await current(f.engine);
  expect(reconnected.connectionId === snapshot.connectionId).toBe(false);
  expect(reconnected.revision === snapshot.revision).toBe(false);
  await rejectedWith(snapshot.client.secrets(org), "request_failed");
});
test.each(["connectionId", "revision", "org_id", "scope", "token"] as const)("old snapshot client fails before transport after %s changes", async key => {
  const f = fixture(); await connect(f); const snapshot = await current(f.engine);
  f.changeStored(key);
  await rejectedWith(snapshot.client.secrets(org), "request_failed");
  expect(f.observations().inventoryRequests).toBe(0);
});
test("a metadata client rejects an organization outside its approved connection before transport", async () => {
  const f = fixture(); await connect(f); const client = await f.engine.client();
  await rejectedWith(client.secrets("12345678-1234-4234-9234-123456789ab0"), "configuration");
  expect(f.observations().inventoryRequests).toBe(0);
});
test.each(["connectionId", "revision"] as const)("invalid persisted %s fails closed", async key => {
  const f = fixture(); await connect(f); f.changeStored(key, false);
  await rejectedWith(current(f.engine), "configuration");
  expect(f.observations().inventoryRequests).toBe(0);
});
test("current rejects cancellation during protected read, missing and expired records", async () => {
  const f = fixture(); await connect(f); const controller = new AbortController();
  f.setReadHook(() => controller.abort());
  await rejectedWith(current(f.engine, controller.signal), "configuration");
  await f.engine.logout(); await rejectedWith(current(f.engine), "configuration");
  const expired = fixture(); await connect(expired); expired.advance(90 * 86400_000);
  await rejectedWith(current(expired.engine), "configuration");
});
test("shared delivery adapter consumes the engine snapshot and blocks a stale revision", async () => {
  const f = fixture(); f.setInventoryResponse([]); await connect(f);
  const provider = registerDeliveryConnection({ services: { connection: f.engine } });
  const bound = await provider.current();
  expect([bound.orgId, bound.origin]).toEqual([org, origin]); f.clean(bound);
  expect(await bound.api.secrets(org)).toEqual({ items: [] });
  expect(f.observations().authenticated).toBe(true);
  f.changeStored("revision");
  await rejectedWith(bound.api.secrets(org), "request_failed");
  expect(f.observations().inventoryRequests).toBe(1);
});

test("uses exactly the Keep-approved binding and old approvals stay metadata-only", async () => {
  const f = fixture();
  await start(f);
  f.advance(5000);
  const approved = f.approved();
  f.setPoll(approved);
  await f.engine.poll();
  const bound = await current(f.engine);
  expect([bound.connectionId, bound.revision]).toEqual([approved.connection_id, approved.revision]);

  const legacy = fixture();
  await start(legacy);
  legacy.advance(5000);
  legacy.setPoll({ ...legacy.approved(), connection_id: undefined, revision: undefined });
  expect((await legacy.engine.poll()).status).toBe("connected");
  expect(await (await legacy.engine.client()).secrets(org)).toEqual({ items: [] });
  await rejectedWith(current(legacy.engine), "configuration");
});

test.each(["connection_id", "revision"])("partial server binding is refused when %s is missing", async field => {
  const f = fixture();
  await start(f);
  f.advance(5000);
  f.setPoll({ ...f.approved(), [field]: undefined });
  await rejectedWith(f.engine.poll(), "invalid_response");
  expect(f.observations().hasStored).toBe(false);
});

test("poll tolerates 5-minute clock skew and revokes orphan token if expiry still fails", async () => {
  const within = fixture();
  await start(within);
  within.advance(5000);
  const okResponse = within.approved();
  okResponse.expires_at = new Date(within.now() + 90 * 86400_000 + 4 * 60_000).toISOString();
  within.setPoll(okResponse);
  expect((await within.engine.poll()).status).toBe("connected");
  expect(within.observations()).toMatchObject({ revokeCount: 0, hasStored: true });

  const over = fixture();
  await start(over);
  over.advance(5000);
  const badResponse = over.approved();
  badResponse.expires_at = new Date(over.now() + 90 * 86400_000 + 6 * 60_000).toISOString();
  over.setPoll(badResponse);
  await rejectedWith(over.engine.poll(), "invalid_response");
  expect(over.observations()).toMatchObject({ revokeCount: 1, revoked: true, hasStored: false });

  const failRevoke = fixture();
  await start(failRevoke);
  failRevoke.advance(5000);
  const badAndFail = failRevoke.approved();
  badAndFail.expires_at = new Date(failRevoke.now() + 90 * 86400_000 + 6 * 60_000).toISOString();
  failRevoke.setPoll(badAndFail);
  failRevoke.setRevokeError();
  await rejectedWith(failRevoke.engine.poll(), "invalid_response");
  expect(failRevoke.observations()).toMatchObject({ revokeCount: 1, revoked: false, hasStored: false });
});

test("expired stored connection reports expired status and reconnects cleanly", async () => {
  const f = fixture();
  await start(f);
  f.advance(5000);
  const approved = f.approved();
  f.setPoll(approved);
  await f.engine.poll();
  f.advance(90 * 86400_000);
  expect(await f.engine.status()).toEqual({ status: "expired" });

  const reconnected = await start(f);
  expect(reconnected.status).toBe("pending");
  expect(f.observations().lastStartBody).toEqual({
    client: "bb-plugin", label: "BB", reconnect_connection_id: approved.connection_id,
  });
  expect(f.observations().hasStored).toBe(false);

  const crossOrigin = fixture();
  await connect(crossOrigin);
  crossOrigin.replaceStoredOrigin();
  crossOrigin.advance(90 * 86400_000);
  expect(await crossOrigin.engine.status()).toEqual({ status: "expired" });
  expect((await start(crossOrigin)).status).toBe("pending");
  expect(crossOrigin.observations().lastStartBody).toEqual({ client: "bb-plugin", label: "BB" });
  expect(crossOrigin.observations().hasStored).toBe(false);
});

test("logout treats 401 as disconnected while propagating 5xx and store-clear errors", async () => {
  const f401 = fixture();
  await connect(f401);
  f401.setRevokeStatus(401);
  expect(await f401.engine.logout()).toEqual({ status: "disconnected" });
  expect(f401.observations()).toMatchObject({ revokeCount: 1, hasStored: false });
  expect(await f401.engine.status()).toEqual({ status: "disconnected" });

  const f500 = fixture();
  await connect(f500);
  f500.setRevokeStatus(500);
  await rejectedWith(f500.engine.logout(), "request_failed");
  expect(f500.observations()).toMatchObject({ revokeCount: 1, hasStored: false });
  expect(await f500.engine.status()).toEqual({ status: "request_failed" });

  const fClear = fixture();
  await connect(fClear);
  fClear.setRevokeStatus(401);
  fClear.setClearError();
  await rejectedWith(fClear.engine.logout(), "request_failed");
});

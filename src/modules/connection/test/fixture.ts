import { randomBytes, randomUUID } from "node:crypto";
import { expect } from "vitest";
import { canary } from "../../../../test/canary";
import { ConnectionEngine, type CredentialStore, type PrivateConnection } from "../engine";

export const origin = "https://keep.example.test", org = "12345678-1234-4234-9234-123456789abc";
export const code = "ABCD-EFGH";
// Only external boundaries are simulated: Keep HTTP and the credential store.
// Protected slot contents are deliberately excluded from dumps and assertions.
export function fixture() {
  const c = canary();
  const token = "keep_a_" + [...randomBytes(52)].map(byte => "abcdefghijklmnopqrstuvwxyz234567"[byte % 32]).join("");
  const forms = [token, Buffer.from(token).toString("hex"), Buffer.from(token).toString("base64"),
    Buffer.from(token).toString("base64url"), encodeURIComponent(token), [...token].reverse().join("")];
  let now = Date.parse("2026-11-28T12:00:00Z"), stored: PrivateConnection | undefined;
  let poll: unknown = { status: "authorization_pending" }, startOverride: Record<string, unknown> = {};
  let inventoryResponse: unknown = [];
  let networkError = false, saveError = false, revokeError = false, clearError = false, revokeStatus: number | undefined;
  let pollCount = 0, revokeCount = 0, inventoryRequests = 0, authenticated = false, revoked = false, afterPoll: (() => Promise<void>) | undefined;
  let afterJson: (() => void) | undefined, afterRead: (() => void) | undefined, storeReads = 0, lastStartBody: unknown;
  const store: CredentialStore = {
    read: async () => { storeReads++; const value = stored; afterRead?.(); return value; },
    save: async value => { stored = value; if (saveError) throw new Error(c.forms[0]); },
    clear: async () => { if (clearError) throw new Error(c.forms[0]); stored = undefined; },
  };
  const transport: typeof fetch = async (input, init) => {
    if (networkError) throw new Error(c.forms[0]);
    const url = new URL(String(input));
    if (url.origin !== origin || init?.redirect !== "error" || init.cache !== "no-store") throw new Error("unsafe transport");
    let response: unknown;
    if (url.pathname === "/v1/auth/device/start") {
      expect(init.method).toBe("POST");
      lastStartBody = JSON.parse(String(init.body));
      expect(lastStartBody).toMatchObject({ client: "bb-plugin", label: "BB" });
      response = { device_code: c.forms[0], user_code: code, verification_uri: origin + "/console/connect",
        verification_uri_complete: origin + "/console/connect?code=" + code, expires_in: 600, interval: 5, ...startOverride };
    } else if (url.pathname === "/v1/auth/device/poll") {
      pollCount++;
      expect(JSON.parse(String(init?.body)).device_code === c.forms[0]).toBe(true);
      await afterPoll?.();
      response = poll;
    } else if (url.pathname === "/v1/tokens/self") {
      revokeCount++;
      expect(init?.method).toBe("DELETE");
      expect(new Headers(init?.headers).get("Authorization") === `Bearer ${token}`).toBe(true);
      if (revokeError) throw new Error(c.forms[0]);
      if (revokeStatus !== undefined) {
        return Response.json({ error_class: "unauthenticated", request_id: "fixture-request" }, { status: revokeStatus });
      }
      revoked = true;
      response = { ok: true, request_id: "fixture-request" };
    } else if (url.pathname === `/orgs/${org}/secrets`) {
      inventoryRequests++;
      authenticated = new Headers(init?.headers).get("Authorization") === `Bearer ${token}` && !revoked;
      if (!authenticated) return new Response(null, { status: 401 });
      response = inventoryResponse;
    } else throw new Error("unexpected request");
    const result = Response.json(response);
    if (url.pathname === "/v1/auth/device/poll") {
      const json = result.json.bind(result);
      result.json = async () => { const value: unknown = await json(); afterJson?.(); return value; };
    }
    return result;
  };
  const engine = new ConnectionEngine(store, transport, () => now);
  const approved = () => ({ status: "approved", token, profile: "bb-plugin", org_id: org,
    scope: `org:${org}`, connection_id: randomUUID(), revision: randomUUID(), expires_at: new Date(now + 90 * 86400_000).toISOString(), device_code: c.forms[0] });
  const clean = (input: unknown) => {
    const text = JSON.stringify(input);
    expect(c.detects(input) || forms.some(value => text.includes(value)), "private material reached a public surface").toBe(false);
  };
  return { engine, clean, transport, now: () => now, advance: (ms: number) => { now += ms; }, approved,
    setInventoryResponse: (value: unknown) => { inventoryResponse = value; },
    restart: () => new ConnectionEngine(store, transport, () => now),
    reads: () => storeReads, setReadHook: (hook: () => void) => { afterRead = hook; },
    changeStored: (key: "connectionId" | "revision" | "org_id" | "scope" | "token", valid = true) => {
      const replacement = key === "token" ? token.replace(/.$/, token.endsWith("a") ? "b" : "a") :
        key === "scope" ? `proj:${randomUUID()}` : randomUUID();
      if (stored) stored = { ...stored, [key === "connectionId" ? "connection_id" : key]: valid ? replacement : "" };
    },
    setPoll: (value: unknown) => { poll = value; }, setStart: (value: Record<string, unknown>) => { startOverride = value; },
    setNetworkError: () => { networkError = true; }, setSaveError: () => { saveError = true; },
    setRevokeError: () => { revokeError = true; }, setRevokeStatus: (status?: number) => { revokeStatus = status; },
    setClearError: () => { clearError = true; },
    setPollHook: (hook: () => Promise<void>) => { afterPoll = hook; },
    setAfterJsonHook: (hook: () => void) => { afterJson = hook; },
    replaceStoredOrigin: () => { if (stored) stored = { ...stored, origin: "https://other.keep.test" }; },
    observations: () => ({ pollCount, revokeCount, inventoryRequests, authenticated, revoked, hasStored: !!stored, lastStartBody }),
  };
}
export const start = (f: ReturnType<typeof fixture>) => f.engine.start({ origin, label: "BB" });
export const connect = async (f: ReturnType<typeof fixture>) => {
  await start(f); f.advance(5000); f.setPoll(f.approved()); return f.engine.poll();
};

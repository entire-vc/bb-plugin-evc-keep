import { createServer } from "node:http";
import { once } from "node:events";
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import { KeepClient } from "../src/client/http";
import type { ConnectionSnapshot } from "../src/delivery-connection";
import { registerServer } from "../src/server";
import { canary } from "./canary";

export const deliveryBody = { secret: "DATABASE", request_id: "request-a", runner_id: "runner-a",
  target: { kind: "env-file", path: "/work/config", field: "CONFIG_TOKEN", uid: 1000, gid: 1000, mode: "0600" } };
export const verifyBody = { request_id: "verify-a" };
export const verifyPath = "/orgs/org-a/secrets/secret-a/carriers/verify";
export const destination = { id: "carrier-a", host: "host-a", runner_id: "runner-a",
  target: { kind: "env-file", path: "/work/config" }, status: "registered" };

export async function fixture() {
  const c = canary(), credential = canary();
  const { bb, harness } = createFakePluginHost({ pluginId: "evc-keep" });
  const db = bb.storage.database();
  // mock: native SDK saved-connection boundary. Metadata uses actual SQLite;
  // credentials stay in the external native store surrogate, never SQLite/KV.
  db.exec("CREATE TABLE native_connection (slot INTEGER PRIMARY KEY, connection_id TEXT, revision TEXT, org_id TEXT, origin TEXT)");
  type Row = { connection_id: string; revision: string; org_id: string; origin: string };
  const tokens = new Map<string, string>();
  function save(changes: Partial<Row> = {}, reconnect = false, token = credential.forms[2]) {
    const before = db.prepare("SELECT * FROM native_connection WHERE slot=1").get() as Row | undefined;
    const row = { connection_id: reconnect || !before ? randomUUID() : before.connection_id,
      revision: randomUUID(), org_id: "org-a", origin: "https://keep.invalid", ...before, ...changes };
    row.revision = randomUUID();
    if (reconnect) row.connection_id = randomUUID();
    tokens.set(row.revision, token);
    db.prepare("INSERT OR REPLACE INTO native_connection VALUES (1,?,?,?,?)")
      .run(row.connection_id, row.revision, row.org_id, row.origin);
  }
  save();
  const state = { approved: false, encoding: 0, failure: "", responseId: "", approvalUrl: "",
    beforeFetch: undefined as (() => void) | undefined,
    duringCredential: undefined as (() => void) | undefined,
    calls: [] as Array<{ method: string; path: string; body: unknown; authorized: boolean }>, foreignCalls: 0 };
  const inject = (value: object) => ({ ...value, value: c.forms[state.encoding], credential: c.forms[state.encoding],
    fingerprint: c.forms[state.encoding], length: 42 });
  // mock: external Keep server. The runtime transport and real fetch run against
  // loopback HTTP; the adapter only maps the configured HTTPS test origin.
  const foreign = createServer((_req, res) => { state.foreignCalls++; res.end("{}"); });
  foreign.listen(0, "127.0.0.1"); await once(foreign, "listening");
  const foreignUrl = `http://127.0.0.1:${(foreign.address() as AddressInfo).port}`;
  const server = createServer(async (req, res) => {
    const chunks = []; for await (const chunk of req) chunks.push(chunk);
    const text = Buffer.concat(chunks).toString();
    const body = text ? JSON.parse(text) : undefined;
    state.calls.push({ method: req.method!, path: req.url!, body,
      authorized: req.headers.authorization === `Bearer ${tokens.get((db.prepare("SELECT revision FROM native_connection").get() as Row).revision)}` });
    if (state.failure === "redirect") { res.writeHead(307, { Location: foreignUrl }); res.end(); return; }
    if (state.failure === "http") { res.writeHead(503); res.end(c.forms[state.encoding]); return; }
    if (state.failure === "json") { res.end(c.forms[state.encoding]); return; }
    if (state.failure === "schema") { res.end(JSON.stringify(inject({ ok: "invalid" }))); return; }
    let data: unknown;
    if (new URL(req.url!, "https://keep.invalid").pathname.endsWith("/secrets"))
      data = [inject({ id: "secret-a", name: "DATABASE", class: "dev" })];
    else if (req.url?.endsWith("/carriers")) data = [inject({ ...destination, target: inject(destination.target) })];
    else if ((req.method === "POST" && req.url === verifyPath) ||
      (req.method === "GET" && req.url === `${verifyPath}/verify-a`)) data = inject({ ok: state.approved,
      request_id: state.responseId || body?.request_id || "verify-a", version: state.approved ? "v1" : "",
      carriers: [inject({ ...destination, target: inject(destination.target), status: state.approved ? "match" : "pending",
        fingerprint_match: state.approved })] });
    else data = inject({ ok: state.approved, request_id: state.responseId || body?.request_id || "request-a",
      healthcheck: { status: c.forms[state.encoding] },
      approval: inject({ id: "approval-a", status: state.approved ? "approved" : "requested",
        url: state.approvalUrl || "https://keep.invalid/console/approvals/approval-a" }),
      ...(state.approved ? { version: "v1" } : {}) });
    const pending = !state.approved && (req.url === verifyPath || req.url?.startsWith("/v1/deployments"));
    res.writeHead(pending ? 202 : 200, { "Content-Type": "application/json" });
    res.end(JSON.stringify(data));
  });
  server.listen(0, "127.0.0.1"); await once(server, "listening");
  const localUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const fetcher: typeof fetch = async (input, init) => {
    state.beforeFetch?.();
    if (state.failure === "network") throw new Error(c.forms[state.encoding]);
    const url = new URL(String(input));
    if (url.origin !== "https://keep.invalid") throw new Error("foreign destination");
    const response = await fetch(localUrl + url.pathname + url.search, init);
    // Mapping back to the external HTTPS origin is the only network surrogate.
    const output = new Response(response.body, { status: response.status, headers: response.headers });
    if (state.failure === "foreign-response") Object.defineProperty(output, "url", { value: "https://foreign.invalid/" });
    if (state.failure === "redirected-response") Object.defineProperty(output, "redirected", { value: true });
    return output;
  };
  let reads = 0;
  const boundary = {
    client: async (): Promise<KeepClient> => { throw new Error("legacy client must not be read"); },
    organization: async (): Promise<string> => { throw new Error("legacy organization must not be read"); },
    current: async (): Promise<ConnectionSnapshot> => {
      reads++;
      const row = db.prepare("SELECT * FROM native_connection WHERE slot=1").get() as Row | undefined;
      if (!row) throw new Error(c.forms[state.encoding]);
      const token = tokens.get(row.revision)!;
      const client = new KeepClient({ baseUrl: row.origin, credential: async () => {
        state.duringCredential?.(); return token;
      }, fetch: fetcher });
      return { client, orgId: row.org_id, origin: row.origin, connectionId: row.connection_id, revision: row.revision };
    },
  };
  const services = registerServer(bb, { connection: boundary });
  return { bb, harness, db, c, credential, state, save, boundary, services, reads: () => reads,
    snapshot: () => services.deliveryConnection!.current(),
    close: async () => {
      server.close(); foreign.close(); await Promise.all([once(server, "close"), once(foreign, "close")]);
      await harness.dispose();
    } };
}

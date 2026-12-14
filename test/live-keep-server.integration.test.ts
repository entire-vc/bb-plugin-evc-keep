import { createHmac, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import https from "node:https";
import { describe, expect, test } from "vitest";
import { ConnectionEngine, type CredentialStore, type PrivateConnection } from "../src/modules/connection/engine";

const liveBaseUrl = process.env.KEEP_LIVE_BASE_URL;

function createTlsFetch(caPem: string): typeof fetch {
  const agent = new https.Agent({ ca: caPem, rejectUnauthorized: true });
  return (input, init) => new Promise((resolve, reject) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url);
    const headers: Record<string, string> = {};
    if (init?.headers) {
      new Headers(init.headers).forEach((value, key) => { headers[key] = value; });
    }
    const signal = init?.signal ?? undefined;
    if (signal?.aborted) {
      reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
      return;
    }
    const req = https.request({
      protocol: url.protocol,
      hostname: url.hostname,
      port: url.port || 443,
      path: url.pathname + url.search,
      method: init?.method ?? "GET",
      headers,
      agent,
    }, res => {
      const chunks: Buffer[] = [];
      res.on("data", chunk => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)));
      res.on("end", () => {
        signal?.removeEventListener("abort", onAbort);
        const status = res.statusCode ?? 500;
        if (init?.redirect === "error" && status >= 300 && status < 400) {
          reject(new TypeError("redirected"));
          return;
        }
        const respHeaders = new Headers();
        for (const [key, value] of Object.entries(res.headers)) {
          if (value === undefined) continue;
          if (Array.isArray(value)) {
            for (const item of value) respHeaders.append(key, item);
          } else {
            respHeaders.set(key, value);
          }
        }
        const body = status === 204 || status === 304 ? null : Buffer.concat(chunks);
        const response = new Response(body, { status, headers: respHeaders });
        Object.defineProperty(response, "url", { value: url.toString() });
        resolve(response);
      });
    });
    const onAbort = () => {
      req.destroy(signal?.reason instanceof Error ? signal.reason : new DOMException("Aborted", "AbortError"));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
    req.on("error", err => {
      signal?.removeEventListener("abort", onAbort);
      reject(err);
    });
    if (init?.body !== undefined && init.body !== null) {
      req.write(typeof init.body === "string" || Buffer.isBuffer(init.body) ? init.body : String(init.body));
    }
    req.end();
  });
}

function decodeBase32(input: string): Buffer {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  const cleaned = input.toUpperCase().replace(/=+$/g, "").replace(/\s+/g, "");
  let bits = 0;
  let value = 0;
  const bytes: number[] = [];
  for (const ch of cleaned) {
    const idx = alphabet.indexOf(ch);
    if (idx < 0) throw new Error("invalid base32");
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(bytes);
}

function generateTotp(secretBase32: string, timestampMs = Date.now()): string {
  const step = Math.floor(timestampMs / 30_000);
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const digest = createHmac("sha1", decodeBase32(secretBase32)).update(counter).digest();
  const offset = digest[digest.length - 1]! & 0x0f;
  const code = ((digest[offset]! & 0x7f) << 24)
    | ((digest[offset + 1]! & 0xff) << 16)
    | ((digest[offset + 2]! & 0xff) << 8)
    | (digest[offset + 3]! & 0xff);
  return String(code % 1_000_000).padStart(6, "0");
}

function unescapeHtml(raw: string): string {
  return raw
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(Number(dec)))
    .replace(/&#x([0-9a-fA-F]+);/gi, (_, hex) => String.fromCodePoint(Number.parseInt(hex, 16)))
    .replaceAll("&amp;", "&");
}

function extractHiddenFields(html: string): Record<string, string> {
  const fields: Record<string, string> = {};
  const inputRe = /<input[^>]+type=["']hidden["'][^>]*>/gi;
  for (const tag of html.match(inputRe) ?? []) {
    const nameMatch = tag.match(/\bname=["']([^"']+)["']/i);
    const valueMatch = tag.match(/\bvalue=["']([^"']*)["']/i);
    if (nameMatch?.[1]) {
      fields[nameMatch[1]] = unescapeHtml(valueMatch?.[1] ?? "");
    }
  }
  return fields;
}

class ConsoleSession {
  readonly #cookies = new Map<string, string>();
  constructor(private readonly baseUrl: string, private readonly fetcher: typeof fetch) {}

  #storeCookies(res: Response) {
    for (const raw of res.headers.getSetCookie()) {
      const pair = raw.split(";")[0];
      if (!pair) continue;
      const eq = pair.indexOf("=");
      if (eq < 0) continue;
      const name = pair.slice(0, eq).trim();
      const val = pair.slice(eq + 1);
      if (raw.toLowerCase().includes("max-age=-1") || val === "") {
        this.#cookies.delete(name);
      } else {
        this.#cookies.set(name, val);
      }
    }
  }

  get cookieNames(): string[] {
    return [...this.#cookies.keys()];
  }

  async get(path: string, extraHeaders: Record<string, string> = {}, includeCookies = true): Promise<Response> {
    const headers: Record<string, string> = {
      "Sec-Fetch-Site": "same-origin",
      "Sec-Fetch-Mode": "navigate",
      "Sec-Fetch-Dest": "document",
      ...extraHeaders,
    };
    if (includeCookies && this.#cookies.size > 0) {
      headers.Cookie = [...this.#cookies.entries()].map(([k, v]) => `${k}=${v}`).join("; ");
    }
    const res = await this.fetcher(this.baseUrl + path, { method: "GET", redirect: "manual", headers });
    if (includeCookies) this.#storeCookies(res);
    return res;
  }

  async postForm(path: string, form: Record<string, string>): Promise<Response> {
    const headers: Record<string, string> = {
      "Content-Type": "application/x-www-form-urlencoded",
      Origin: this.baseUrl,
      "Sec-Fetch-Site": "same-origin",
    };
    if (this.#cookies.size > 0) {
      headers.Cookie = [...this.#cookies.entries()].map(([k, v]) => `${k}=${v}`).join("; ");
    }
    const res = await this.fetcher(this.baseUrl + path, {
      method: "POST",
      redirect: "manual",
      headers,
      body: new URLSearchParams(form).toString(),
    });
    this.#storeCookies(res);
    return res;
  }
}

describe.runIf(Boolean(liveBaseUrl))("live keep-server integration", () => {
  test("executes full end-to-end device auth, metadata, delivery rejection, scoped verify, browser mapping handoff, and logout", async () => {
    const baseUrl = liveBaseUrl!;
    const caFile = process.env.KEEP_LIVE_CA_FILE!;
    const orgId = process.env.KEEP_LIVE_ORG_ID!;
    const adminTokenFile = process.env.KEEP_LIVE_ADMIN_TOKEN_FILE!;
    const runnerId = process.env.KEEP_LIVE_RUNNER_ID!;
    const hostId = process.env.KEEP_LIVE_HOST!;
    const verifySecretId = process.env.KEEP_LIVE_VERIFY_SECRET_ID!;
    const adminToken = readFileSync(adminTokenFile, "utf8").trim();
    const liveFetch = createTlsFetch(readFileSync(caFile, "utf8"));

    // 1. Console login + TOTP enrollment + AAL2 elevation
    const consoleClient = new ConsoleSession(baseUrl, liveFetch);
    const loginRes = await consoleClient.postForm("/console/login", { token: adminToken });
    expect(loginRes.status).toBe(303);

    const twoFaPage = await consoleClient.get("/console/2fa");
    expect(twoFaPage.status).toBe(200);
    const twoFaCsrf = extractHiddenFields(await twoFaPage.text()).csrf;
    expect(twoFaCsrf).toBeTruthy();

    const beginRes = await consoleClient.postForm("/console/2fa/begin", { csrf: twoFaCsrf });
    expect(beginRes.status).toBe(200);
    const beginHtml = await beginRes.text();
    const confirmCsrf = extractHiddenFields(beginHtml).csrf;
    const otpUriMatch = beginHtml.match(/otpauth:\/\/totp\/[^"<\s]+/);
    expect(otpUriMatch?.[0]).toBeTruthy();
    const totpSecret = new URL(unescapeHtml(otpUriMatch![0])).searchParams.get("secret")!;
    expect(totpSecret).toBeTruthy();

    const confirmRes = await consoleClient.postForm("/console/2fa/confirm", {
      csrf: confirmCsrf,
      code: generateTotp(totpSecret),
    });
    expect(confirmRes.status).toBe(200);
    const codesHtml = await confirmRes.text();
    const recoveryCodes = [...codesHtml.matchAll(/<li><code>([^<]+)<\/code><\/li>/g)].map(m => unescapeHtml(m[1]));
    expect(recoveryCodes.length).toBeGreaterThanOrEqual(2);

    const secondStepPage = await consoleClient.get("/console/login/2fa");
    expect(secondStepPage.status).toBe(200);
    const secondStepCsrf = extractHiddenFields(await secondStepPage.text()).csrf;
    const raisedRes = await consoleClient.postForm("/console/login/2fa", {
      csrf: secondStepCsrf,
      recovery: recoveryCodes[0],
    });
    expect(raisedRes.status).toBe(303);

    // 2. Device flow start -> console approve -> poll
    let stored: PrivateConnection | undefined;
    const store: CredentialStore = {
      read: async () => stored,
      save: async value => { stored = value; },
      clear: async () => { stored = undefined; },
    };
    let offsetMs = 0;
    const engine = new ConnectionEngine(store, liveFetch, () => Date.now() + offsetMs);

    const pending = await engine.start({ origin: baseUrl, label: "BB Live Integration" });
    expect(pending.status).toBe("pending");
    expect(pending.user_code).toBeTruthy();

    const connectPage = await consoleClient.get(`/console/connect?code=${encodeURIComponent(pending.user_code!)}`);
    expect(connectPage.status).toBe(200);
    const connectHtml = await connectPage.text();
    const connectFields = extractHiddenFields(connectHtml);
    expect(connectFields.org_id).toBe(orgId);
    expect(connectFields.scope).toBe(`org:${orgId}`);

    const approveRes = await consoleClient.postForm("/console/connect", {
      ...connectFields,
      decision: "approve",
    });
    expect(approveRes.status).toBe(200);

    offsetMs += 5_000;
    const connected = await engine.poll();
    expect(connected.status).toBe("connected");
    expect(connected.org_id).toBe(orgId);
    expect(connected.scope).toBe(`org:${orgId}`);

    const snap = await engine.current();
    expect(snap.orgId).toBe(orgId);
    expect(snap.connectionId).toMatch(/^[0-9a-f-]{36}$/);
    expect(snap.revision).toMatch(/^[0-9a-f-]{36}$/);

    // 3. KeepClient secrets / runners (nullable labels) / carriers (non-env-file)
    const secrets = await snap.client.secrets(orgId);
    const stagingSecret = secrets.items.find(s => s.name === "STAGING_SECRET");
    expect(stagingSecret?.class).toBe("staging");

    const runners = await snap.client.runners(orgId);
    const liveRunner = runners.items.find(r => r.id === runnerId);
    expect(liveRunner).toBeTruthy();
    expect(liveRunner?.labels).toEqual({ environment: null, platform: null });

    const carriers = await snap.client.carriers(orgId, verifySecretId);
    expect(carriers.items.map(c => c.target.kind).sort()).toEqual(["env-file", "file"]);

    // 4. DeliveryTransport requestDelivery + deployment (pending -> console reject -> rejected)
    const api = snap.client.deliveryApi({ orgId, origin: baseUrl, assertCurrent: async () => {} });
    const ownership = { uid: 1000, gid: 1000, mode: "0600" };
    for (const target of [
      { ...ownership, kind: "file", path: "/srv/live/staging.key" },
      { ...ownership, kind: "yaml-scalar", path: "/srv/live/staging.yaml", field: "services[name=api.v1].token" },
    ]) {
      const request_id = randomUUID();
      const pending = await api.requestDelivery({ secret: "STAGING_SECRET", request_id, runner_id: runnerId, target });
      expect(pending).toMatchObject({ ok: false, request_id, approval: { status: "requested" } });
      await expect(api.requestDelivery({ secret: "PROD_SECRET", request_id: randomUUID(), runner_id: runnerId, target }))
        .rejects.toThrow("delivery_policy_denied");
    }
    const deployReqId = randomUUID();
    const deliveryPending = await api.requestDelivery({
      secret: "STAGING_SECRET",
      request_id: deployReqId,
      runner_id: runnerId,
      target: {
        kind: "env-file",
        path: "/srv/live/staging.env",
        field: "STAGING_KEY",
        uid: 1000,
        gid: 1000,
        mode: "0600",
      },
    }) as { ok: boolean; request_id: string; approval?: { id: string; status: string; url: string } };
    expect(deliveryPending.ok).toBe(false);
    expect(deliveryPending.request_id).toBe(deployReqId);
    expect(deliveryPending.approval?.status).toBe("requested");
    expect(deliveryPending.approval?.url.startsWith(`${baseUrl}/console/approvals/`)).toBe(true);

    const polledPending = await api.deployment(deployReqId) as { ok: boolean; approval?: { status: string } };
    expect(polledPending.ok).toBe(false);
    expect(polledPending.approval?.status).toBe("requested");

    const approvalPath = new URL(deliveryPending.approval!.url).pathname;
    const approvalPage = await consoleClient.get(approvalPath);
    expect(approvalPage.status).toBe(200);
    const approvalFields = extractHiddenFields(await approvalPage.text());
    const rejectRes = await consoleClient.postForm(`${approvalPath}/decision`, {
      ...approvalFields,
      decision: "reject",
      reason: "Rejected in live integration test",
    });
    expect(rejectRes.status).toBe(303);

    const polledRejected = await api.deployment(deployReqId) as { ok: boolean; request_id: string; error_class?: string };
    expect(polledRejected).toEqual({
      ok: false,
      request_id: deployReqId,
      error_class: "permission_denied",
    });

    // 5. Scoped verify + verifyStatus (filters out non-env-file/mcp-config carrier)
    const verifyReqId = randomUUID();
    const verifyPending = await api.verify(orgId, verifySecretId, { request_id: verifyReqId }) as {
      ok: boolean; request_id: string; carriers: Array<{ target: { kind: string }; status: string }>;
    };
    expect(verifyPending.ok).toBe(false);
    expect(verifyPending.request_id).toBe(verifyReqId);
    expect(verifyPending.carriers).toHaveLength(1);
    expect(verifyPending.carriers[0]?.target.kind).toBe("env-file");
    expect(verifyPending.carriers[0]?.status).toBe("pending");

    const verifyStatus = await api.verifyStatus(orgId, verifySecretId, verifyReqId) as {
      request_id: string; carriers: Array<{ target: { kind: string } }>;
    };
    expect(verifyStatus.request_id).toBe(verifyReqId);
    expect(verifyStatus.carriers).toHaveLength(1);
    expect(verifyStatus.carriers[0]?.target.kind).toBe("env-file");

    // 6. Browser mapping link handoff: cross-site Continue -> anonymous login + return cookie -> 2FA -> prefilled form -> confirm -> hostMapping read
    const mappingPath = `/console/connections/${snap.connectionId}/mappings?host_id=${encodeURIComponent(hostId)}`;
    const crossSiteRes = await consoleClient.get(mappingPath, { "Sec-Fetch-Site": "cross-site" }, false);
    expect(crossSiteRes.status).toBe(200);
    const crossSiteHtml = unescapeHtml(await crossSiteRes.text());
    expect(crossSiteHtml).toContain(`href="${mappingPath}"`);
    expect(crossSiteHtml).not.toContain(runnerId);

    const anonConsole = new ConsoleSession(baseUrl, liveFetch);
    const anonSameOrigin = await anonConsole.get(mappingPath);
    expect(anonSameOrigin.status).toBe(303);
    expect(anonSameOrigin.headers.get("Location")).toBe("/console/login");
    expect(anonConsole.cookieNames).toContain("keep_console_return");

    const anonLogin = await anonConsole.postForm("/console/login", { token: adminToken });
    expect(anonLogin.status).toBe(303);
    expect(anonLogin.headers.get("Location")).toBe("/console/login/2fa");
    const anonSecondPage = await anonConsole.get("/console/login/2fa");
    const anonSecondCsrf = extractHiddenFields(await anonSecondPage.text()).csrf;
    const anonRaised = await anonConsole.postForm("/console/login/2fa", {
      csrf: anonSecondCsrf,
      recovery: recoveryCodes[1],
    });
    expect(anonRaised.status).toBe(303);
    expect(anonRaised.headers.get("Location")).toBe(mappingPath);

    const mappingOverview = await consoleClient.get(mappingPath);
    expect(mappingOverview.status).toBe(200);
    const overviewHtml = await mappingOverview.text();
    expect(overviewHtml).toContain(`value="${hostId}"`);
    expect(overviewHtml).toContain(runnerId);

    const previewRes = await consoleClient.get(`${mappingPath}&runner_id=${encodeURIComponent(runnerId)}`);
    expect(previewRes.status).toBe(200);
    const confirmFields = extractHiddenFields(await previewRes.text());
    expect(confirmFields.host_id).toBe(hostId);
    expect(confirmFields.runner_id).toBe(runnerId);

    const confirmedRes = await consoleClient.postForm(`/console/connections/${snap.connectionId}/mappings`, confirmFields);
    expect(confirmedRes.status).toBe(200);
    expect(await confirmedRes.text()).toContain("Mapping confirmed.");

    const readMapping = await snap.client.hostMapping({
      orgId,
      connectionId: snap.connectionId,
      revision: snap.revision,
      hostId,
    });
    expect(readMapping).toMatchObject({
      org_id: orgId,
      connection_id: snap.connectionId,
      revision: snap.revision,
      host_id: hostId,
      runner_id: runnerId,
      runner_status: "offline",
    });

    // 7. Logout + already-revoked token 401 handling
    const savedBeforeLogout = { ...stored! };
    expect(await engine.logout()).toEqual({ status: "disconnected" });
    expect(stored).toBeUndefined();

    let revokedSlot: PrivateConnection | undefined = savedBeforeLogout;
    const revokedEngine = new ConnectionEngine({
      read: async () => revokedSlot,
      save: async v => { revokedSlot = v; },
      clear: async () => { revokedSlot = undefined; },
    }, liveFetch);
    expect(await revokedEngine.logout()).toEqual({ status: "disconnected" });
    expect(revokedSlot).toBeUndefined();
  }, 60_000);
});

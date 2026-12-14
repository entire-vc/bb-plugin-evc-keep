import { expect, test } from "vitest";
import { isDeepStrictEqual } from "node:util";
import { schemas, project } from "../src/client/schemas";
import * as deliverySchemas from "../src/client/delivery-schemas";
import { canary } from "./canary";

export const fixtures = {
  secret: { id: "s1", name: "example", current_version: "v1", store: { id: "store1", name: "Store", provider: "builtin" } },
  version: { version: "v1", status: "current" },
  carrier: { id: "c1", secret_id: "s1", host: "example", runner_id: "r1", target: { kind: "env-file", path: "/synthetic" }, fingerprint_match: true, status: "registered" },
  runner: { id: "r1", name: "Runner", host: "example", labels: { environment: "test" }, status: "online" },
  operation: { ok: true, request_id: "q1", healthcheck: { status: "ok" }, approval: { id: "a1", status: "pending" } },
  scaffold: { status: "scaffold", modules: ["connection"] },
};
const forbidden = ["value", "plaintext", "credential", "token", "device_code", "fingerprint", "length", "unexpected"];
function taint(input: unknown, value: string): unknown {
  if (Array.isArray(input)) return input.map(item => taint(item, value));
  if (input && typeof input === "object") return {
    ...Object.fromEntries(Object.entries(input).map(([key, val]) => [key, taint(val, value)])),
    ...Object.fromEntries(forbidden.map(key => [key, key === "length" ? 123 : value])),
  };
  return input;
}
function containsForbidden(input: unknown): boolean {
  if (Array.isArray(input)) return input.some(containsForbidden);
  return !!input && typeof input === "object" && Object.entries(input).some(([key, val]) => forbidden.includes(key) || containsForbidden(val));
}
for (const [name, schema] of Object.entries(schemas)) {
  test(`${name}: closed projection strips forbidden fields at every object level`, () => {
    const c = canary();
    expect(c.forms.every(value => c.detects(taint(fixtures[name as keyof typeof fixtures], value)))).toBe(true);
    for (const value of c.forms) {
      const output = project<unknown>(schema, taint(fixtures[name as keyof typeof fixtures], value));
      expect(c.detects(output), "canary escaped projection").toBe(false);
      expect(containsForbidden(output), "forbidden field escaped projection").toBe(false);
      expect(isDeepStrictEqual(output, fixtures[name as keyof typeof fixtures])).toBe(true);
    }
  });
  test(`${name}: malformed fields fail without retaining raw payload`, () => {
    const c = canary();
    let error: unknown;
    try { project<unknown>(schema, { value: c.forms[0] }); } catch (caught) { error = caught; }
    expect(error instanceof Error).toBe(true);
    expect(c.detects([String(error), error]), "parser error retained input").toBe(false);
  });
}

test("runner schema accepts null labels and nullable label fields", () => {
  expect(project(schemas.runner, { id: "r1", name: "Runner", host: "example", labels: null, status: "offline" }))
    .toEqual({ id: "r1", name: "Runner", host: "example", labels: null, status: "offline" });
  expect(project(schemas.runner, { id: "r1", name: "Runner", host: "example", labels: { environment: null, platform: null }, status: "offline" }))
    .toEqual({ id: "r1", name: "Runner", host: "example", labels: { environment: null, platform: null }, status: "offline" });
});

test("delivery schemas allow arbitrary secret class and all seven read carrier kinds while keeping write kinds strict", () => {
  for (const klass of ["dev", "prod", "staging", "backup", "ci"]) {
    expect(project(deliverySchemas.metadata, { id: "s1", name: "SECRET", class: klass }).class).toBe(klass);
  }
  expect(() => project(deliverySchemas.metadata, { id: "s1", name: "SECRET", class: "" })).toThrow("invalid_response");
  const allKinds = ["env-file", "file", "launchd-env", "systemd-credential", "mcp-config", "hermes-config", "yaml-scalar"] as const;
  for (const kind of allKinds) {
    expect(project(deliverySchemas.carrier, { id: "c1", host: "h1", target: { kind, path: "/srv/app/cfg" }, status: "registered" }).target.kind).toBe(kind);
    expect(project(deliverySchemas.verification, {
      ok: false, request_id: "r1",
      carriers: [{ id: "c1", host: "h1", target: { kind, path: "/srv/app/cfg" }, status: "pending" }],
    }).carriers[0].target.kind).toBe(kind);
    const target = { kind, path: "/srv/app/cfg", uid: 1000, gid: 1000, mode: "0600" };
    const write = {
      secret: "SECRET", request_id: "r1", runner_id: "run1",
      target: kind === "file" ? target : { ...target, field: kind === "mcp-config" ? "a.b" : "SECRET_KEY" },
    };
    if (["env-file", "mcp-config", "file", "yaml-scalar"].includes(kind)) {
      expect(project(deliverySchemas.deliveryInput, write).target).toEqual(write.target);
      expect(() => project(deliverySchemas.deliveryInput, { ...write, target: { ...target, unit: "" } })).toThrow("invalid_response");
      if (kind === "file")
        expect(() => project(deliverySchemas.deliveryInput, { ...write, target: { ...target, field: "" } })).toThrow("invalid_response");
    } else {
      expect(() => project(deliverySchemas.deliveryInput, write)).toThrow("invalid_response");
    }
  }
});

test("schemas accept RFC3339 timestamps with explicit timezone offsets", () => {
  const stamped = "2026-12-13T15:04:05.123456+03:00";
  expect(project(schemas.secret, { ...fixtures.secret, created_at: stamped, updated_at: stamped }).created_at).toBe(stamped);
  expect(project(schemas.runner, { ...fixtures.runner, last_seen_at: stamped }).last_seen_at).toBe(stamped);
  expect(project(schemas.carrier, { ...fixtures.carrier, last_verified_at: stamped }).last_verified_at).toBe(stamped);
  expect(project(deliverySchemas.metadata, { id: "s1", name: "SECRET", updated_at: stamped }).updated_at).toBe(stamped);
});

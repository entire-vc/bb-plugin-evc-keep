import { randomUUID } from "node:crypto";
import { chmod, link, lstat, mkdir, mkdtemp, readdir, rename, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { createCredentialStore } from "../credential-store";
import type { PrivateConnection } from "../engine";
import { fixture, origin } from "./fixture";

let root: string, profile: string, credentials: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "keep-store-"));
  profile = join(root, "bb");
  credentials = join(root, "credentials");
  await mkdir(profile);
  vi.stubEnv("KEEP_BB_CREDENTIAL_DIRECTORY", undefined);
});
afterEach(async () => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  await rm(root, { force: true, recursive: true });
});
function approved(f = fixture()): PrivateConnection {
  const { status, token, org_id, scope, profile, expires_at } = f.approved();
  return { status: status as "approved", token, org_id, scope, profile: profile as "bb-plugin", expires_at,
    origin, connectionId: randomUUID(), revision: randomUUID() };
}
const file = (path = profile, fileDirectory = credentials) =>
  createCredentialStore(() => path, "evc-keep", { fileDirectory });
async function rejected(operation: Promise<unknown>) {
  const reason = await operation.then(() => "", error => String(error));
  expect(reason === "KeepError: configuration", "the worker must reject the operation").toBe(true);
}

test("the private file atomically replaces a profile record and restores it after restart", async () => {
  const record = approved(), replacement = approved(), first = file();
  const otherDirectory = join(root, "bb-other");
  await mkdir(otherDirectory);
  const other = file(otherDirectory);
  await expect(first.read()).resolves.toBeUndefined();
  await first.save(record);
  expect((await lstat(credentials)).mode & 0o777).toBe(0o700);
  await expect(other.read()).resolves.toBeUndefined();
  await other.save(replacement);
  const alias = join(root, "alias");
  await symlink(profile, alias);
  expect((await file(alias).read())?.token === record.token).toBe(true);
  expect((await other.read())?.token === replacement.token).toBe(true);
  await first.save(replacement);
  const restored = await file().read();
  expect(restored?.token === replacement.token).toBe(true);
  expect(restored?.origin).toBe(origin);
  expect(restored?.org_id).toBe(replacement.org_id);
  expect(restored?.connectionId).toBe(replacement.connectionId);
  expect(restored?.revision).toBe(replacement.revision);
  expect(restored?.expires_at).toBe(replacement.expires_at);
  const slots = await readdir(credentials);
  expect(slots).toHaveLength(2);
  for (const slot of slots) expect((await lstat(join(credentials, slot))).mode & 0o777).toBe(0o600);
  await file().clear();
  await file().clear();
  await expect(first.read()).resolves.toBeUndefined();
  expect((await other.read())?.token === replacement.token).toBe(true);
});

test("the fallback refuses BB directories and paths with insecure credential directories", async () => {
  const value = approved();
  await file().save(value);
  for (const path of [profile, join(profile, "secret"), root, relative(process.cwd(), credentials)]) {
    await rejected(file(profile, path).save(value));
  }
  const alias = join(root, "profile-alias");
  await symlink(profile, alias);
  await rejected(file(profile, join(alias, "secret")).save(value));
  await chmod(credentials, 0o755);
  await rejected(file().read());
  await rejected(file().save(value));
  await rejected(file().clear());
  await chmod(credentials, 0o700);
  const moved = credentials + "-moved";
  await rename(credentials, moved);
  await symlink(moved, credentials);
  await rejected(file().read());
  await rejected(file().save(value));
  await rejected(file().clear());
  expect((await file(profile, moved).read())?.token === value.token).toBe(true);
});

test("the fallback refuses insecure files and never overwrites or removes a link", async () => {
  const value = approved();
  await file().save(value);
  const [name] = await readdir(credentials), slot = join(credentials, name);
  await chmod(slot, 0o644);
  await rejected(file().read());
  await rejected(file().save(value));
  await rejected(file().clear());
  await chmod(slot, 0o600);
  const moved = slot + "-moved";
  await rename(slot, moved);
  await link(moved, slot);
  await rejected(file().save(value));
  await rm(slot);
  await symlink(moved, slot);
  await rejected(file().read());
  await rejected(file().save(value));
  await rejected(file().clear());
  expect((await lstat(slot)).isSymbolicLink()).toBe(true);
  await rm(slot);
  await rename(moved, slot);
  const identity = vi.spyOn(process as NodeJS.Process & { geteuid(): number }, "geteuid")
    .mockReturnValue(process.geteuid!() + 1);
  await rejected(file().read());
  identity.mockRestore();
  expect((await file().read())?.token === value.token).toBe(true);
  const encoded = Buffer.from(JSON.stringify(value)).toString("base64url");
  await writeFile(slot, encoded + "!");
  await rejected(file().read());
  await writeFile(slot, Buffer.from(JSON.stringify(value) + " ".repeat(2049)).toString("base64url"));
  await rejected(file().read());
});

test("credential slots require an absolute host profile and a plugin identity", async () => {
  const options = { fileDirectory: credentials };
  await file().save(approved());
  await rejected(createCredentialStore(() => relative(process.cwd(), profile), "evc-keep", options).read());
  await rejected(createCredentialStore(() => profile, "", options).read());
  const missing = async () => ({ code: 1, output: "", hadDiagnostic: false });
  await rejected(createCredentialStore(() => profile, "evc-keep", { platform: "win32", run: missing }).read());
});

for (const platform of ["darwin", "linux"] as const) {
  test(`${platform} secret tool uses stdin and classifies absence separately from failure`, async () => {
    const f = fixture(), value = approved(f), mac = platform === "darwin";
    let stored: string | undefined, fail = false, writes = 0;
    const observed: unknown[] = [];
    const records: string[] = [];
    const run = async (path: string, args: string[], input?: string) => {
      observed.push([path, args]);
      expect(path).toBe(mac ? "/usr/bin/security" : "/usr/bin/secret-tool");
      if (fail) return { code: 1, output: value.token, hadDiagnostic: true };
      if (input) {
        expect(args[0]).toBe(mac ? "-q" : "store");
        const record = mac ? input.trimEnd().split(" ").at(-1)! : input;
        const decoded = JSON.parse(Buffer.from(record, "base64url").toString("utf8"));
        expect(decoded.token === value.token).toBe(true);
        expect(decoded.device_code === undefined).toBe(true);
        stored = record;
        records.push(record);
        writes++;
        return { code: 0, output: "", hadDiagnostic: false };
      }
      if (args[0] === (mac ? "delete-generic-password" : "clear")) {
        stored = undefined;
        return { code: 0, output: "", hadDiagnostic: false };
      }
      return stored ? { code: 0, output: stored + "\n", hadDiagnostic: false }
        : { code: mac ? 44 : 1, output: "", hadDiagnostic: mac };
    };
    const store = createCredentialStore(() => profile, "evc-keep", { platform, run });
    await expect(store.read()).resolves.toBeUndefined();
    await store.save(value);
    expect(writes).toBe(1);
    expect((await store.read())?.token === value.token).toBe(true);
    await store.clear();
    await expect(store.read()).resolves.toBeUndefined();
    fail = true;
    const error = await store.read().catch(problem => problem as Error);
    expect(String(error)).toBe("KeepError: configuration");
    await rejected(store.save(value));
    f.clean([observed, String(error)]);
    const hasEnvelope = (surface: unknown) => records.some(record => JSON.stringify(surface).includes(record));
    expect(hasEnvelope([records[0]])).toBe(true);
    expect(hasEnvelope(observed), "the protected record reached argv").toBe(false);
  });
}

test("only canonical approved worker records are persisted", async () => {
  const value = approved(), store = file();
  await rejected(store.save({ ...value, origin: origin + "/" }));
  const longOrigin = "https://" + "a.".repeat(2048) + "test";
  await rejected(store.save({ ...value, origin: longOrigin }));
  await rejected(store.save({ ...value, token: value.token.replace("keep_a_", "keep_u_") }));
  await expect(store.read()).resolves.toBeUndefined();
  await store.save(value);
  expect((await store.read())?.token === value.token).toBe(true);
});

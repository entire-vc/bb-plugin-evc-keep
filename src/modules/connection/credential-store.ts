import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { constants, type Stats } from "node:fs";
import { lstat, mkdir, open, realpath, rename, unlink } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, sep } from "node:path";
import { KeepError, project } from "../../client/projection";
import { checkedOrigin } from "./contracts";
import type { CredentialStore, PrivateConnection } from "./engine";
import { storedConnection } from "./worker-contract";

const service = "entire-vc.bb-plugin-evc-keep";
// Leaves room for command syntax in security's 4096-byte interactive line.
const maximumRecordBytes = 2048;
const unavailable = () => new KeepError("configuration");
const hasCode = (error: unknown, code: string) => (error as NodeJS.ErrnoException | undefined)?.code === code;
type CredentialTool = (path: string, args: string[], input?: string) =>
  Promise<{ code: number; output: string; hadDiagnostic: boolean }>;

const runCredentialTool: CredentialTool = (path, args, input) => new Promise((resolve, reject) => {
  const child = execFile(path, args, { timeout: 5000, maxBuffer: 8192 }, (error, stdout, stderr) => {
    if (error && typeof error.code !== "number") return reject(unavailable());
    resolve({ code: Number(error?.code ?? 0), output: stdout, hadDiagnostic: stderr.length > 0 });
  });
  child.stdin?.on("error", () => reject(unavailable()));
  child.stdin?.end(input);
});

function nativeStore(platform: NodeJS.Platform, run: CredentialTool, account: string) {
  const mac = platform === "darwin";
  if (!mac && platform !== "linux") throw unavailable();
  const path = mac ? "/usr/bin/security" : "/usr/bin/secret-tool";
  const slot = mac ? ["-s", service, "-a", account] : ["service", service, "profile", account];
  const readOrClear = async (operation: "read" | "clear") => {
    const read = operation === "read";
    const args = mac ? [read ? "find-generic-password" : "delete-generic-password", ...slot, ...(read ? ["-w"] : [])]
      : [read ? "lookup" : "clear", ...slot];
    const result = await run(path, args);
    if (result.code === 0) return result.output.trimEnd();
    if (mac ? result.code === 44 : result.code === 1 && !result.hadDiagnostic && !result.output) return;
    throw unavailable();
  };
  return {
    read: () => readOrClear("read"),
    async clear() { await readOrClear("clear"); },
    async save(record: string) {
      // The interactive security tool accepts a single line. Both dynamic fields
      // are restricted to shell-independent alphabets before entering its parser.
      const args = mac ? ["-q", "-i"] : ["store", "--label=Keep for BB", ...slot];
      const input = mac ? `add-generic-password -U -s ${service} -a ${account} -w ${record}\n` : record;
      if ((await run(path, args, input)).code !== 0) throw unavailable();
    },
  };
}

function privateDirectory(info: Stats) {
  if (!info.isDirectory() || info.uid !== process.geteuid?.() || (info.mode & 0o7777) !== 0o700) throw unavailable();
}
function privateFile(info: Stats) {
  if (!info.isFile() || info.uid !== process.geteuid?.() || (info.mode & 0o7777) !== 0o600 || info.nlink !== 1)
    throw unavailable();
}
function within(parent: string, path: string) {
  const suffix = relative(parent, path);
  return suffix === "" || (suffix !== ".." && !suffix.startsWith(".." + sep) && !isAbsolute(suffix));
}
async function fallbackDirectory(configured: string, profile: string) {
  if (!isAbsolute(configured)) throw unavailable();
  const directory = join(await realpath(dirname(configured)), basename(configured));
  if (within(profile, directory) || within(directory, profile)) throw unavailable();
  return directory;
}
const statIfPresent = (path: string) => lstat(path).catch(error => {
  if (!hasCode(error, "ENOENT")) throw error;
});

function fileStore(directory: string, account: string) {
  const target = join(directory, account);
  async function checkSlot() {
    const file = await statIfPresent(target);
    if (file) privateFile(file);
    return file;
  }
  return {
    async read() {
      const parent = await statIfPresent(directory);
      if (!parent) return;
      privateDirectory(parent);
      if (!await checkSlot()) return;
      const file = await open(target, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      try {
        privateFile(await file.stat());
        const content = Buffer.alloc(maximumRecordBytes + 1);
        let length = 0;
        while (length < content.length) {
          const { bytesRead } = await file.read(content, length, content.length - length);
          if (!bytesRead) break;
          length += bytesRead;
        }
        return content.toString("utf8", 0, length);
      } finally { await file.close(); }
    },
    async save(content: string) {
      await mkdir(directory, { mode: 0o700 }).catch(error => { if (!hasCode(error, "EEXIST")) throw error; });
      privateDirectory(await lstat(directory));
      await checkSlot();
      const temporary = join(directory, `.${account}.${randomUUID()}`);
      const file = await open(temporary, "wx", 0o600);
      try {
        try {
          privateFile(await file.stat());
          await file.writeFile(content);
          await file.sync();
        } finally { await file.close(); }
        await rename(temporary, target);
      } finally {
        await unlink(temporary).catch(error => { if (!hasCode(error, "ENOENT")) throw error; });
      }
    },
    async clear() {
      const parent = await statIfPresent(directory);
      if (!parent) return;
      privateDirectory(parent);
      if (await checkSlot()) await unlink(target).catch(error => { if (!hasCode(error, "ENOENT")) throw error; });
    },
  };
}

function checkedRecord(value: PrivateConnection): PrivateConnection {
  const projected = project(storedConnection, value);
  const origin = checkedOrigin(value.origin);
  if (origin !== value.origin) throw unavailable();
  return { ...projected, origin };
}

export function createCredentialStore(profileDirectory: () => string, pluginId: string,
  { fileDirectory = process.env.KEEP_BB_CREDENTIAL_DIRECTORY, platform = process.platform, run = runCredentialTool }:
  { fileDirectory?: string; platform?: NodeJS.Platform; run?: CredentialTool } = {}): CredentialStore {
  async function backend() {
    const path = profileDirectory();
    if (!isAbsolute(path) || !pluginId) throw unavailable();
    const profile = await realpath(path);
    const account = createHash("sha256").update(JSON.stringify([pluginId, profile])).digest("hex");
    return fileDirectory === undefined ? nativeStore(platform, run, account)
      : fileStore(await fallbackDirectory(fileDirectory, profile), account);
  }
  return {
    async read() {
      try {
        const record = await (await backend()).read();
        if (record === undefined) return;
        if (record.length > maximumRecordBytes || !/^[A-Za-z0-9_-]+$/.test(record)) throw unavailable();
        const decoded: PrivateConnection = JSON.parse(Buffer.from(record, "base64url").toString("utf8"));
        return checkedRecord(decoded);
      } catch { throw unavailable(); }
    },
    async save(connection) {
      try {
        const record = Buffer.from(JSON.stringify(checkedRecord(connection))).toString("base64url");
        if (record.length > maximumRecordBytes) throw unavailable();
        await (await backend()).save(record);
      } catch { throw unavailable(); }
    },
    async clear() {
      try { await (await backend()).clear(); }
      catch { throw unavailable(); }
    },
  };
}

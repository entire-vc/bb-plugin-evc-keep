import { constants } from "node:fs";
import { lstat, open } from "node:fs/promises";
import { dirname, isAbsolute } from "node:path";
import { z } from "zod";
import { KeepError, project } from "../../client/projection";
import { envField, mcpField, yamlField } from "../../client/delivery-schemas";
import * as s from "./schemas";
import type { DeliveryField, DeliveryIdentity, DeliveryTuple } from "./worker";

const tuple = z.strictObject({ orgId: s.id, hostId: s.id, runnerId: s.id });
const owner = tuple.extend(s.identity.shape);
const target = tuple.extend({ connectionId: s.id, secretId: s.id, path: s.path });
const destination = z.discriminatedUnion("kind", [
  target.extend({ kind: z.literal("env-file"), field: envField }),
  target.extend({ kind: z.literal("mcp-config"), field: mcpField }),
  target.extend({ kind: z.literal("file") }),
  target.extend({ kind: z.literal("yaml-scalar"), field: yamlField }),
]);
const policy = z.strictObject({ ownership: z.array(owner), destinations: z.array(destination) });
const maximumBytes = 128 * 1024;
const unavailable = () => new KeepError("configuration");

function sameRunner(a: DeliveryTuple, b: DeliveryTuple) {
  return a.orgId === b.orgId && a.hostId === b.hostId && a.runnerId === b.runnerId;
}

function unique<T>(matches: T[]): T {
  if (matches.length !== 1) throw unavailable();
  return matches[0];
}

export function deliveryPolicy(path = process.env.KEEP_BB_DELIVERY_POLICY_FILE):
  { identity: DeliveryIdentity; field: DeliveryField } {
  return {
    identity: { async resolve(input, signal) {
      const { ownership } = await readPolicy(path, signal);
      const { uid, gid } = unique(ownership.filter(row => sameRunner(row, input)));
      return { uid, gid };
    } },
    field: { async resolve(input, signal) {
      const { destinations } = await readPolicy(path, signal);
      const selected = unique(destinations.filter(row => sameRunner(row, input) &&
        row.connectionId === input.connectionId && row.secretId === input.secretId &&
        row.kind === input.kind && row.path === input.path));
      return selected.kind === "file" ? {} : { field: selected.field };
    } },
  };
}

async function readPolicy(path: string | undefined, signal?: AbortSignal) {
  if (!path) throw new KeepError("delivery_policy_missing");
  try {
    signal?.throwIfAborted();
    if (!isAbsolute(path)) throw unavailable();
    const uid = process.geteuid?.();
    const directory = await lstat(dirname(path));
    if (!directory.isDirectory() || directory.uid !== uid || (directory.mode & 0o7777) !== 0o700)
      throw unavailable();
    const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const info = await file.stat();
      if (!info.isFile() || info.uid !== uid || (info.mode & 0o7777) !== 0o600 || info.nlink !== 1)
        throw unavailable();
      const content = Buffer.alloc(maximumBytes + 1);
      let length = 0;
      while (length < content.length) {
        const { bytesRead } = await file.read(content, length, content.length - length);
        if (!bytesRead) break;
        length += bytesRead;
      }
      signal?.throwIfAborted();
      if (length > maximumBytes) throw unavailable();
      return project(policy, JSON.parse(content.toString("utf8", 0, length)));
    } finally { await file.close(); }
  } catch { throw unavailable(); }
}

export async function validateDeliveryPolicy(signal?: AbortSignal) {
  const { ownership, destinations } = await readPolicy(process.env.KEEP_BB_DELIVERY_POLICY_FILE, signal);
  const runnerKey = ({ orgId, hostId, runnerId }: DeliveryTuple) => JSON.stringify([orgId, hostId, runnerId]);
  const owners = new Set(ownership.map(runnerKey));
  const targets = new Set<string>();
  if (owners.size !== ownership.length) throw unavailable();
  for (const row of destinations) {
    const runner = runnerKey(row);
    const key = JSON.stringify([runner, row.connectionId, row.secretId, row.kind, row.path]);
    if (!owners.has(runner) || targets.has(key)) throw unavailable();
    targets.add(key);
  }
}

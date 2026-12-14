// Worker-only metadata cache and rate-budget coordinator. Stores only projected
// metadata (never raw HTTP responses, tokens, or secret values).
import { z } from "zod";
import type { KeepClient } from "./http";
import { carrier, secret, version } from "./schemas";
import { project } from "./projection";

export interface CatalogKey {
  origin: string;
  orgId: string;
  connectionId: string;
  revision: string;
}

type SecretItem = z.infer<typeof secret>;
type VersionItem = z.infer<typeof version>;
type CarrierItem = z.infer<typeof carrier>;

interface CachedEntry {
  secrets?: { items: SecretItem[]; expiresAt: number };
  versions: Map<string, { items: VersionItem[]; expiresAt: number }>;
  carriers: Map<string, { items: CarrierItem[]; expiresAt: number }>;
}

interface Bucket {
  tokens: number;
  last: number;
  tail: Promise<void>;
}

export interface CatalogCoordinatorOptions {
  ttlMs?: number;
  burst?: number;
  perMinute?: number;
  concurrency?: number;
  now?: () => number;
}

const secretListSchema = z.object({ items: z.array(secret) });
const versionListSchema = z.object({ items: z.array(version) });
const carrierListSchema = z.object({ items: z.array(carrier) });

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  signal?.throwIfAborted();
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal?.reason ?? new DOMException("Aborted", "AbortError"));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

export async function mapConcurrent<T, R>(
  items: readonly T[],
  limit: number,
  worker: (item: T) => Promise<R>,
  signal?: AbortSignal,
): Promise<R[]> {
  if (items.length === 0) return [];
  const concurrency = Math.max(1, Math.min(limit, items.length));
  const results = new Array<R>(items.length);
  let next = 0;
  const run = async () => {
    while (next < items.length) {
      signal?.throwIfAborted();
      const index = next++;
      results[index] = await worker(items[index]);
    }
  };
  await Promise.all(Array.from({ length: concurrency }, run));
  return results;
}

/** Coordinates bounded-concurrency Keep catalog reads with short-TTL caching and rate pacing. */
export class CatalogCoordinator {
  readonly #ttlMs: number;
  readonly #burst: number;
  readonly #ratePerMs: number;
  readonly #concurrency: number;
  readonly #now: () => number;
  readonly #entries = new Map<string, CachedEntry>();
  readonly #buckets = new Map<string, Bucket>();

  constructor(options: CatalogCoordinatorOptions = {}) {
    this.#ttlMs = options.ttlMs ?? 30_000;
    this.#burst = options.burst ?? 16;
    this.#ratePerMs = (options.perMinute ?? 60) / 60_000;
    this.#concurrency = options.concurrency ?? 3;
    this.#now = options.now ?? Date.now;
  }

  #keyString(key: CatalogKey): string {
    return `${key.origin}\0${key.orgId}\0${key.connectionId}\0${key.revision}`;
  }

  #bucketKey(key: CatalogKey): string {
    return `${key.origin}\0${key.orgId}`;
  }

  #entry(key: CatalogKey): CachedEntry {
    const id = this.#keyString(key);
    let entry = this.#entries.get(id);
    if (!entry) {
      entry = { versions: new Map(), carriers: new Map() };
      this.#entries.set(id, entry);
    }
    return entry;
  }

  #bucket(id: string): Bucket {
    let bucket = this.#buckets.get(id);
    if (!bucket) {
      bucket = { tokens: this.#burst, last: this.#now(), tail: Promise.resolve() };
      this.#buckets.set(id, bucket);
    }
    return bucket;
  }

  async #acquire(bucket: Bucket, signal?: AbortSignal): Promise<void> {
    const wait = bucket.tail.then(async () => {
      while (true) {
        signal?.throwIfAborted();
        const now = this.#now();
        const elapsed = Math.max(0, now - bucket.last);
        bucket.tokens = Math.min(this.#burst, bucket.tokens + elapsed * this.#ratePerMs);
        bucket.last = now;
        if (bucket.tokens >= 1) {
          bucket.tokens -= 1;
          return;
        }
        const waitMs = Math.max(1, Math.ceil((1 - bucket.tokens) / this.#ratePerMs));
        await sleep(waitMs, signal);
      }
    });
    bucket.tail = wait.catch(() => {});
    await wait;
  }

  invalidate(key?: Partial<CatalogKey>): void {
    if (!key) {
      this.#entries.clear();
      return;
    }
    if (key.origin && key.orgId && key.connectionId && key.revision) {
      this.#entries.delete(this.#keyString(key as CatalogKey));
      return;
    }
    for (const entryKey of [...this.#entries.keys()]) {
      const [origin, orgId, connectionId, revision] = entryKey.split("\0");
      if ((!key.origin || origin === key.origin) && (!key.orgId || orgId === key.orgId) &&
        (!key.connectionId || connectionId === key.connectionId) && (!key.revision || revision === key.revision)) {
        this.#entries.delete(entryKey);
      }
    }
  }

  async secrets(client: KeepClient, orgId: string, key?: CatalogKey, signal?: AbortSignal, bucket?: Bucket): Promise<SecretItem[]> {
    const entry = key ? this.#entry(key) : undefined;
    if (entry?.secrets && entry.secrets.expiresAt > this.#now()) {
      return entry.secrets.items;
    }
    if (bucket ?? key) {
      await this.#acquire(bucket ?? this.#bucket(this.#bucketKey(key!)), signal);
    }
    const items = project(secretListSchema, await client.secrets(orgId, signal)).items;
    if (entry) {
      entry.secrets = { items, expiresAt: this.#now() + this.#ttlMs };
    }
    return items;
  }

  async versions(client: KeepClient, orgId: string, secretId: string, key?: CatalogKey, signal?: AbortSignal, bucket?: Bucket): Promise<VersionItem[]> {
    const entry = key ? this.#entry(key) : undefined;
    const cached = entry?.versions.get(secretId);
    if (cached && cached.expiresAt > this.#now()) {
      return cached.items;
    }
    if (bucket ?? key) {
      await this.#acquire(bucket ?? this.#bucket(this.#bucketKey(key!)), signal);
    }
    const items = project(versionListSchema, await client.versions(orgId, secretId, signal)).items;
    if (entry) {
      entry.versions.set(secretId, { items, expiresAt: this.#now() + this.#ttlMs });
    }
    return items;
  }

  async carriers(client: KeepClient, orgId: string, secretId: string, key?: CatalogKey, signal?: AbortSignal, bucket?: Bucket): Promise<CarrierItem[]> {
    const entry = key ? this.#entry(key) : undefined;
    const cached = entry?.carriers.get(secretId);
    if (cached && cached.expiresAt > this.#now()) {
      return cached.items;
    }
    if (bucket ?? key) {
      await this.#acquire(bucket ?? this.#bucket(this.#bucketKey(key!)), signal);
    }
    const items = project(carrierListSchema, await client.carriers(orgId, secretId, signal)).items;
    if (entry) {
      entry.carriers.set(secretId, { items, expiresAt: this.#now() + this.#ttlMs });
    }
    return items;
  }

  newEphemeralBucket(): Bucket {
    return { tokens: this.#burst, last: this.#now(), tail: Promise.resolve() };
  }

  get concurrency(): number {
    return this.#concurrency;
  }
}

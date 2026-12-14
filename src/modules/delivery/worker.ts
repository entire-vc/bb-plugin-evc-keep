import { randomUUID } from "node:crypto";
import type { z } from "zod";
import type { DeliveryApi } from "../../client/delivery";
import { target as deliveryTarget } from "../../client/delivery-schemas";
import type { DeliveryConnection } from "../../delivery-connection";
export type { DeliveryApi } from "../../client/delivery";
export type { DeliveryConnection } from "../../delivery-connection";
import { project, KeepError } from "../../client/projection";
import * as s from "./schemas";
import { consoleApproval } from "./approval";
import type { DeliveryLedger } from "./ledger";

export interface TrustedContext { threadId: string; signal?: AbortSignal }
export interface DeliveryTuple { orgId: string; hostId: string; runnerId: string }
export interface DeliveryIdentity { resolve(tuple: DeliveryTuple, signal?: AbortSignal): Promise<{ uid: number; gid: number }> }
export interface DeliveryDestination extends DeliveryTuple {
  connectionId: string; secretId: string; kind: z.infer<typeof s.kind>; path: string;
}
export interface DeliveryField { resolve(input: DeliveryDestination, signal?: AbortSignal): Promise<{ field?: string }> }
export interface DeliveryOptions {
  connection(signal?: AbortSignal): Promise<DeliveryConnection>;
  resolve(ctx: TrustedContext): Promise<unknown>;
  identity(tuple: DeliveryTuple, signal?: AbortSignal): Promise<unknown>;
  field(destination: DeliveryDestination, signal?: AbortSignal): Promise<unknown>;
  ledger: DeliveryLedger;
  onMutate?: (key: { origin: string; orgId: string; connectionId: string; revision: string }) => void;
}

// All paths, including direct service callers, get the same input and response
// projection. Never retain responses, upstream errors or arbitrary log fields.
export class DeliveryWorker {
  constructor(private readonly options: DeliveryOptions) {}
  private async safe<T>(run: () => Promise<T>, delivery = false): Promise<T> {
    try { return await run(); } catch (error) {
      if (delivery && error instanceof KeepError && (
        error.code === "host_mapping_missing" || error.code === "delivery_policy_missing" ||
        error.code === "delivery_policy_denied" || error.code === "prod_delivery_policy_denied"
      )) throw new KeepError(error.code);
      throw new KeepError("request_failed");
    }
  }
  private async context(ctx: TrustedContext) {
    ctx.signal?.throwIfAborted();
    const threadId = project(s.id, ctx.threadId);
    const { api, orgId, connectionId, revision, origin } = await this.options.connection(ctx.signal);
    const mapped = project(s.binding, await this.options.resolve({ threadId, signal: ctx.signal }));
    ctx.signal?.throwIfAborted();
    if (mapped.threadId !== threadId) throw new KeepError("configuration");
    return { api, origin, revision: project(s.id, revision), connectionId: project(s.id, connectionId), orgId: project(s.id, orgId), ...mapped };
  }
  scope(ctx: TrustedContext) { return this.safe(async () => project(s.scope, await this.context(ctx))); }
  private async unchanged(before: Awaited<ReturnType<DeliveryWorker["context"]>>, ctx: TrustedContext) {
    const current = await this.context(ctx);
    const same = before.threadId === current.threadId && before.hostId === current.hostId &&
      before.runnerId === current.runnerId && before.orgId === current.orgId &&
      before.connectionId === current.connectionId && before.revision === current.revision && before.origin === current.origin;
    if (!same) throw new KeepError("request_failed");
    return current;
  }
  private async secret(api: DeliveryApi, orgId: string, name: string, signal?: AbortSignal) {
    const list = project(s.inventory, await api.secrets(orgId, signal));
    const matches = list.items.filter(item => item.name === name);
    if (matches.length !== 1) throw new KeepError("request_failed");
    return matches[0];
  }
  private async target(destination: DeliveryDestination, signal?: AbortSignal) {
    const { orgId, hostId, runnerId, kind, path } = destination;
    const ownership = project(s.identity, await this.options.identity(
      { orgId, hostId, runnerId }, signal));
    const selected = project(s.field, await this.options.field(destination, signal));
    return project(deliveryTarget, { kind, path, ...selected, ...ownership, mode: "0600" });
  }
  private async owned(ctx: TrustedContext, requestId: string) {
    const c = await this.context(ctx);
    const row = await this.options.ledger.owned(c, requestId, ctx.signal);
    return { ...c, row };
  }
  private bound<T extends { request_id: string }>(schema: z.ZodType<T>, raw: unknown, requestId: string): T {
    const output = project(schema, raw);
    if (output.request_id !== requestId) throw new KeepError("request_failed");
    return output;
  }
  list(input: unknown, ctx: TrustedContext) { return this.safe(async () => {
    const args = project(s.listInput, input);
    const c = await this.context(ctx);
    const list = project(s.inventory, await c.api.secrets(c.orgId, ctx.signal));
    await this.unchanged(c, ctx);
    return { items: list.items.filter(item => !args.filter || item.name.includes(args.filter)) };
  }); }
  status(input: unknown, ctx: TrustedContext) { return this.safe(async () => {
    const args = project(s.nameInput, input), c = await this.context(ctx);
    const secret = await this.secret(c.api, c.orgId, args.name, ctx.signal);
    const output = project(s.secretStatus, { ...secret,
      carriers: project(sCarrierList, await c.api.carriers(c.orgId, secret.id, ctx.signal)).items });
    await this.unchanged(c, ctx);
    return output;
  }); }
  request(input: unknown, ctx: TrustedContext) { return this.safe(async () => {
    const args = project(s.requestInput, input), c = await this.context(ctx);
    const secret = await this.secret(c.api, c.orgId, args.name, ctx.signal);
    const destination = { orgId: c.orgId, connectionId: c.connectionId,
      hostId: c.hostId, runnerId: c.runnerId, secretId: secret.id,
      kind: args.target_kind, path: args.path };
    const target = await this.target(destination, ctx.signal);
    const requestId = randomUUID();
    await this.unchanged(c, ctx);
    await this.options.ledger.reserve(c, { requestId, operation: "delivery", secret,
      target: { kind: args.target_kind, path: args.path }, state: "submitting" }, ctx.signal);
    const fresh = await this.unchanged(c, ctx);
    const currentTarget = await this.target(destination, ctx.signal);
    if (JSON.stringify(target) !== JSON.stringify(currentTarget))
      throw new KeepError("configuration");
    // Keep resolves deployments by name. The destination policy and ledger retain the catalog ID.
    const raw = await fresh.api.requestDelivery({ secret: secret.name, request_id: requestId,
      runner_id: c.runnerId, target }, ctx.signal).catch(async (error: unknown) => {
        if (!(error instanceof KeepError) || error.code !== "delivery_policy_denied") throw error;
        await this.unchanged(c, ctx);
        await this.options.ledger.settle(c, requestId, "failed", ctx.signal);
        throw new KeepError(secret.class === "prod" ? "prod_delivery_policy_denied" : "delivery_policy_denied");
      });
    const wire = this.bound(s.wireResult, raw, requestId);
    if (wire.approval) consoleApproval(c.origin, wire.approval.url);
    await this.unchanged(c, ctx);
    await this.options.ledger.settle(c, requestId, "submitted", ctx.signal);
    this.options.onMutate?.(fresh);
    return project(s.result, wire);
  }, true); }
  poll(input: unknown, ctx: TrustedContext) { return this.safe(async () => {
    const args = project(s.statusInput, input), c = await this.owned(ctx, args.request_id);
    const output = c.row.operation === "verify"
      ? this.bound(s.verification, await c.api.verifyStatus(c.orgId, c.row.secret.id, args.request_id, ctx.signal), args.request_id)
      : this.bound(s.result, await c.api.deployment(args.request_id, ctx.signal), args.request_id);
    await this.unchanged(c, ctx);
    return output;
  }); }
  check(input: unknown, ctx: TrustedContext) { return this.safe(async () => {
    const args = project(s.nameInput, input), c = await this.context(ctx);
    const secret = await this.secret(c.api, c.orgId, args.name, ctx.signal), requestId = randomUUID();
    await this.unchanged(c, ctx);
    await this.options.ledger.reserve(c, { requestId, operation: "verify", secret, state: "submitting" }, ctx.signal);
    const fresh = await this.unchanged(c, ctx);
    const output = this.bound(s.verification,
      await fresh.api.verify(fresh.orgId, secret.id, { request_id: requestId }, ctx.signal), requestId);
    await this.unchanged(c, ctx);
    await this.options.ledger.settle(c, requestId, "submitted", ctx.signal);
    this.options.onMutate?.(fresh);
    return output;
  }); }
  // Consumed only by the thread UI's native external-browser action. No tool
  // accepts a callback, URL, approval decision or thread identifier.
  openApproval(input: unknown, ctx: TrustedContext, openExternal: (url: string) => Promise<void>) {
    return this.safe(async () => {
      const args = project(s.statusInput, input), c = await this.owned(ctx, args.request_id);
      if (c.row.operation !== "delivery") throw new KeepError("request_failed");
      const wire = this.bound(s.wireResult, await c.api.deployment(args.request_id, ctx.signal), args.request_id);
      if (!wire.approval || wire.approval.status !== "requested") throw new KeepError("request_failed");
      const url = consoleApproval(c.origin, wire.approval.url);
      await this.unchanged(c, ctx);
      await openExternal(url);
      return project(s.result, wire);
    });
  }
}

import { z as zod } from "zod";
const sCarrierList = zod.object({ items: zod.array(s.carrier).max(100) });

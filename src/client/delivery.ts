// Worker-only transport. Never import into an app entry or expose as an RPC DTO.
import { z } from "zod";
import { KeepError, project } from "./projection";
import type { ClientOptions } from "./http";
import * as s from "./delivery-schemas";

export interface DeliveryApi {
  secrets(org: string, signal?: AbortSignal): Promise<unknown>;
  carriers(org: string, secret: string, signal?: AbortSignal): Promise<unknown>;
  requestDelivery(body: unknown, signal?: AbortSignal): Promise<unknown>;
  deployment(id: string, signal?: AbortSignal): Promise<unknown>;
  verify(org: string, secret: string, body: unknown, signal?: AbortSignal): Promise<unknown>;
  verifyStatus(org: string, secret: string, id: string, signal?: AbortSignal): Promise<unknown>;
}
export interface DeliveryBinding { orgId: string; origin: string; assertCurrent(signal?: AbortSignal): Promise<void> }

export class DeliveryTransport implements DeliveryApi {
  #options: ClientOptions;
  #binding: DeliveryBinding;
  constructor(options: ClientOptions, binding: DeliveryBinding) {
    try {
      const url = new URL(options.baseUrl);
      if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash ||
        url.pathname !== "/" || binding.origin !== url.origin) throw new Error();
      project(s.id, binding.orgId);
    } catch { throw new KeepError("configuration"); }
    this.#options = { ...options }; this.#binding = { ...binding };
  }
  #checkApprovalUrl(raw: string, approvalId: string) {
    const url = new URL(raw);
    if (url.origin !== this.#binding.origin || url.username || url.password || url.search || url.hash ||
      url.pathname !== `/console/approvals/${approvalId}`) throw new KeepError("request_failed");
  }
  #projectRejectedDeployment(raw: unknown, requestId: string): z.infer<typeof s.result> {
    if (raw && typeof raw === "object" && "ok" in raw) {
      const value = project(s.result, raw);
      if (value.ok || value.request_id !== requestId || !value.approval ||
        (value.approval.status !== "rejected" && value.approval.status !== "expired")) {
        throw new Error();
      }
      this.#checkApprovalUrl(value.approval.url, value.approval.id);
      return value;
    }
    const denied = project(s.deploymentDenied, raw);
    return project(s.result, { ok: false, request_id: requestId, error_class: denied.error_class });
  }
  async #request<T>(path: string, schema: z.ZodType<T>, signal?: AbortSignal, body?: unknown, deploymentStatusId?: string): Promise<T> {
    let policyDenied = false;
    try {
      signal?.throwIfAborted();
      await this.#binding.assertCurrent(signal);
      const credential = await this.#options.credential();
      if (!credential || /[\x00-\x1f\x7f]/.test(credential)) throw new Error();
      await this.#binding.assertCurrent(signal);
      signal?.throwIfAborted();
      const response = await (this.#options.fetch ?? fetch)(this.#binding.origin + path, {
        method: body === undefined ? "GET" : "POST", redirect: "error", cache: "no-store",
        signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(15_000)]) : AbortSignal.timeout(15_000),
        headers: { Accept: "application/json", Authorization: `Bearer ${credential}`,
          ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      const statusOk = [200, 202].includes(response.status) || (deploymentStatusId !== undefined && response.status === 403);
      if (response.redirected || (response.url && response.url !== this.#binding.origin + path)) throw new Error();
      if (!statusOk) {
        if (path === "/v1/deployments" && response.status === 403 &&
          response.headers.get("Keep-Deploy-Readiness") === "policy_denied") {
          await this.#binding.assertCurrent(signal);
          signal?.throwIfAborted();
          policyDenied = true;
        }
        throw new Error();
      }
      const raw: unknown = await response.json();
      const output = deploymentStatusId !== undefined && response.status === 403
        ? this.#projectRejectedDeployment(raw, deploymentStatusId) as T
        : project(schema, raw);
      await this.#binding.assertCurrent(signal);
      signal?.throwIfAborted();
      return output;
    } catch { throw new KeepError(policyDenied ? "delivery_policy_denied" : "request_failed"); }
  }
  #org(org: string) {
    if (org !== this.#binding.orgId) throw new KeepError("configuration");
    return encodeURIComponent(project(s.id, org));
  }
  #carriersPath(org: string, secret: string) {
    const secretId = encodeURIComponent(project(s.id, secret));
    return `/orgs/${this.#org(org)}/secrets/${secretId}/carriers`;
  }
  async #operation<T extends { request_id: string; approval?: z.infer<typeof s.approval> }>(
    path: string, requestId: string, schema: z.ZodType<T>, signal?: AbortSignal, body?: unknown, deploymentStatusId?: string,
  ) {
    const value = await this.#request(path, schema, signal, body, deploymentStatusId);
    if (value.request_id !== requestId) throw new KeepError("request_failed");
    if (value.approval) {
      this.#checkApprovalUrl(value.approval.url, value.approval.id);
    }
    return value;
  }
  async secrets(org: string, signal?: AbortSignal) {
    const orgPath = this.#org(org);
    const query = new URLSearchParams({ scope_level: "org", scope_id: org });
    return { items: await this.#request(`/orgs/${orgPath}/secrets?${query}`, z.array(s.metadata).max(1000), signal) };
  }
  async carriers(org: string, secret: string, signal?: AbortSignal) {
    return { items: await this.#request(this.#carriersPath(org, secret), z.array(s.carrier).max(100), signal) };
  }
  async requestDelivery(body: unknown, signal?: AbortSignal) {
    const input = project(s.deliveryInput, body);
    return this.#operation("/v1/deployments", input.request_id, s.result, signal, input);
  }
  async deployment(id: string, signal?: AbortSignal) {
    const requestId = project(s.id, id);
    return this.#operation(`/v1/deployments/${encodeURIComponent(requestId)}`, requestId, s.result, signal, undefined, requestId);
  }
  async verify(org: string, secret: string, body: unknown, signal?: AbortSignal) {
    const input = project(s.verifyInput, body);
    return this.#operation(`${this.#carriersPath(org, secret)}/verify`, input.request_id, s.verification, signal, input);
  }
  async verifyStatus(org: string, secret: string, id: string, signal?: AbortSignal) {
    const requestId = project(s.id, id);
    const path = `${this.#carriersPath(org, secret)}/verify/${encodeURIComponent(requestId)}`;
    return this.#operation(path, requestId, s.verification, signal);
  }
}

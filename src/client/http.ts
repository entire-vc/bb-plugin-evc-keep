import { z } from "zod";
import { secret, version, carrier, runner, operation, project, KeepError } from "./schemas";
import { DeliveryTransport, type DeliveryBinding } from "./delivery";

const hostId = z.string().min(1).max(128).regex(/^[^\x00-\x1f\x7f]+$/);
const mappingScope = z.object({ orgId: z.uuid(), connectionId: z.uuid(), revision: z.uuid(), hostId });
const hostMapping = z.object({
  org_id: z.uuid(), connection_id: z.uuid(), revision: z.uuid(), host_id: hostId,
  runner_id: z.uuid(), runner_status: z.enum(["online", "offline"]), confirmed_at: z.iso.datetime({ offset: true }),
});

export interface ClientOptions {
  baseUrl: string;
  credential: () => Promise<string>;
  fetch?: typeof fetch;
  metadataScope?: Readonly<{ orgId: string; scope: string }>;
}
export class KeepClient {
  private readonly origin: string;
  constructor(private readonly options: ClientOptions) {
    try {
      const url = new URL(options.baseUrl);
      if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash || url.pathname !== "/")
        throw new Error();
      this.origin = url.origin;
    } catch { throw new KeepError("configuration"); }
  }
  deliveryApi(binding: DeliveryBinding) {
    return new DeliveryTransport(this.options, binding);
  }
  private async read<T, Missing = never>(path: string, schema: z.ZodType<T>, signal?: AbortSignal, notFound?: () => Missing): Promise<T | Missing> {
    try {
      const response = await (this.options.fetch ?? fetch)(this.origin + path, {
        redirect: "error", cache: "no-store",
        signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(15_000)]) : AbortSignal.timeout(15_000),
        headers: { Accept: "application/json", Authorization: `Bearer ${await this.options.credential()}` },
      });
      if (response.status === 404 && notFound) return notFound();
      if (!response.ok) throw new KeepError("request_failed");
      return project(schema, await response.json());
    } catch { throw new KeepError("request_failed"); }
  }
  async secrets(org: string, signal?: AbortSignal) {
    const binding = this.options.metadataScope;
    if (binding && binding.orgId !== org) throw new KeepError("configuration");
    const [scope_level, scope_id] = binding ? binding.scope.split(":") : ["org", org];
    const query = new URLSearchParams({ scope_level, scope_id });
    return { items: await this.read(`/orgs/${encodeURIComponent(org)}/secrets?${query}`, z.array(secret), signal) };
  }
  secret(org: string, id: string, signal?: AbortSignal) {
    return this.read(`/orgs/${encodeURIComponent(org)}/secrets/${encodeURIComponent(id)}`, secret, signal);
  }
  async versions(org: string, id: string, signal?: AbortSignal) {
    return { items: await this.read(`/orgs/${encodeURIComponent(org)}/secrets/${encodeURIComponent(id)}/versions`, z.array(version), signal) };
  }
  async carriers(org: string, id: string, signal?: AbortSignal) {
    return { items: await this.read(`/orgs/${encodeURIComponent(org)}/secrets/${encodeURIComponent(id)}/carriers`, z.array(carrier), signal) };
  }
  runners(org: string, signal?: AbortSignal) {
    return this.read(`/orgs/${encodeURIComponent(org)}/runners`, z.object({ items: z.array(runner) }), signal);
  }
  async hostMapping(input: z.infer<typeof mappingScope>, signal?: AbortSignal) {
    const { orgId, connectionId, revision, hostId } = project(mappingScope, input);
    const binding = this.options.metadataScope;
    if (binding?.orgId !== orgId || binding.scope !== `org:${orgId}`) throw new KeepError("configuration");
    const query = new URLSearchParams({ revision, host_id: hostId });
    const row = await this.read(`/orgs/${orgId}/connections/${connectionId}/mappings?${query}`, hostMapping, signal, () => null);
    if (row && (row.org_id !== orgId || row.connection_id !== connectionId || row.revision !== revision || row.host_id !== hostId))
      throw new KeepError("invalid_response");
    return row;
  }
  deployment(requestId: string, signal?: AbortSignal) {
    return this.read(`/v1/deployments/${encodeURIComponent(requestId)}`, operation, signal);
  }
}

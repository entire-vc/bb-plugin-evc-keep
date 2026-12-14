import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import { expect } from "vitest";
import { KeepClient } from "../../../client/http";
import { keepMapping } from "../worker";
import { canary } from "../../../../test/canary";

export const orgId = "d8438ab1-e7fd-444a-bf68-f593bdf2cc33";
export const connectionId = "1106569a-b27b-46c1-813e-3c4885100416";
export const revision = "0b4b96ee-82a6-48b0-8d21-d26ca3388d9b";
export const runnerId = "468d650d-2b7c-41d0-a6af-1d504de36fd0";
export const alternateRunner = "22b91ae6-206a-49e9-af4c-9e7d2ef74692";

export function keepFixture() {
  const state = { origin: "https://keep.invalid", orgId, connectionId, revision, hostId: "host-a",
    status: 200, threadOverride: "", environmentOverride: "", override: {}, afterRead: () => {},
    secrets: [] as object[], carriers: [] as object[], afterCarriers: () => {} };
  const c = canary(), urls: URL[] = [];
  const { bb, harness } = createFakePluginHost({ pluginId: "evc-keep", sdk: {
    threads: { get: ({ threadId }) => ({ id: state.threadOverride || threadId, environmentId: threadId, hostId: "agent-claim" }) },
    environments: { get: ({ environmentId }) => ({ id: state.environmentOverride || environmentId,
      hostId: environmentId === "thread-a" ? state.hostId : "host-b" }) },
  } });
  const client = new KeepClient({ baseUrl: state.origin, metadataScope: { orgId, scope: `org:${orgId}` },
    credential: async () => c.forms[0], fetch: async (url, init) => {
      const current = new URL(String(url));
      urls.push(current);
      expect(init?.redirect).toBe("error");
      expect(init?.cache).toBe("no-store");
      expect(new Headers(init?.headers).get("Authorization") === `Bearer ${c.forms[0]}`).toBe(true);
      if (current.pathname.endsWith("/secrets")) return Response.json(state.secrets);
      if (current.pathname.endsWith("/carriers")) {
        state.afterCarriers();
        return Response.json(state.carriers);
      }
      const host = current.searchParams.get("host_id");
      const response = Response.json({ org_id: state.orgId, connection_id: state.connectionId, revision: state.revision,
        host_id: host, runner_id: host === "host-a" ? runnerId : alternateRunner,
        runner_status: "online", confirmed_at: "2026-12-11T00:00:00Z", ...state.override }, { status: state.status });
      state.afterRead();
      return response;
    } });
  const current = async () => ({ client, orgId: state.orgId, connectionId: state.connectionId,
    revision: state.revision, origin: state.origin });
  const connection = { current, client: async () => client, organization: async () => state.orgId };
  return { state, bb, harness, c, client, connection, urls, mapping: keepMapping(bb, connection) };
}

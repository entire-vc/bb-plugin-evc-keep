// @vitest-environment jsdom
import { test, expect } from "vitest";
import { act, createElement } from "react";
import { render, cleanup } from "@testing-library/react";
import { canary } from "../../../../test/canary";
import { ThreadPanel } from "../ui";
import { mappingView } from "../../mapping/ui";
import { project } from "../../../client/projection";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

test("thread UI projects hostile provider data before any plugin DOM surface", async () => {
  const c = canary();
  for (const form of c.forms) expect(c.detects(form)).toBe(true);
  const api = {
    mapping: async () => ({ threadId: "thread-a", hostId: "machine-a", runnerId: "runner-a", canWrite: true,
      inventory: [{ id: "runner-a", name: "Production", host: "host-a", status: "online", value: c.forms[0] }], value: c.forms[1] }),
    read: async () => ({ threadId: "thread-a", hostId: "machine-a", runnerId: "runner-a", items: [{
      requestId: "request-a", operation: "delivery", state: "submitted",
      secret: { id: "secret-a", name: "Database", class: "prod", value: c.forms[2] },
      target: { kind: "env-file", path: "/app/runtime.env", plaintext: c.forms[3] }, value: c.forms[4],
    }], value: c.forms[5] }),
    request: async () => ({ ok: true, request_id: "request-a", host: "machine-a", value: c.forms[0],
      secret: { id: "secret-a", name: "Database", class: "prod", value: c.forms[1] },
      target: { kind: "env-file", path: "/app/runtime.env", value: c.forms[2] },
      approval: { id: "approval-a", status: "requested", url: c.forms[3] } }),
    map: async () => {}, openApproval: async () => {},
  };
  try {
    expect(c.detects(project(mappingView, await api.mapping())), "mapping projection must strip unknown fields").toBe(false);
    await act(async () => { render(createElement(ThreadPanel, { threadId: "thread-a", api })); });
    expect(c.detects(document.body.outerHTML), "forbidden data reached thread UI").toBe(false);
    expect(document.body.textContent?.includes("Database"), "positive control: thread metadata must render").toBe(true);
    const refresh = Array.from(document.querySelectorAll("button")).find(b => b.textContent === "Refresh status");
    expect(Boolean(refresh), "positive control: request action must exist").toBe(true);
    await act(async () => { refresh!.click(); });
    expect(c.detects(document.body.outerHTML), "forbidden data reached request card").toBe(false);
  } finally { cleanup(); }
});

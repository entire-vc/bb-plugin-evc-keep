// @vitest-environment jsdom
import { test, expect } from "vitest";
import { act, createElement } from "react";
import { render, cleanup, fireEvent } from "@testing-library/react";
import { ThreadPanel, type ThreadUiApi } from "../ui";
import { uiFixture } from "./ui-fixture";
import { rejected } from "../../mapping/test/fixture";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const text = () => document.body.textContent ?? "";
const button = (label: string) => Array.from(document.querySelectorAll("button")).find(item => item.textContent === label);
async function click(label: string) {
  expect(Boolean(button(label)), "required action must exist").toBe(true);
  await act(async () => { button(label)!.click(); });
}
async function mount(threadId: string, api?: ThreadUiApi) {
  let result!: ReturnType<typeof render>;
  await act(async () => { result = render(createElement(ThreadPanel, { threadId, api })); });
  return result;
}

test("the legacy UI fixture follows backend admin authority and reloads the selected runner", async () => {
  const f = await uiFixture();
  try {
    f.state.admin = false;
    const ui = await mount("thread-a", f.api);
    expect(Boolean(button("Change runner")), "readonly user must have no mapping editor").toBe(false);
    await rejected(f.api.map({ threadId: "thread-a", runnerId: "runner-b" }), "request_failed");
    expect((await f.worker.resolve({ threadId: "thread-a" })).runnerId).toBe("runner-a");
    f.state.admin = true;
    await act(async () => { ui.rerender(createElement(ThreadPanel, { threadId: "thread-a", api: { ...f.api } })); });
    await click("Change runner");
    await act(async () => { fireEvent.change(document.querySelector("select")!, { target: { value: "runner-b" } }); });
    await click("Save mapping");
    expect((await f.worker.resolve({ threadId: "thread-a" })).runnerId).toBe("runner-b");
    expect(text().includes("Runner: runner-b")).toBe(true);
  } finally { cleanup(); await f.harness.dispose(); }
});

test("thread switching hides previous deliveries and approval always requests external target", async () => {
  const f = await uiFixture();
  try {
    const ui = await mount("thread-a", f.api);
    expect(text().includes("Database thread-a")).toBe(true);
    await act(async () => { ui.rerender(createElement(ThreadPanel, { threadId: "thread-b", api: f.api })); });
    expect(text().includes("Database thread-b")).toBe(true);
    expect(text().includes("Database thread-a")).toBe(false);
    expect(text().includes("machine-b")).toBe(true);
    for (const openLocation of ["panel", "sidebar", "external"]) {
      // mock: unrelated client metadata preference must not affect this action.
      Object.assign(f.api, { openLocation });
      await click("Open approval in Keep");
    }
    expect(f.opened).toEqual(Array.from({ length: 3 }, () => ({ threadId: "thread-b", requestId: "request-thread-b", target: "external" })));
    expect(Boolean(document.querySelector("a[href],iframe,object,embed")), "approval URL must not enter panel DOM").toBe(false);
    await click("Refresh status");
    expect(text().includes("Awaiting approval")).toBe(true);
    const original = f.api.request;
    f.api.request = async (...args) => ({ ...await original(...args) as object, approval: { id: "approval-a", status: "rejected" } });
    await click("Refresh status");
    expect(text().includes("Rejected")).toBe(true);
  } finally { cleanup(); await f.harness.dispose(); }
});

test("mismatched mapping and each ledger coordinate never render another scope", async () => {
  const f = await uiFixture();
  try {
    for (const key of ["threadId", "hostId", "runnerId"]) {
      const api = { ...f.api, read: async (...args: Parameters<ThreadUiApi["read"]>) => ({ ...await f.api.read(...args) as object, [key]: "other" }) };
      await mount("thread-a", api);
      expect(Boolean(document.querySelector("article")), "mismatched scope must not render").toBe(false);
      expect(Boolean(document.querySelector('[role="alert"]'))).toBe(true);
      cleanup();
    }
    await mount("thread-a", { ...f.api, mapping: async () => ({ ...await f.api.mapping({ threadId: "thread-a" }) as object, threadId: "other" }) });
    expect(text().includes("machine-a"), "mismatched machine must not render").toBe(false);
    cleanup();
    for (const key of ["request_id", "host"]) {
      await mount("thread-a", { ...f.api, request: async (...args) => ({ ...await f.api.request(...args) as object,
        [key]: "other", secret: { id: "secret-other", name: "Other scope" } }) });
      await click("Refresh status");
      expect(text().includes("Other scope"), "mismatched request must not render").toBe(false);
      expect(Boolean(document.querySelector('[role="alert"]'))).toBe(true);
      cleanup();
    }
  } finally { cleanup(); await f.harness.dispose(); }
});

test("search and state filter narrow a long list and empty or unavailable states are actionable", async () => {
  const f = await uiFixture();
  try {
    const api = { ...f.api, read: async () => ({ threadId: "thread-a", hostId: "machine-a", runnerId: "runner-a",
      items: Array.from({ length: 40 }, (_, i) => ({ requestId: `request-${i}`, operation: "delivery", state: i % 2 ? "failed" : "submitted",
        secret: { id: "secret-a", name: `Database ${i}` } })) }) };
    await mount("thread-a", api);
    expect(document.querySelectorAll("article").length).toBe(40);
    await act(async () => { fireEvent.change(document.querySelector('input[type="search"]')!, { target: { value: "Database 39" } }); });
    expect(document.querySelectorAll("article").length).toBe(1);
    await act(async () => { fireEvent.change(document.querySelector("select")!, { target: { value: "submitted" } }); });
    expect(document.querySelectorAll("article").length).toBe(0);
    expect(text().includes("No deliveries match the selected filters.")).toBe(true);
    cleanup();
    await mount("thread-a");
    expect(text().includes("A supported Keep connection is required.")).toBe(true);
    expect(document.querySelectorAll("button").length).toBe(0);
  } finally { cleanup(); await f.harness.dispose(); }
});

test("unmapped machine shows admin action, backend denial is visible and no ledger is invented", async () => {
  const f = await uiFixture(false);
  try {
    await mount("thread-a", f.api);
    expect(text().includes("machine not mapped")).toBe(true);
    expect(Boolean(document.querySelector("article"))).toBe(false);
    await click("Map runner");
    await act(async () => { fireEvent.change(document.querySelector("select")!, { target: { value: "runner-a" } }); });
    f.state.admin = false;
    await click("Save mapping");
    expect(Boolean(document.querySelector('[role="alert"]'))).toBe(true);
    expect(f.rows().length).toBe(0);
  } finally { cleanup(); await f.harness.dispose(); }
});

test("revoked inventory is never offered for mapping", async () => {
  const f = await uiFixture(false);
  try {
    f.state.status = "revoked";
    await mount("thread-a", f.api);
    await click("Map runner");
    expect(document.querySelectorAll("option").length, "only the empty choice must remain").toBe(1);
    expect(text().includes("No runners available in Keep.")).toBe(true);
  } finally { cleanup(); await f.harness.dispose(); }
});

test("late provider reply from an aborted load cannot replace current machine or deliveries", async () => {
  const f = await uiFixture();
  let release!: (value: unknown) => void;
  const gate = new Promise<unknown>(resolve => { release = resolve; });
  try {
    const oldApi = { ...f.api, mapping: async () => gate, read: async () => ({ threadId: "thread-a", hostId: "old-host", runnerId: "runner-a",
      items: [{ requestId: "old-request", operation: "delivery", state: "submitted", secret: { id: "secret-a", name: "Stale response" } }] }) };
    const ui = await mount("thread-a", oldApi);
    expect(text().includes("Loading thread data…")).toBe(true);
    await act(async () => { ui.rerender(createElement(ThreadPanel, { threadId: "thread-a", api: f.api })); });
    expect(text().includes("Database thread-a")).toBe(true);
    await act(async () => { release({ ...await f.api.mapping({ threadId: "thread-a" }) as object, hostId: "old-host" }); });
    expect(text().includes("Stale response"), "aborted data must not render").toBe(false);
    expect(text().includes("old-host"), "aborted machine must not render").toBe(false);
    expect(text().includes("Database thread-a")).toBe(true);
  } finally { cleanup(); await f.harness.dispose(); }
});

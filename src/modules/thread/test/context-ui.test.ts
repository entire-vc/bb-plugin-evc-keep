// @vitest-environment jsdom
import { act, createElement } from "react";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";
import { ThreadContextPanel } from "../context-ui";
import { alternateRunner, connectionId, runnerId } from "../../mapping/test/keep-fixture";

afterEach(cleanup);
const origin = "https://keep.invalid";
const machine = { threadId: "thread-a", hostId: "host-a", origin, connectionId,
  runner: { id: runnerId, status: "online" }, secrets: [] };

test("the metadata tab offers only external Keep actions at the configured origin", async () => {
  const load = async () => machine;
  const props = { threadId: "thread-a", load, configuredOrigin: origin };
  const ui = render(createElement(ThreadContextPanel, props));
  const mapping = await screen.findByRole("link", { name: "Open mapping in Keep" });
  const approvals = screen.getByRole("link", { name: "Open approvals in Keep" });
  expect(mapping.getAttribute("href")).toBe(`${origin}/console/connections/${connectionId}/mappings?host_id=host-a`);
  expect(approvals.getAttribute("href")).toBe(`${origin}/console/approvals`);
  for (const link of [mapping, approvals]) {
    expect(link.getAttribute("target")).toBe("_blank");
    expect(link.getAttribute("rel")).toBe("noopener noreferrer");
  }
  expect(screen.queryAllByRole("button")).toHaveLength(0);
  expect(ui.container.querySelector("iframe, object, embed")).toBeNull();
  ui.rerender(createElement(ThreadContextPanel, { ...props, configuredOrigin: "https://other.invalid" }));
  expect(screen.queryAllByRole("link")).toHaveLength(0);
  ui.rerender(createElement(ThreadContextPanel, { ...props, load: async () => ({ ...machine, origin: "http://keep.invalid" }) }));
  await screen.findByText("Check the Keep connection address.");
  expect(screen.queryAllByRole("link")).toHaveLength(0);
});

test("switching threads ignores late metadata and refuses a reply for a different thread", async () => {
  let resolveFirst!: (result: unknown) => void;
  const first = new Promise(resolve => { resolveFirst = resolve; });
  const load = async ({ threadId }: { threadId: string }) => threadId === "thread-a" ? first :
    { ...machine, threadId: "thread-b", hostId: "host-b", runner: { id: alternateRunner, status: "offline" } };
  const ui = render(createElement(ThreadContextPanel, { threadId: "thread-a", load }));
  ui.rerender(createElement(ThreadContextPanel, { threadId: "thread-b", load }));
  await screen.findByText(`Runner: ${alternateRunner} (offline)`);
  await act(async () => { resolveFirst(machine); });
  expect(screen.queryByText("host-b")).toBeTruthy();
  expect(screen.queryByText("host-a")).toBeNull();
  ui.rerender(createElement(ThreadContextPanel, { threadId: "thread-b", load: async () => machine }));
  await waitFor(() => expect(screen.queryByText("Thread data unavailable. Check the Keep connection.")).toBeTruthy());
  expect(screen.queryAllByRole("link")).toHaveLength(0);
});

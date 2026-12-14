// @vitest-environment jsdom
import { createElement } from "react";
import { afterEach, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { renderSlot } from "@get-bb/plugin-sdk/testing/app";
import { ConnectionPanel, Panel, type ConnectionUiApi } from "../ui";
import { connectionRpc } from "../contracts";
import { canary } from "../../../../test/canary";
import { fixture, origin, code, start } from "./fixture";

afterEach(cleanup);
const apiFor = (f: ReturnType<typeof fixture>): ConnectionUiApi => ({
  start: input => f.engine.start(input), status: () => f.engine.status(),
  poll: () => f.engine.poll(), logout: () => f.engine.logout(),
});
async function begin() {
  const input = screen.getByLabelText("Keep address") as HTMLInputElement;
  await waitFor(() => expect(input.disabled).toBe(false));
  expect(input.value).toBe("");
  fireEvent.change(input, { target: { value: origin } });
  fireEvent.click(screen.getByRole("button", { name: "Connect through browser" }));
}
test("UI completes contract-mock approval and disconnect without credential inputs", async () => {
  const f = fixture(), openExternal = vi.fn(async (_uri: string) => {});
  const view = render(createElement(ConnectionPanel, { api: apiFor(f), openExternal }));
  await begin();
  expect((await screen.findByLabelText("Confirmation code")).textContent).toBe(code);
  expect(view.container.querySelector('input[type="password"]')).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Open Keep for approval" }));
  await waitFor(() => expect(openExternal).toHaveBeenCalledWith(origin + "/console/connect?code=" + code));
  f.clean(view.container.innerHTML); f.clean(openExternal.mock.calls);
  f.advance(5000); f.setPoll(f.approved());
  await screen.findByText("Keep is connected", {}, { timeout: 2500 });
  f.clean(view.container.innerHTML);
  fireEvent.click(screen.getByRole("button", { name: "Disconnect" }));
  await screen.findByRole("button", { name: "Connect through browser" });
  expect(f.observations()).toMatchObject({ revokeCount: 1, hasStored: false });
  f.clean(view.container.innerHTML);
});
test("the view disables connect without a worker RPC API", () => {
  const view = render(createElement(ConnectionPanel));
  expect((screen.getByRole("button", { name: "Connect through browser" }) as HTMLButtonElement).disabled).toBe(true);
  expect((screen.getByLabelText("Keep address") as HTMLInputElement).value).toBe("");
  expect(screen.getByRole("status").textContent).toContain("unavailable");
  expect(view.container.querySelector('input[type="password"]')).toBeNull();
});
test("the registered panel uses BB RPC and exposes a checked external browser link", async () => {
  const f = fixture();
  const view = renderSlot({ component: Panel }, {}, { experimental_rpcContract: connectionRpc, rpc: {
    connectionStatus: () => f.engine.status(), connectionStart: input => f.engine.start(input),
    connectionPoll: () => f.engine.poll(), connectionLogout: () => f.engine.logout(),
  } });
  await begin();
  const link = await screen.findByRole("link", { name: "Open Keep for approval" });
  expect(link.getAttribute("href")).toBe(origin + "/console/connect?code=" + code);
  expect(link.getAttribute("target")).toBe("_blank");
  expect(link.getAttribute("rel")).toBe("noopener noreferrer");
  f.clean([view.container.innerHTML, view.rpcCalls]);
});
test.each(["https://evil.test", origin + "/elsewhere", "javascript:alert(1)"])("UI does not open an invalid worker response: %s", async hostile => {
  // mock: external RPC return corrupted at its boundary; worker internals stay real elsewhere.
  const openExternal = vi.fn(async (_uri: string) => {});
  const api: ConnectionUiApi = { status: async () => ({ status: "disconnected" }),
    start: async () => ({ status: "pending", origin, user_code: code, verification_uri: hostile }),
    poll: async () => ({ status: "pending" }), logout: async () => ({ status: "disconnected" }) };
  render(createElement(ConnectionPanel, { api, openExternal })); await begin();
  expect((await screen.findByRole("alert")).textContent).toBe("The request failed. Try again.");
  expect(openExternal).not.toHaveBeenCalled(); expect(screen.queryByLabelText("Confirmation code")).toBeNull();
});
test.each([["access_denied", "Connection was denied."], ["expired_token", "The code expired."]])("UI terminal state %s allows a fresh request", async (remote, message) => {
  const f = fixture(); await start(f); f.advance(5000); f.setPoll({ status: remote }); await f.engine.poll();
  render(createElement(ConnectionPanel, { api: apiFor(f), openExternal: async () => {} }));
  await screen.findByText(new RegExp(message));
  const connect = screen.getByRole("button", { name: "Connect through browser" }) as HTMLButtonElement;
  expect(connect.disabled).toBe(true); // URL remains explicit, never restored from a default.
  await begin(); await screen.findByLabelText("Confirmation code");
});
test("UI binds an otherwise valid approval URI to the address explicitly entered", async () => {
  const other = "https://other.keep.test", openExternal = vi.fn(async (_uri: string) => {});
  const pending = { status: "pending", origin: other, user_code: code, verification_uri: other + "/console/connect?code=" + code };
  const api: ConnectionUiApi = { status: async () => ({ status: "disconnected" }),
    start: async () => pending, poll: async () => pending, logout: async () => ({}) };
  const view = render(createElement(ConnectionPanel, { api, openExternal })); await begin();
  await waitFor(() => expect(view.container.querySelector('[aria-busy]')?.getAttribute("aria-busy")).toBe("false"));
  expect(screen.queryByRole("alert")?.textContent === "The request failed. Try again.", "cross-origin approval must be rejected").toBe(true);
  expect(screen.queryByLabelText("Confirmation code")).toBeNull(); expect(openExternal).not.toHaveBeenCalled();
});
test("Cancel clears pending Device Flow and removes its human code", async () => {
  const f = fixture(); render(createElement(ConnectionPanel, { api: apiFor(f), openExternal: async () => {} }));
  await begin(); await screen.findByLabelText("Confirmation code");
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  await screen.findByRole("button", { name: "Connect through browser" });
  expect(await f.engine.status()).toEqual({ status: "disconnected" });
  expect(screen.queryByLabelText("Confirmation code")).toBeNull();
});
test("all encoded upstream errors become one UI message", async () => {
  const c = canary();
  for (const form of c.forms) {
    const api: ConnectionUiApi = { status: async () => ({ status: "disconnected" }),
      start: async () => { throw new Error(form); }, poll: async () => ({}), logout: async () => ({}) };
    const view = render(createElement(ConnectionPanel, { api, openExternal: async () => {} })); await begin();
    await screen.findByRole("alert");
    expect(c.detects(view.container.innerHTML), "encoded error reached UI").toBe(false);
    expect(screen.getByRole("alert").textContent === "The request failed. Try again.").toBe(true); view.unmount();
  }
});

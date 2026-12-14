// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { cleanup, fireEvent, waitFor } from "@testing-library/react";
import { renderSlot } from "@get-bb/plugin-sdk/testing/app";
import { Panel, metadataTab, useInventoryBadge } from "../ui";
import { inventoryContract } from "../model";
import { fixture, now } from "./fixture";
import { canary } from "../../../../test/canary";

beforeEach(() => { vi.spyOn(Date, "now").mockReturnValue(now); });
afterEach(() => { cleanup(); vi.restoreAllMocks(); });
test("filters change DOM, settings persist through RPC, and panel/sidebar receive the selected record", async () => {
  const data = fixture();
  let catalogReads = 0;
  const slot = renderSlot({ component: Panel }, {}, {
    rpc: {
      inventory: () => { catalogReads++; return data; },
      inventoryViewSettings: () => data.settings,
      inventorySettings: (input: unknown) => { data.settings = input as typeof data.settings; return data.settings; },
    },
    experimental_panel: { openTab: () => true },
  });
  await slot.findByText("4 of 4 secrets · earliest deadline first");
  fireEvent.change(slot.getByLabelText("Class"), { target: { value: "backup" } });
  expect(slot.getByText("1 of 4 secrets · earliest deadline first")).toBeTruthy();
  expect(slot.queryByText("Database")).toBeNull();
  fireEvent.click(slot.getByRole("button", { name: "Open metadata" }));
  expect(slot.inspection.navigateCalls).toMatchObject([{ method: "toPluginPanel", path: "keep", options: { subPath: "inventory/backup" } }]);
  fireEvent.change(slot.getByLabelText("Open metadata in"), { target: { value: "sidebar" } });
  await waitFor(() => expect(data.settings.location).toBe("sidebar"));
  await waitFor(() => expect((slot.getByLabelText("Open metadata in") as HTMLSelectElement).value).toBe("sidebar"));
  expect(catalogReads).toBe(1);
  fireEvent.click(slot.getByRole("button", { name: "Open metadata" }));
  expect(slot.inspection.experimental_panelCalls).toMatchObject([{ method: "openTab", options: { target: { secretId: "backup" } } }]);
  expect(metadataTab.experimental_target.validate({ secretId: "backup" })).toBe(true);
  expect(metadataTab.experimental_target.validate({ secretId: "backup", token: "unexpected" })).toBe(false);
});

test("external metadata, console and approval use browser-owned links regardless of view preference", async () => {
  const data = fixture(); data.settings.location = "external";
  const slot = renderSlot({ component: Panel }, {}, { rpc: { inventory: () => data } });
  expect((await slot.findAllByText("Value not set — set it in Keep.")).length).toBe(2);
  expect(slot.queryByRole("button", { name: "Open metadata" })).toBeNull();
  for (const link of slot.getAllByRole("link")) {
    expect(link.getAttribute("target")).toBe("_blank");
    expect(link.getAttribute("rel")).toBe("noopener noreferrer");
    expect(link.getAttribute("href")).toBe("https://keep.invalid/console");
  }
  slot.unmount();
  const requests = renderSlot({ component: Panel }, { view: "Requests" }, { rpc: { inventory: () => data } });
  const link = await requests.findByRole("link", { name: "Open approval in Keep" });
  expect(link.getAttribute("target")).toBe("_blank");
  expect(link.getAttribute("href")).toBe("https://keep.invalid/console/approvals/approval-1");
  expect(requests.getByText("Waiting ·")).toBeTruthy();
});

test("UI strips unknown wire fields and raw errors; badge refreshes after a changed response", async () => {
  const c = canary(), data = fixture();
  const Badge = () => { const value = useInventoryBadge(); return <span>{value?.count ?? 0}</span>; };
  const slot = renderSlot({ component: Panel }, {}, { rpc: { inventory: () => ({ ...data, credential: c.forms[0] }) } });
  await slot.findByText("Database");
  expect(c.detects(slot.container.innerHTML), "UI canary leak").toBe(false);
  slot.unmount();
  const badge = renderSlot({ component: Badge }, {}, { rpc: { inventory: () => data }, experimental_rpcContract: inventoryContract });
  await badge.findByText("2");
  data.requests = []; data.items = [];
  await badge.experimental_invalidateRpc(null);
  await badge.findByText("0");
  badge.unmount();
  for (const form of c.forms) {
    const failed = renderSlot({ component: Panel }, {}, { rpc: { inventory: () => { throw new Error(form); } } });
    await failed.findByText("Metadata unavailable. Connect to Keep or try again.");
    expect(c.detects(failed.container.innerHTML), "UI error leak").toBe(false);
    failed.unmount();
  }
});

test("displays current version from versions list when secret current_version is omitted", async () => {
  const data = fixture();
  data.items = [
    {
      id: "no-top-version", name: "Catalog secret", class: "staging",
      versions: [{ version: "v5", status: "current" }], carriers: [],
    },
  ];
  const slot = renderSlot({ component: Panel }, {}, { rpc: { inventory: () => data } });
  await slot.findByText("Catalog secret");
  expect(slot.queryByText("Value not set — set it in Keep.")).toBeNull();
  expect(slot.getByText("v5")).toBeTruthy();
});

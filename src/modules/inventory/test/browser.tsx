import { renderSlot } from "@get-bb/plugin-sdk/testing/app";
import { KeepPanel } from "../../../app";
import { fixture } from "./fixture";

// mock: external boundary — BB RPC/navigation host. Production components and SDK hooks are used.
const data = fixture();
const slot = renderSlot({ component: KeepPanel }, { subPath: "" }, {
  rpc: {
    inventory: () => data,
    inventoryViewSettings: () => data.settings,
    inventorySettings: (input: unknown) => { data.settings = input as typeof data.settings; return data.settings; },
  },
  experimental_panel: { openTab: () => true },
});
Object.assign(window, { inventoryTest: { inspection: slot.inspection, data } });

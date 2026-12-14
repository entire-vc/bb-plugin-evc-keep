import { expect, test } from "vitest";
import { approvalUrl, badge, consoleOrigin, expiry, filterItems, safeInventory } from "../model";
import { fixture, now } from "./fixture";

test("deadlines include both bounds, nulls and the 14 day reminder without counting due as expired", () => {
  const data = fixture(), [expired, due, unset, current] = data.items;
  expect(data.settings).toEqual({ reminderDays: 14, location: "panel" });
  expect([expired, due, unset, current].map(s => expiry(s, now, 14))).toEqual(["expired", "due", "unset", "current"]);
  expect(expiry(due, now, 13)).toBe("current");
  expect(expiry(due, Date.parse(due.rotation_due_at!), 0)).toBe("expired");
  expect(expiry({ ...unset, expires_at: null, rotation_due_at: null }, now, 14)).toBe("unset");
  expect(expiry({ ...current, rotation_due_at: expired.expires_at }, now, 14)).toBe("expired");
  expect(badge(data, now)).toBe(2);
  expect(badge({ ...data, requests: data.requests.slice(1), items: data.items.slice(1) }, now)).toBe(0);
});

test("nonempty inventory filters by search, class and host, sorts dates then names and limits rotation", () => {
  const items = fixture().items;
  const ids = (search = "", klass = "", host = "", rotation = false) => filterItems(items, search, klass, host, rotation).map(s => s.id);
  expect(ids()).toEqual(["database", "backup", "later", "empty"]);
  expect(ids(" APP-test ", "production", "app-test")).toEqual(["database"]);
  expect(ids("database", "backup")).toEqual([]);
  expect(ids("", "", "backup-test")).toEqual(["backup"]);
  expect(ids("", "", "", true)).toEqual(["database", "backup", "later"]);
  expect(items[0].id).toBe("database");
});

test("console and approval destinations are closed to credential URLs and untrusted origins", () => {
  const origin = "https://keep.invalid", good = `${origin}/console/approvals/approval-1`;
  expect(consoleOrigin(origin)).toBe(origin);
  expect(approvalUrl(good, origin)).toBe(good);
  for (const url of ["http://keep.invalid", "https://user:pass@keep.invalid", `${origin}/other`, `${origin}/?q=x`, `${origin}/#x`, "bad"])
    expect(consoleOrigin(url)).toBe(null);
  for (const url of ["https://other.invalid/console/approvals/a", `${good}?token=x`, `${good}#x`, `${origin}/console/other`, "javascript:void(0)"])
    expect(approvalUrl(url, origin)).toBe(null);
  const data = fixture(); data.requests[0].approval!.url = "https://other.invalid/console/approvals/a";
  expect(safeInventory(data).requests[0].approval!.url).toBeUndefined();
});

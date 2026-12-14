import { safeInventory } from "../model";

export const now = Date.parse("2026-11-28T12:00:00Z");
export const fixture = () => safeInventory({ settings: {}, consoleOrigin: "https://keep.invalid", requests: [
  { request_id: "request-pending", ok: true, approval: { id: "approval-1", status: "requested", url: "https://keep.invalid/console/approvals/approval-1" } },
  { request_id: "request-done", ok: true, version: "v2", approval: { id: "approval-2", status: "approved" } },
], items: [
  { id: "database", name: "Database", class: "production", description: "Application database", current_version: "v2",
    expires_at: "2026-11-27T12:00:00Z", rotation_due_at: "2026-12-10T12:00:00Z", updated_at: "2026-11-20T12:00:00Z",
    versions: [{ version: "v2", status: "current", created_at: "2026-11-20T12:00:00Z" }, { version: "v1", status: "previous" }],
    carriers: [{ id: "carrier-1", secret_id: "database", runner_id: "runner-1", host: "app-test", status: "registered",
      target: { kind: "env-file", path: "/synthetic/database" }, fingerprint_match: false }] },
  { id: "backup", name: "Backup", class: "backup", current_version: "v1", rotation_due_at: "2026-12-12T12:00:00Z", versions: [],
    carriers: [{ id: "carrier-2", secret_id: "backup", runner_id: "runner-2", host: "backup-test", status: "registered",
      target: { kind: "file", path: "/synthetic/backup" }, fingerprint_match: true }] },
  { id: "empty", name: "New integration", class: "test", versions: [], carriers: [] },
  { id: "later", name: "Service", class: "production", expires_at: "2027-01-01T12:00:00Z", versions: [], carriers: [] },
] });

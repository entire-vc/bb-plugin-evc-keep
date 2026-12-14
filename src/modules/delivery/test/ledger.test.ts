import { expect, test } from "vitest";
import { fixture, context, input, denied } from "./fixture";
import { DeliveryLedger, type LedgerEntry } from "../ledger";

test("ledger requires the external host invocation and refreshes the full scope", async () => {
  const f = await fixture();
  try {
    const request = await f.worker.request(input, context), invocation = await f.invocation();
    const args = { threadId: context.threadId, requestId: request.request_id };
    expect((await f.ledger.get(invocation, args)).state).toBe("submitted");
    expect((await f.ledger.list(invocation, { threadId: context.threadId })).items.length).toBe(1);
    for (const forged of [undefined, {}, { admin: true, threadId: context.threadId }, JSON.stringify(invocation)]) {
      await denied(f.ledger.get(forged, args));
      await denied(f.ledger.list(forged, { threadId: context.threadId }));
    }
    await denied(f.ledger.get(invocation, { ...args, requestId: "unknown" }));
    await denied(f.ledger.get(invocation, { ...args, threadId: "foreign" }));
    for (const key of ["org", "connectionId", "revision", "host", "runner"] as const) {
      const original = f.state[key]; f.state[key] = "changed";
      await denied(f.ledger.get(invocation, args));
      f.state[key] = original;
    }
    f.state.effects.resolve = () => { f.state.revision = "rotated"; };
    await denied(f.ledger.get(invocation, args));
    delete f.state.effects.resolve; f.state.revision = "revision-a";
    let reads = 0;
    f.state.effects.connection = () => { if (++reads === 2) f.state.revision = "rotated-after-read"; };
    await denied(f.ledger.get(invocation, args));
    delete f.state.effects.connection; f.state.revision = "revision-a";
    f.state.effects.connection = () => f.revokeInvocation(invocation);
    await denied(f.ledger.get(invocation, args));
    delete f.state.effects.connection;
    f.revokeAuthority();
    await denied(f.ledger.list(invocation, { threadId: context.threadId }));
    expect(f.c.detects([f.state.writes, f.harness.logEntries, f.harness.realtimeSignals])).toBe(false);
  } finally { await f.harness.dispose(); }
});

test("thread ledger honors authority role changes and revocation", async () => {
  const f = await fixture();
  try {
    const request = await f.worker.request(input, context), invocation = await f.invocation();
    const listArgs = { threadId: context.threadId };
    const getArgs = { ...listArgs, requestId: request.request_id };
    expect((await f.ledger.get(invocation, getArgs)).requestId).toBe(request.request_id);
    expect((await f.ledger.list(invocation, listArgs)).items.map(item => item.requestId)).toEqual([request.request_id]);

    f.setRole(invocation, "member");
    await denied(f.ledger.get(invocation, getArgs));
    await denied(f.ledger.list(invocation, listArgs));

    f.setRole(invocation, "reader");
    expect((await f.ledger.get(invocation, getArgs)).requestId).toBe(request.request_id);
    f.state.effects.connection = () => f.setRole(invocation, "member");
    await denied(f.ledger.list(invocation, listArgs));
    delete f.state.effects.connection;

    f.setRole(invocation, "reader");
    expect((await f.ledger.list(invocation, listArgs)).items.map(item => item.requestId)).toEqual([request.request_id]);
    f.revokeInvocation(invocation);
    await denied(f.ledger.get(invocation, getArgs));
    await denied(f.ledger.list(invocation, listArgs));
  } finally { await f.harness.dispose(); }
});

test("immutable reservation survives restart and lost response; duplicate ID cannot overwrite scope", async () => {
  const f = await fixture();
  try {
    f.state.fail = "request";
    await denied(f.worker.request(input, context));
    const invocation = await f.invocation(), args = { threadId: context.threadId };
    const rows = (await f.ledger.list(invocation, args)).items;
    expect(rows.length).toBe(1); expect(rows[0].state).toBe("submitting");
    const scope = await f.worker.scope(context);
    await denied(f.ledger.reserve({ ...scope, revision: "other" }, rows[0]));
    expect((await f.ledger.get(invocation, { ...args, requestId: rows[0].requestId })).state).toBe("submitting");
    // The store uses the same real SQLite database after worker/module recreation.
    const restarted = new DeliveryLedger({ storage: f.bb.storage, current: async () => scope,
      authority: () => undefined });
    expect((await restarted.owned(scope, rows[0].requestId)).state).toBe("submitting");
    f.state.fail = "";
    await f.worker.poll({ request_id: rows[0].requestId }, context);
    expect(f.state.calls.filter(call => call.op === "request").length).toBe(1);
  } finally { await f.harness.dispose(); }
});

test("real SQLite reserve and settle failures deny safely without losing the reserved ID", async () => {
  const f = await fixture();
  try {
    const db = f.bb.storage.database();
    db.exec("CREATE TRIGGER deny_reserve BEFORE INSERT ON keep_delivery_ledger BEGIN SELECT RAISE(ABORT,'denied'); END");
    await denied(f.worker.request(input, context));
    expect(f.state.calls.some(call => call.op === "request")).toBe(false);
    expect(f.state.writes.length).toBe(0);
    db.exec("DROP TRIGGER deny_reserve");
    db.exec("CREATE TRIGGER deny_settle BEFORE UPDATE ON keep_delivery_ledger BEGIN SELECT RAISE(ABORT,'denied'); END");
    await denied(f.worker.request(input, context));
    const invocation = await f.invocation();
    const entries = (await f.ledger.list(invocation, { threadId: context.threadId })).items;
    expect(entries.length).toBe(1); expect(entries[0].state).toBe("submitting");
    expect(f.state.reservations).toEqual([true]);
    expect(f.c.detects([f.state.writes, f.harness.logEntries, f.harness.realtimeSignals])).toBe(false);
    db.exec("DROP TRIGGER deny_settle");
    await f.ledger.settle(await f.worker.scope(context), entries[0].requestId, "submitted");
    expect((await f.ledger.get(invocation, { threadId: context.threadId, requestId: entries[0].requestId })).state).toBe("submitted");
  } finally { await f.harness.dispose(); }
});

test("closed ledger DTO, bounded list, cancellation and strict arguments", async () => {
  const f = await fixture();
  try {
    const scope = await f.worker.scope(context), invocation = await f.invocation();
    f.state.revision = "foreign-revision";
    await f.ledger.reserve(await f.worker.scope(context), { requestId: "foreign-request", operation: "verify",
      secret: { id: "secret-a", name: "DATABASE" }, state: "submitting" });
    f.state.revision = "revision-a";
    await denied(f.ledger.get(invocation, { threadId: context.threadId, requestId: "foreign-request" }));
    for (const form of f.c.forms) {
      const entry = { requestId: `request-${f.state.writes.length - 1}`, operation: "delivery", state: "submitting",
        secret: { id: "secret-a", name: "DATABASE", value: form, fingerprint: form, length: 42 },
        target: { kind: "env-file", path: "/work/config", credential: form }, value: form };
      await f.ledger.reserve(scope, entry as LedgerEntry);
    }
    const result = await f.ledger.list(invocation, { threadId: context.threadId });
    expect(result.items.length).toBe(6);
    expect(f.c.detects([result, f.state.writes])).toBe(false);
    expect(JSON.stringify(f.state.writes)).not.toMatch(/value|credential|fingerprint|length/);
    await denied(f.ledger.list(invocation, { threadId: context.threadId, admin: true } as never));
    for (let i = 6; i < 100; i++) await f.ledger.reserve(scope, { ...result.items[0], requestId: `request-${i}` });
    expect((await f.ledger.list(invocation, { threadId: context.threadId })).items.length).toBe(100);
    await f.ledger.reserve(scope, { ...result.items[0], requestId: "request-100" });
    await denied(f.ledger.list(invocation, { threadId: context.threadId }));
    const controller = new AbortController(); controller.abort();
    await denied(f.ledger.reserve(scope, { ...result.items[0], requestId: "cancelled" }, controller.signal));
    expect(f.state.writes.length).toBe(102);
    await denied(f.ledger.get(invocation, { threadId: context.threadId, requestId: "request-0" }, controller.signal));
    await denied(f.worker.list({}, { ...context, signal: controller.signal }));
    await denied(f.worker.request(input, { ...context, signal: controller.signal }));
    expect(f.state.calls.some(call => call.op === "request")).toBe(false);
    const during = new AbortController(); f.state.effects.resolve = () => during.abort();
    await denied(f.worker.request(input, { ...context, signal: during.signal }));
    expect(f.state.calls.some(call => call.op === "request")).toBe(false);
  } finally { await f.harness.dispose(); }
});

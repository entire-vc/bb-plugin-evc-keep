import { fixture } from "../../mapping/test/fixture";
import { snapshot, type ThreadReadAuthority } from "../../mapping/contracts";
import { ThreadWorker, type ThreadDeliveryLedger } from "../worker";

export async function actionFixture() {
  const f = fixture(), opened: unknown[] = [], calls: string[] = [];
  await f.worker.write(f.invocation, { threadId: "thread-a", runnerId: "runner-a" });
  const state = { form: f.c.forms[0], requestId: "request-a", operation: "delivery" as "delivery" | "verify",
    responseId: "request-a", url: "https://keep.invalid/console/approvals/approval-a", status: "requested" };
  let afterGet: (() => void) | undefined, afterPoll: (() => void) | undefined, beforeOpen: (() => void) | undefined;
  // mock: external future host issuer and delivery-owner ports, not runtime evidence.
  const authority: ThreadReadAuthority = { async withRead(handle, threadId, read) {
    if (handle !== f.invocation || threadId !== "thread-a") throw Error("forbidden");
    const c = await snapshot(f.connection), m = await f.worker.resolve({ threadId });
    return read({ orgId: c.orgId, connectionId: c.connectionId, revision: c.revision, ...m });
  } };
  const ledger: ThreadDeliveryLedger = {
    async list() { return { items: [] }; },
    async get(_, { requestId }) {
      calls.push("get"); if (requestId !== "request-a") throw Error("not_found");
      afterGet?.();
      return { requestId: state.requestId, operation: state.operation, state: "submitted",
        secret: { id: "secret-a", name: "Database", class: "prod", value: state.form },
        ...(state.operation === "delivery" ? { target: { kind: "env-file", path: "/app/runtime.env", value: state.form } } : {}), value: state.form };
    },
  };
  const wire = () => ({ request_id: state.responseId, ok: true, value: state.form, url: state.form,
    approval: { id: "approval-a", status: state.status, url: state.form }, fingerprint: state.form });
  const delivery = {
    async poll() { calls.push("poll"); afterPoll?.(); return wire(); },
    async openApproval(_: unknown, __: unknown, openExternal: (url: string) => Promise<void>) {
      calls.push("approval"); beforeOpen?.(); await openExternal(state.url); return wire();
    },
  };
  const browser = { async open(input: { url: string; target: "external" }) { opened.push(input); } };
  const ports = { connection: f.connection, runners: f.worker, ledger, authority, delivery, browser };
  return { ...f, scopeState: f.state, state, ports, calls, opened, thread: new ThreadWorker(ports),
    onGet: (callback: () => void) => { afterGet = callback; },
    onPoll: (callback: () => void) => { afterPoll = callback; },
    onOpen: (callback: () => void) => { beforeOpen = callback; } };
}

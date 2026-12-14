import { controls } from "../mapping/red.mjs";
const worker = "src/modules/thread/worker.ts";
const actions = "src/modules/thread/actions.ts";
const context = "src/modules/thread/context.ts";
const panel = "src/modules/thread/context-ui.tsx";
const server = "src/modules/thread/server.ts";
const actionScope = "        sameScope({ orgId: current.orgId, connectionId: current.connectionId, revision: current.revision,\n          threadId, hostId: machine.hostId, runnerId: machine.runnerId }, scope);";
controls(["src/modules/thread/test"], [
  ["read-authority-full-noop-delete-dependent-handle", worker, s => s.replace("{ authority, ledger, runners, connection }", "{ ledger, runners, connection }")
    .replace("!authority || ", "")
    .replace("return await authority.withRead(invocation, threadId, async scope => {", "return await (async () => { const c = await snapshot(connection, signal); const m = await runners.resolve({threadId, signal}); const scope = {orgId: c.orgId, connectionId: c.connectionId, revision: c.revision, ...m};")
    .replace("      });\n    } catch", "      })();\n    } catch")],
  ...["orgId: current.orgId, ", "connectionId: current.connectionId, ", "revision: current.revision,", "threadId, ", "hostId: machine.hostId, ", "runnerId: machine.runnerId"].map((field, index) =>
    [`authorized-scope-${index}-full-noop`, worker, s => s.replace("sameScope({ orgId: current.orgId, connectionId: current.connectionId, revision: current.revision,\n          threadId, hostId: machine.hostId, runnerId: machine.runnerId }, scope)", "sameScope({ orgId: current.orgId, connectionId: current.connectionId, revision: current.revision,\n          threadId, hostId: machine.hostId, runnerId: machine.runnerId }, scope)".replace(field, ""))]),
  ["approval-origin-full-noop-delete-dependent-variables", worker, s => s.replace(/  try \{[\s\S]*?\n}\n/, "  return raw;\n}\n")],
  ["ledger-schema-passthrough", "src/modules/thread/schemas.ts", s => s.replaceAll("z.object(", "z.looseObject(")],
  ["fresh-thread-context-full-noop", worker, s => s.replace("        sameScope(machine, await runners.resolve({ threadId, signal }));", "")],
  ["abort-full-noop", worker, s => s.replace("        signal?.throwIfAborted();", "")],
  ...["mappingWrite", "threadLedgerList", "threadLedgerGet"].map(method =>
    [`${method}-denial-full-noop`, server, s => s.replace("  services.thread = new ThreadWorker",
      `  adapter.rpc("${method}", z.object({}), z.object({}), async () => ({}));\n  services.thread = new ThreadWorker`)
      .replace('import type { ModuleSetup }', 'import { z } from "zod";\nimport type { ModuleSetup }')]),
  ["thread-context-input-passthrough", context, s => s.replace(".strict()", ".passthrough()")],
  ["console-origin-full-noop-delete-configured-origin", context, s => s.replace(", configuredOrigin?: string", "")
    .replace(/  const origin = checkedOrigin[\s\S]+?throw new Error\("configuration"\);/, "  const origin = context.origin;")],
  ["console-opens-in-panel", panel, s => s.replaceAll('target="_blank"', 'target="_self"')],
  ["console-stale-load-full-noop", panel, s => s.replaceAll("if (!controller.signal.aborted) ", "")],
  ["console-wrong-thread-full-noop", panel, s => s.replace(/      if \(current.threadId !== threadId\)[^\n]+\n/, "")
    .replace("context.threadId !== threadId || ", "")],
  ["approval-opens-in-panel", "src/modules/thread/ui.tsx", s => s.replace('target: "external" }, signal)', 'target: "panel" }, signal)')],
  ["ui-admin-full-noop-delete-dependent-variable", "src/modules/mapping/ui.tsx", s => s.replace("  const allowed = machine.canWrite;", "").replaceAll("allowed", "true")],
  ["ui-inventory-revocation-full-noop", "src/modules/mapping/ui.tsx", s => s.replace('.filter(item => item.status !== "revoked")', "")],
  ["ui-mapping-schema-passthrough", "src/modules/mapping/schemas.ts", s => s.replaceAll("z.object(", "z.looseObject(")],
  ["ui-mapping-context-full-noop", "src/modules/thread/ui.tsx", s => s.replace("        if (mapping.threadId !== threadId) throw new Error();", "")],
  ...["result.threadId !== threadId", "result.hostId !== mapping.hostId", "result.runnerId !== mapping.runnerId"].map((guard, index) =>
    [`ui-ledger-context-${index}-full-noop`, "src/modules/thread/ui.tsx", s => s.replace(guard, "false")]),
  ...["result.request_id !== entry.requestId", "result.host !== hostId"].map((guard, index) =>
    [`ui-request-context-${index}-full-noop`, "src/modules/thread/ui.tsx", s => s.replace(guard, "false")]),
  ["ui-load-abort-full-noop", "src/modules/thread/ui.tsx", s => s.replace("        if (controller.signal.aborted) return;", "")
    .replaceAll("if (!controller.signal.aborted)", "").replace("    return () => controller.abort();", "")],
  ["action-authority-full-noop-delete-dependent-scope", actions, s => s.replace("ledger, authority, delivery", "ledger, delivery")
    .replace("!authority || ", "").replace("return await authority.withRead(invocation, threadId, async scope => {", "return await (async () => {")
    .replace(actionScope, "").replace("          await authority.withRead(invocation, threadId, async latest => { sameScope(scope, latest); });", "")
    .replace("      });\n    } catch", "      })();\n    } catch")],
  ...["orgId: current.orgId, ", "connectionId: current.connectionId, ", "revision: current.revision,", "threadId, ", "hostId: machine.hostId, ", "runnerId: machine.runnerId"].map((field, index) =>
    [`action-scope-${index}-full-noop`, actions, s => s.replace(actionScope, actionScope.replace(field, ""))]),
  ["action-input-schema-passthrough", actions, s => s.replace("}).strict();", "}).passthrough();")],
  ["action-panel-target-allowed", actions, s => s.replace('target: z.literal("external")', "target: z.string()")],
  ["action-ledger-request-bind-full-noop", actions, s => s.replace("        if (row.requestId !== requestId) throw new Error();", "")],
  ["action-response-request-bind-full-noop", actions, s => s.replace("          if (result.request_id !== requestId) throw new Error();", "")],
  ["action-read-permission-refresh-full-noop", actions, s => s.replace("          await authority.withRead(invocation, threadId, async latest => { sameScope(scope, latest); });", "")],
  ["action-resolver-refresh-full-noop", actions, s => s.replace("          sameScope(machine, await runners.resolve({ threadId, signal }));", "")],
  ["action-connection-refresh-full-noop", actions, s => s.replace("          await unchanged(connection, current, signal);", "")],
  ["action-final-abort-full-noop", actions, s => s.replace("          signal?.throwIfAborted();", "")],
  ["action-delivery-kind-full-noop", actions, s => s.replace('        if (row.operation !== "delivery") throw new Error();', "")],
  ["action-native-opens-in-panel", actions, s => s.replace('await browser!.open({ url: checked, target: "external" }', 'await browser!.open({ url: checked, target: "panel" }')],
  ["action-closed-response-full-noop", actions, s => s.replace("project(operation, await delivery.poll(args, ctx))", "await delivery.poll(args, ctx)")
    .replace("return project(requestCard, { ...result, secret: row.secret, host: machine.hostId, target: row.target });", "return { ...result, secret: row.secret, host: machine.hostId, target: row.target };")],
]);

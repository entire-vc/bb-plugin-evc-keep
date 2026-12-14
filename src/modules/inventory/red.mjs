import { readFileSync, writeFileSync, mkdtempSync, cpSync, symlinkSync, rmSync } from "node:fs";
import { resolve } from "node:path";
import { runVitest, isGreen, isAssertionRed } from "../../../scripts/mutation-report.mjs";
const root = mkdtempSync(resolve(".verify-inventory-"));
try {
  for (const file of ["src", "test", "package.json", "tsconfig.json", "vitest.config.ts"]) cpSync(file, `${root}/${file}`, { recursive: true });
  symlinkSync(resolve("node_modules"), `${root}/node_modules`);
  const run = () => runVitest(root, ["src/modules/inventory/test"]);
  if (!isGreen(run())) throw new Error("inventory positive control is not GREEN");
  const replaceFunction = (name, body) => source => {
    const start = source.indexOf(`export function ${name}(`), end = source.indexOf("\n}", start);
    if (start < 0 || end < 0) throw new Error("function mutation anchor missing");
    return source.slice(0, start) + `export function ${name}(...args: any[]): any { ${body}\n}` + source.slice(end + 2);
  };
  const model = "src/modules/inventory/model.ts", ui = "src/modules/inventory/ui.tsx", server = "src/modules/inventory/server.ts";
  const guards = [
    ["passthrough", model, s => s.replaceAll("z.object(", "z.looseObject("), "leak"],
    ["projection-full-noop-delete-schema-use", model, s => s.replace("project(inventorySchema, input)", "input as Inventory"), "leak"],
    ["safe-projection-full-noop-delete-data-origin", model, replaceFunction("safeInventory", "return args[0];"), "leak"],
    ["expiry-full-noop-delete-deadline", model, replaceFunction("expiry", 'return "current";'), "model"],
    ["badge-full-noop-delete-count-input", model, replaceFunction("badge", "return 0;"), "model"],
    ["origin-full-noop-delete-url", model, replaceFunction("consoleOrigin", "return args[0];"), "model"],
    ["approval-full-noop-delete-url", model, replaceFunction("approvalUrl", "return args[0];"), "model"],
    ["external-target-full-noop", ui, s => s.replace('target="_blank" rel="noopener noreferrer"', ""), "ui"],
    ["settings-catalog-refetch", ui, s => s.replace("await query.refreshSettings();", "await query.refetch();"), "ui"],
    ["view-settings-input-full-noop", model, s => s.replace("inventoryViewSettings: { input: z.object({}).strict()",
      "inventoryViewSettings: { input: z.looseObject({})"), "server"],
    ["sidebar-target-full-noop-delete-value", ui, s => s.replace(/validate: \(value: unknown\): value is \{ secretId: string \} =>[\s\S]*?value.secretId.length > 0/, "validate: (_: unknown): _ is { secretId: string } => true"), "ui"],
    ["cli-error-full-noop", server, s => s.replace('catch { return { exitCode: 1, stderr: "request_failed" }; }', 'catch (error) { return { exitCode: 1, stderr: String(error) }; }'), "server"],
    ["disconnected-rpc-full-noop", server, s => s.replace(/    try \{ return await reader\.read\(signal\); \}[\s\S]*?\n    \}/,
      "    return reader.read(signal);"), "server"],
    ["request-capability-full-noop", server, s => s.replace('if (requests && !data.requestsAvailable) return { exitCode: 1, stderr: "requests_unavailable" };', ""), "server"],
  ];
  for (const [name, path, mutate, suite] of guards) {
    const target = `${root}/${path}`, before = readFileSync(target, "utf8"), after = mutate(before);
    if (before === after) throw new Error(`${name}: mutation anchor missing`);
    writeFileSync(target, after);
    const result = run(), extension = suite === "ui" ? "tsx" : "ts";
    if (!isAssertionRed(result, `src/modules/inventory/test/${suite}.test.${extension}`))
      throw new Error(`${name}: no assertion RED (exit=${result.status})`);
    console.log(`PASS ${name}: ${suite} assertion RED, exit=1`);
    writeFileSync(target, before);
  }
  if (!isGreen(run())) throw new Error("restored inventory baseline failed");
  console.log("PASS inventory baseline GREEN; 0 skipped; mutant input/output suppressed");
} finally { rmSync(root, { recursive: true, force: true }); }

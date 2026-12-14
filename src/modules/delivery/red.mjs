import { cpSync, mkdtempSync, readFileSync, writeFileSync, symlinkSync, rmSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";

// Mutation output stays in memory; report only guard name and boolean verdict.
const root = mkdtempSync(resolve(".verify-mutant-delivery-"));
try {
  for (const file of ["src", "test", "package.json", "tsconfig.json", "vitest.config.ts"]) cpSync(file, `${root}/${file}`, { recursive: true });
  symlinkSync(resolve("node_modules"), `${root}/node_modules`);
  const run = () => {
    const result = spawnSync(process.execPath, [resolve("node_modules/vitest/vitest.mjs"), "run", "--reporter=json",
      "src/modules/delivery/test", "src/modules/tools/test"], { cwd: root, encoding: "utf8", timeout: 30_000 });
    try { return { status: result.status, report: JSON.parse(result.stdout) }; }
    catch { throw new Error("Vitest JSON report unavailable; output suppressed"); }
  };
  const testCount = 27;
  const complete = report => report.numTotalTests === testCount && report.numPendingTests === 0 && report.numTodoTests === 0
    && report.testResults.length === 7 && report.testResults.every(file => !file.message && file.assertionResults.length > 0);
  const green = () => {
    const result = run();
    if (result.status !== 0 || !result.report.success || result.report.numPassedTests !== testCount || !complete(result.report))
      throw new Error("baseline not GREEN with 0 SKIP");
  };
  green();
  const mutants = [
    ["sanitizer-full-noop-delete-result", "src/client/projection.ts", source =>
      source.slice(0, source.indexOf("  const result = schema.safeParse(input);")) + "  return input as T;\n}\n"],
    ["nested-value-fingerprint-length-passthrough", "src/modules/delivery/schemas.ts", source => source.replaceAll("z.object(", "z.looseObject(")],
    ["runner-thread-request-callback-injection", "src/modules/delivery/schemas.ts", source => source.replaceAll(".strict()", ".passthrough()")],
    ["missing-schema-bypass", "src/client/projection.ts", source => source.replace("  const result = schema.safeParse(input);", "  if (!schema) return input as T;\n  const result = schema.safeParse(input);")],
    ["authorization-full-noop-delete-authorized", "src/modules/delivery/ledger.ts", source => source.replace(
      /    const authorized = [\s\S]*?    if \(!authorized\) throw new KeepError\("request_failed"\);/,
      "    // authorization removed, including dependent local variable")],
    ["host-read-authority-full-noop-delete-authority-and-grant", "src/modules/delivery/ledger.ts", source => source.replace(
      /    const authority = this.options.authority\(\);[\s\S]*?\n  }\n  list\(/,
      '    return run(project(s.scope, await this.options.current(threadId, signal)));\n  }\n  list('),
      "thread ledger honors authority role changes and revocation"],
    ["ledger-revalidation-full-noop", "src/modules/delivery/ledger.ts", source => source.replace(
      '      this.authorize(current, await this.options.current(threadId, signal));', "      // post-read scope validation removed")],
    ["reservation-full-noop-delete-owner-value-db", "src/modules/delivery/ledger.ts", source => source.replace(
      /      const owner = project\(s.scope, scope\), value = project\(s.reserveEntry, entry\);[\s\S]*?JSON.stringify\(value\)\)\)\(\);/,
      "      // reservation removed, including dependent local variables")],
    ["list-bound-full-noop", "src/modules/delivery/ledger.ts", source => source.replace(
      '        if (rows.length > 100) throw new KeepError("request_failed");', "        // list bound removed")],
    ["list-scope-filter-full-noop-delete-binding", "src/modules/delivery/ledger.ts", source => source
      .replace("WHERE scope=? ORDER BY", "ORDER BY").replace(".all(JSON.stringify(scope))", ".all()")],
    ["immutable-reservation-full-noop", "src/modules/delivery/ledger.ts", source => source.replace(
      "INSERT INTO keep_delivery_ledger", "INSERT OR REPLACE INTO keep_delivery_ledger")],
    ["ledger-cancellation-full-noop", "src/modules/delivery/ledger.ts", source => source.replaceAll('signal?.throwIfAborted();', "")],
    ["worker-cancellation-full-noop", "src/modules/delivery/worker.ts", source => source.replaceAll('ctx.signal?.throwIfAborted();', "")],
    ["ledger-error-sanitizer-full-noop", "src/modules/delivery/ledger.ts", source => source.replace(
      'catch { throw new KeepError("request_failed"); }', 'catch (error) { throw error; }')],
    ["mapped-thread-binding-full-noop", "src/modules/delivery/worker.ts", source => source.replace(
      '    if (mapped.threadId !== threadId) throw new KeepError("configuration");', "    // mapped thread binding removed")],
    ["fresh-context-full-noop-delete-current-and-same", "src/modules/delivery/worker.ts", source => source.replace(
      /    const current = await this.context\(ctx\);[\s\S]*?    return current;/, "    return before;")],
    ["ownership-full-noop-delete-provider-result", "src/modules/delivery/worker.ts", source => source.replace(
      /    const ownership = project\(s.identity,[\s\S]*?signal\)\);/, "    const ownership = { uid: 0, gid: 0 };")],
    ["selector-full-noop-delete-provider-and-selected", "src/modules/delivery/worker.ts", source => source.replace(
      /    const selected = project\(s.field,[\s\S]*?signal\)\);/, '    const selected = { field: "CONFIG_TOKEN" };')],
    ["delivery-policy-refresh-full-noop", "src/modules/delivery/worker.ts", source => source.replace(
      /    const currentTarget = await this.target\(destination, ctx.signal\);[\s\S]*?throw new KeepError\("configuration"\);/, "")],
    ["policy-directory-trust-full-noop", "src/modules/delivery/policy.ts", source => source.replace(
      /    const directory = await lstat\(dirname\(path\)\);[\s\S]*?throw unavailable\(\);/, "")],
    ["policy-file-trust-full-noop", "src/modules/delivery/policy.ts", source => source.replace(
      /      const info = await file.stat\(\);[\s\S]*?throw unavailable\(\);/, "")],
    ["policy-nofollow-full-noop", "src/modules/delivery/policy.ts", source => source.replace(" | constants.O_NOFOLLOW", "")],
    ["policy-size-full-noop", "src/modules/delivery/policy.ts", source => source.replace(
      "      if (length > maximumBytes) throw unavailable();", "")],
    ["policy-schema-full-noop", "src/modules/delivery/policy.ts", source => source.replace(
      'project(policy, JSON.parse(content.toString("utf8", 0, length)))',
      'JSON.parse(content.toString("utf8", 0, length))')],
    ["policy-unique-full-noop", "src/modules/delivery/policy.ts", source => source.replace(
      "  if (matches.length !== 1) throw unavailable();", "")],
    ["policy-owner-binding-full-noop", "src/modules/delivery/policy.ts", source => source.replace(
      "ownership.filter(row => sameRunner(row, input))", "ownership")],
    ["policy-destination-binding-full-noop", "src/modules/delivery/policy.ts", source => source.replace(
      /destinations.filter\(row => sameRunner\(row, input\) &&[\s\S]*?row.path === input.path\)/,
      "destinations.filter(row => row.kind === input.kind)")],
    ["policy-check-validation-full-noop", "src/modules/delivery/cli.ts", source => source.replace(
      '      await validateDeliveryPolicy(ctx.signal);', "")],
    ["policy-check-duplicate-target-weakened", "src/modules/delivery/policy.ts", source => source.replace(
      " || targets.has(key)", "")],
    ["policy-denial-ledger-full-noop", "src/modules/delivery/worker.ts", source => source.replace(
      '        await this.options.ledger.settle(c, requestId, "failed", ctx.signal);', "")],
    ["response-id-binding-full-noop-delete-output", "src/modules/delivery/worker.ts", source => source.replace(
      /    const output = project\(schema, raw\);[\s\S]*?    return output;/, "    return project(schema, raw);")],
    ["origin-full-noop-delete-base-and-url", "src/modules/delivery/approval.ts", source => source.slice(0, source.indexOf("  try {")) +
      "  return candidate;\n}\n"],
    ["worker-error-sanitizer-full-noop", "src/modules/delivery/worker.ts", source => source.replace(
      /catch \(error\) \{\n      if \(delivery[\s\S]*?      throw new KeepError\("request_failed"\);/, 'catch (error) { throw error;')],
    ["callback-approve-registration", "src/modules/tools/server.ts", source => source.replace('  return { id: "tools" };',
      '  host.agents.registerTool({ name: "keep_approve", description: "approve", parameters: s.statusInput, execute: async () => "approved" });\n  return { id: "tools" };')],
    ["tool-error-sanitizer-full-noop", "src/modules/tools/server.ts", source => source.replace(
      /catch \(error\) \{\n        return \{ isError:[\s\S]*?\n      \}/, 'catch (error) { return String(error); }')],
  ];
  for (const [name, path, mutate, requiredAssertion] of mutants) {
    const target = `${root}/${path}`, before = readFileSync(target, "utf8"), after = mutate(before);
    if (before === after) throw new Error(`${name}: mutation anchor missing`);
    writeFileSync(target, after);
    const result = run();
    if (result.status !== 1 || result.report.success || !complete(result.report) || !result.report.testResults.some(file =>
      file.status === "failed" && file.assertionResults.some(test => test.status === "failed" &&
        (!requiredAssertion || test.title === requiredAssertion) &&
        test.failureMessages.some(message => message.includes("AssertionError")))))
      throw new Error(`${name}: no assertion RED`);
    console.log(`PASS ${name}: assertion RED, exit=1`);
    writeFileSync(target, before);
  }
  green();
  console.log(`PASS restored baseline GREEN; ${testCount} tests, 0 SKIP; raw mutation output suppressed`);
} finally { rmSync(root, { recursive: true, force: true }); }

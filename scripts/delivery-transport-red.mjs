import { readFileSync, writeFileSync, mkdtempSync, cpSync, symlinkSync, rmSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";

const suites = ["test/delivery-transport.test.ts", "test/delivery-transport-leak.test.ts"];
const root = mkdtempSync(resolve(".verify-mutant-transport-"));
const mutations = [
  ["schema-full-noop-delete-result", "src/client/projection.ts", source => source.replace(
    /  const result = schema.safeParse\(input\);[\s\S]*?  return result.data;/, "  return input as T;")],
  ["input-schema-full-noop", "src/client/delivery.ts", source => source.replace(
    "const input = project(s.deliveryInput, body);", "const input = body as z.infer<typeof s.deliveryInput>;")],
  ["file-target-accepts-extra-field", "src/client/delivery-schemas.ts", source => source.replace(
    'z.strictObject({ ...targetShape, kind: z.literal("file") })',
    'z.looseObject({ ...targetShape, kind: z.literal("file") })')],
  ["yaml-selector-full-noop", "src/client/delivery-schemas.ts", source => source.replace(
    /export const yamlField = [\s\S]*?\n\);/, "export const yamlField = z.string();")],
  ["policy-denial-header-weakened", "src/client/delivery.ts", source => source.replace(
    / &&\n          response.headers.get\("Keep-Deploy-Readiness"\) === "policy_denied"/, "")],
  ["verify-input-schema-full-noop", "src/client/delivery.ts", source => source.replace(
    "const input = project(s.verifyInput, body);", "const input = body as { request_id: string };")],
  ["origin-full-noop-delete-url", "src/client/delivery.ts", source => source.replace(
    /      const url = new URL\(options.baseUrl\);[\s\S]*?throw new Error\(\);/, "")],
  ["organization-full-noop", "src/client/delivery.ts", source => source.replace(
    '    if (org !== this.#binding.orgId) throw new KeepError("configuration");', "")],
  ["credential-full-noop", "src/client/delivery.ts", source => source.replace(
    /      if \(!credential[^\n]+throw new Error\(\);/, "")],
  ["redirect-full-noop", "src/client/delivery.ts", source => source.replace('redirect: "error"', 'redirect: "follow"')],
  ["response-origin-full-noop", "src/client/delivery.ts", source => source.replace(
    /^      if \(response.redirected.*$/m, "")],
  ["request-binding-full-noop", "src/client/delivery.ts", source => source.replace(
    '    if (value.request_id !== requestId) throw new KeepError("request_failed");', "")],
  ["approval-origin-full-noop-delete-url", "src/client/delivery.ts", source => source.replace(
    /    if \(value.approval\) \{[\s\S]*?\n    \}/, "")],
  ["snapshot-freshness-full-noop-delete-current", "src/delivery-connection.ts", source => source.replace(
    /      const current = await read\(signal\);[\s\S]*?throw new KeepError\("configuration"\);/, "")],
  ["transport-freshness-full-noop", "src/client/delivery.ts", source => source.replaceAll(
    "      await this.#binding.assertCurrent(signal);", "")],
  ["transport-error-sanitizer-full-noop", "src/client/delivery.ts", source => source.replace(
    'catch { throw new KeepError(policyDenied ? "delivery_policy_denied" : "request_failed"); }',
    "catch (error) { throw error; }")],
  ["snapshot-error-sanitizer-full-noop", "src/delivery-connection.ts", source => source.replace(
    'catch { throw new KeepError("configuration"); }', "catch (error) { throw error; }")],
  ["snapshot-abort-full-noop", "src/delivery-connection.ts", source => source.replaceAll(
    "      signal?.throwIfAborted();", "")],
];
try {
  for (const path of ["src", "test", "package.json", "tsconfig.json"]) cpSync(path, `${root}/${path}`, { recursive: true });
  symlinkSync(resolve("node_modules"), `${root}/node_modules`);
  writeFileSync(`${root}/vitest.config.ts`, `import { defineConfig } from 'vitest/config'; export default defineConfig({test:{include:${JSON.stringify(suites)}}});\n`);
  const run = () => {
    const result = spawnSync(process.execPath, [resolve("node_modules/vitest/vitest.mjs"), "run", "--reporter=json"],
      { cwd: root, encoding: "utf8", timeout: 60_000 });
    try { return { status: result.status, report: JSON.parse(result.stdout) }; }
    catch { throw new Error("Transport JSON report unavailable; output suppressed"); }
  };
  const complete = report => report.numTotalTests === 18 && report.numPendingTests === 0 && report.numTodoTests === 0 &&
    report.testResults.length === suites.length && report.testResults.every(file => !file.message &&
      suites.some(suite => file.name === resolve(root, suite)) && file.assertionResults.length > 0);
  const green = result => result.status === 0 && result.report.success && result.report.numPassedTests === 18 && complete(result.report);
  const red = result => result.status === 1 && !result.report.success && complete(result.report) &&
    result.report.testResults.some(file => file.assertionResults.some(test => test.status === "failed" &&
      test.failureMessages.some(message => message.includes("AssertionError"))));
  if (!green(run())) throw new Error("Transport baseline is not GREEN; output suppressed");
  for (const [name, path, mutate] of mutations) {
    const target = `${root}/${path}`, original = readFileSync(target, "utf8"), changed = mutate(original);
    if (changed === original) throw new Error(`${name}: mutation anchor missing`);
    writeFileSync(target, changed);
    if (!red(run())) throw new Error(`${name}: no complete assertion RED; output suppressed`);
    console.log(`PASS ${name}: assertion RED, exit=1, 0 SKIP`);
    writeFileSync(target, original);
  }
  if (!green(run())) throw new Error("Restored transport baseline is not GREEN");
  console.log("PASS restored transport: 18 tests, 2 exact suites, 0 SKIP; raw reports suppressed");
} finally { rmSync(root, { recursive: true, force: true }); }

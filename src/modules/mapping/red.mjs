import { cpSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

export function controls(suites, mutations) {
  const root = mkdtempSync(resolve(".verify-mutant-mapping-"));
  try {
    for (const file of ["src", "test", "package.json", "tsconfig.json", "vitest.config.ts"])
      cpSync(file, `${root}/${file}`, { recursive: true });
    symlinkSync(resolve("node_modules"), `${root}/node_modules`);
    const run = () => {
      const result = spawnSync(process.execPath,
        [resolve("node_modules/vitest/vitest.mjs"), "run", "--reporter=json", ...suites],
        { cwd: root, encoding: "utf8", timeout: 30_000 });
      try { return { status: result.status, report: JSON.parse(result.stdout) }; }
      catch { throw new Error("Structured test report unavailable; output suppressed"); }
    };
    const complete = report => report.numTotalTests > 0 && report.numPendingTests === 0 && report.numTodoTests === 0
      && report.testResults.every(file => !file.message && file.assertionResults.length > 0);
    const baseline = run();
    const green = result => result.status === 0 && result.report.success && complete(result.report)
      && result.report.numTotalTests === baseline.report.numTotalTests;
    if (!green(baseline)) throw new Error("Positive control is not GREEN");
    for (const [name, path, mutate] of mutations) {
      const file = `${root}/${path}`, original = readFileSync(file, "utf8"), mutated = mutate(original);
      if (original === mutated) throw new Error(`${name}: missing mutation anchor`);
      writeFileSync(file, mutated);
      const result = run();
      const assertionRed = result.status === 1 && !result.report.success && complete(result.report)
        && result.report.numTotalTests === baseline.report.numTotalTests
        && result.report.testResults.some(file => file.assertionResults.some(test => test.status === "failed"
          && test.failureMessages.some(message => message.includes("AssertionError"))));
      if (!assertionRed) {
        console.log(JSON.stringify({ status: result.status, total: result.report.numTotalTests,
          pending: result.report.numPendingTests, todo: result.report.numTodoTests,
          files: result.report.testResults.map(file => ({ assertions: file.assertionResults.length,
            message: !!file.message, failed: file.assertionResults.filter(test => test.status === "failed").length,
            assertionError: file.assertionResults.some(test => test.failureMessages.some(message => message.includes("AssertionError"))) })) }));
        throw new Error(`${name}: expected behavioural assertion RED; output suppressed`);
      }
      console.log(`PASS ${name}: assertion RED, exit=1`);
      writeFileSync(file, original);
    }
    if (!green(run())) throw new Error("Restored positive control is not GREEN");
    console.log(`PASS restored GREEN: ${baseline.report.numTotalTests} tests; 0 skipped; mutant output suppressed`);
  } finally { rmSync(root, { recursive: true, force: true }); }
}

const worker = "src/modules/mapping/worker.ts";
const http = "src/client/http.ts";
export const mappingSuites = ["src/modules/mapping/test", "test/host-mapping-leak.test.ts"];
export const mappingMutations = [
  ["metadata-scope-full-noop-delete-binding", http, s => s.replace(
    /    const binding = this.options.metadataScope;\n    if \(binding\?\.orgId !== orgId[^\n]+\n/, "")],
  ...["org_id !== orgId", "connection_id !== connectionId", "revision !== revision", "host_id !== hostId"].map(field =>
    [field.split(" ")[0] + "-response-binding-full-noop", http, s => s.replace("row." + field, "false")]),
  ["keep-mapping-schema-passthrough", http, s => s.replace(
    "confirmed_at: z.iso.datetime({ offset: true }),\n});", "confirmed_at: z.iso.datetime({ offset: true }),\n}).passthrough();")],
  ["thread-sdk-id-full-noop", worker, s => s.replace(/    if \(selected.id !== selectedId\)[^\n]+\n/, "")],
  ["environment-sdk-id-full-noop", worker, s => s.replace(/    if \(current.id !== selected.environmentId\)[^\n]+\n/, "")],
  ["fresh-machine-full-noop", worker, s => s.replace("    sameScope(machine, await resolveMachine(host, threadId, signal));", "")],
  ["fresh-connection-full-noop", worker, s => s.replace("    await unchanged(connection, current, signal);", "")],
  ["aborted-mapping-full-noop", worker, s => s.replace("    signal?.throwIfAborted();", "")],
  ["mapping-local-override-reintroduced", worker, s => s.replace(
    "return { ...machine, runnerId: mapping.runner_id };",
    'const local = host.storage.database().prepare("SELECT runner_id FROM keep_scoped_mapping WHERE host_id = ?").get(machine.hostId); \n    return { ...machine, runnerId: local?.runner_id ?? mapping.runner_id };')],
  ["fresh-runner-full-noop-delete-dependent-fetch", worker, s => s.replace(/      if \(secrets\) \{\n[\s\S]+?\n      \}\n/, "")],
  ["metadata-runner-filter-full-noop-delete-dependent-variable", worker, s => s.replace(", runnerId: string, signal?", ", signal?")
    .replace("machineSecrets(current, mapping.runner_id, signal)", "machineSecrets(current, signal)")
    .replace("carrier.runner_id !== runnerId || ", "")],
  ["metadata-secret-filter-full-noop", worker, s => s.replace(" || carrier.secret_id !== secret.id", "")],
  ["unmapped-catalog-read", worker, s => s.replace("if (includeSecrets && mapping)", "if (includeSecrets)")
    .replace("machineSecrets(current, mapping.runner_id, signal)", 'machineSecrets(current, mapping?.runner_id ?? "", signal)')
    .replace("if (secrets)", "if (secrets && mapping)")],
];
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) controls(mappingSuites, mappingMutations);

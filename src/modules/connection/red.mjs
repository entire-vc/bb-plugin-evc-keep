import { readFileSync, writeFileSync, mkdtempSync, cpSync, symlinkSync, rmSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";

// Each mutant removes the whole guard. Compile/import failures are not RED proof.
// Captured output stays private, including when a deliberately leaky mutant runs.
const root = mkdtempSync(resolve(".verify-mutant-connection-"));
const replace = (source, before, after) => {
  if (!source.includes(before)) throw new Error("mutation anchor missing");
  return source.replace(before, after);
};
const between = (source, start, end, replacement) => {
  const a = source.indexOf(start), b = source.indexOf(end, a + start.length);
  if (a < 0 || b < 0) throw new Error("mutation boundary missing");
  return source.slice(0, a) + replacement + source.slice(b);
};
const mutants = [
  ["status-projection-noop", "contracts.ts", s => replace(s,
    "project(connectionStatus, input)", "input as ConnectionStatus")],
  ["origin-full-noop", "contracts.ts", s => between(s, "export function checkedOrigin", "export function checkedBrowserUri",
    "export function checkedOrigin(value: string): string { return value; }\n")],
  ["browser-origin-full-noop", "contracts.ts", s => between(s, "export function checkedBrowserUri", "export const safeStatus",
    "export function checkedBrowserUri(value: string, origin: string, userCode?: string): string { return value; }\n")],
  ["token-type-full-noop", "worker-contract.ts", s => replace(s, "z.string().regex(/^keep_a_[a-z2-7]{52}$/)", "z.string()")],
  ["profile-full-noop", "worker-contract.ts", s => replace(s, 'profile: z.literal("bb-plugin")', "profile: z.string()")],
  ["expiry-full-noop", "engine.ts", s => between(s, "        if (Date.parse(response.expires_at)", "        this.#pending = undefined;", "")],
  ["private-device-code-noop", "engine.ts", s => s.replaceAll("#pending", "pending")],
  ["network-template-full-noop", "engine.ts", s => replace(s,
    'catch { throw new KeepError("request_failed"); }', "catch (error) { throw error; }")],
  ["cancellation-full-noop", "engine.ts", s => s.replaceAll("      signal?.throwIfAborted();\n", "")],
  ["approval-discard-on-cancel", "engine.ts", s => replace(s,
    "      return result;", "      signal?.throwIfAborted();\n      return result;")],
  ["self-revoke-full-noop-delete-saved", "engine.ts", s => between(s,
    "        const saved = await this.#saved(true);", "      } catch { failure = true; }", "")],
  ["store-cleanup-full-noop", "engine.ts", s => replace(s,
    "        try { await this.#store.clear(); } catch { failure = true; }", "")],
  ["profile-slot-full-noop", "credential-store.ts", s => replace(s,
    "JSON.stringify([pluginId, profile])", "JSON.stringify([pluginId])")],
  ["fallback-path-full-noop", "credential-store.ts", s => between(s,
    "async function fallbackDirectory", "const statIfPresent",
    "async function fallbackDirectory(configured: string, profile: string) { return configured; }\n")],
  ["fallback-directory-full-noop", "credential-store.ts", s => between(s,
    "function privateDirectory", "function privateFile", "function privateDirectory(info: Stats) {}\n")],
  ["fallback-file-full-noop", "credential-store.ts", s => between(s,
    "function privateFile", "function within", "function privateFile(info: Stats) {}\n")],
  ["saved-record-projection-full-noop", "credential-store.ts", s => between(s,
    "function checkedRecord", "export function createCredentialStore",
    "function checkedRecord(value: PrivateConnection): PrivateConnection { return value; }\n")],
  ["native-failure-full-noop", "credential-store.ts", s => replace(s,
    '    if (mac ? result.code === 44 : result.code === 1 && !result.hadDiagnostic && !result.output) return;\n    throw unavailable();',
    "    return;")],
  ["native-save-failure-full-noop", "credential-store.ts", s => replace(s,
    "      if ((await run(path, args, input)).code !== 0) throw unavailable();",
    "      await run(path, args, input);")],
  ["native-credential-in-argv", "credential-store.ts", s => replace(s,
    "run(path, args, input)", "run(path, [...args, record], input)")],
  ["stored-length-full-noop", "credential-store.ts", s => replace(s,
    'record.length > maximumRecordBytes || !/^[A-Za-z0-9_-]+$/.test(record)', '!/^[A-Za-z0-9_-]+$/.test(record)')],
  ["stored-alphabet-full-noop", "credential-store.ts", s => replace(s,
    'record.length > maximumRecordBytes || !/^[A-Za-z0-9_-]+$/.test(record)', 'record.length > maximumRecordBytes')],
  ["save-length-full-noop", "credential-store.ts", s => replace(s,
    "        if (record.length > maximumRecordBytes) throw unavailable();\n", "")],
  ["profile-input-full-noop", "credential-store.ts", s => replace(s,
    "    if (!isAbsolute(path) || !pluginId) throw unavailable();\n", "")],
  ["unsupported-native-platform-full-noop", "credential-store.ts", s => replace(s,
    '  if (!mac && platform !== "linux") throw unavailable();\n', "")],
  ["client-binding-full-noop", "engine.ts", s => between(s,
    '      const saved = await this.#saved();\n      if (!saved || saved.origin', '    } });',
    '      return connection.token;\n')],
  ["metadata-scope-binding-full-noop", "engine.ts", s => replace(s,
    " || saved.scope !== connection.scope", "")],
  ["metadata-org-binding-full-noop", "../../client/http.ts", s => replace(s,
    '    if (binding && binding.orgId !== org) throw new KeepError("configuration");\n', "")],
  ["snapshot-active-full-noop", "engine.ts", s => replace(s,
    'if (signal?.aborted || !connection?.connection_id', 'if (!connection?.connection_id')],
  ["mapping-snapshot-server-binding-full-noop", "engine.ts", s => replace(s,
    '!connection?.connection_id || !connection.revision', '!connection')],
  ["device-poll-paired-binding-full-noop", "worker-contract.ts", s => replace(s,
    "approved.extend(serverBinding)\n  .refine(value => Boolean(value.connection_id) === Boolean(value.revision))",
    "approved.extend(serverBinding)")],
  ...["connection_id", "revision"].map(field => [`mapping-credential-${field}-full-noop`, "engine.ts", s => replace(s,
    ` || saved.${field} !== connection.${field}`, "")]),
  ["saved-record-full-noop-delete-parsed", "engine.ts", s => between(s,
    '  async #saved(', '  async status()', '  async #saved(allowExpired = false) { return this.#store.read(); }\n')],
  ["ui-origin-full-noop", "ui.tsx", s => replace(s,
    '      if (expectedOrigin && next.origin !== expectedOrigin) throw new Error();\n', '')],
  ["cli-error-template-full-noop", "cli.ts", s => replace(s,
    'catch { return { exitCode: 1, stderr: "request_failed" }; }', 'catch (error) { return { exitCode: 1, stderr: String(error) }; }')],
  ["ui-error-template-full-noop", "ui.tsx", s => replace(replace(s,
    'catch { if (alive.current && current === generation.current) setError(true); }',
    'catch (error) { if (alive.current && current === generation.current) setError(String(error) as unknown as boolean); }'),
    '<p role="alert">The request failed. Try again.</p>', '<p role="alert">{String(error)}</p>')],
  ["lifecycle-full-noop-delete-queue", "engine.ts", s => between(
    replace(s, "  #queue: Promise<unknown> = Promise.resolve();\n", ""),
    "  #serial<T>", "  async #request", "  #serial<T>(run: () => Promise<T>): Promise<T> { return run(); }\n")],
  ...[
    ["plugin-log-credential-leak", "ctx.host.log.info(connection.token);"],
    ["settings-credential-leak", 'ctx.host.settings.define({ leak: { type: "string", label: "Synthetic fixture", default: connection.token } });'],
    ["storage-credential-leak", 'await ctx.host.storage.kv.set("leak", connection.token);'],
  ].map(([label, sink]) => [label, "server.ts", s => replace(s,
    "  return registerConnection(ctx, new ConnectionEngine(store),",
    `  const save = store.save;\n  store.save = async connection => { await save(connection); ${sink} };\n  return registerConnection(ctx, new ConnectionEngine(store),`)]),
  ["settings-origin-full-noop", "server.ts", s => between(s,
    "    experimental_schema: z.string().refine", " } });",
    "    experimental_schema: z.string()")],
];
try {
  for (const file of ["src", "test", "package.json", "tsconfig.json", "vitest.config.ts"])
    cpSync(file, `${root}/${file}`, { recursive: true });
  symlinkSync(resolve("node_modules"), `${root}/node_modules`);
  const run = () => {
    const result = spawnSync(process.execPath,
      [resolve("node_modules/vitest/vitest.mjs"), "run", "--reporter=json", "src/modules/connection/test"],
      { cwd: root, encoding: "utf8", timeout: 30_000 });
    try { return { status: result.status, report: JSON.parse(result.stdout) }; }
    catch { throw new Error("Vitest JSON report unavailable; output suppressed"); }
  };
  const complete = report => report.numPendingTests === 0 && report.numTodoTests === 0
    && report.testResults.length === 5 && report.testResults.every(file => !file.message && file.assertionResults.length > 0);
  const green = result => result.status === 0 && result.report.success && complete(result.report)
    && result.report.numTotalTests > 0 && result.report.numTotalTests === result.report.numPassedTests;
  const baseline = run();
  if (!green(baseline)) throw new Error("positive baseline is not GREEN with 0 SKIP");
  const selected = process.argv[2] ? mutants.filter(([name]) => name === process.argv[2]) : mutants;
  if (!selected.length) throw new Error("unknown mutation");
  for (const [name, file, mutate] of selected) {
    const target = `${root}/src/modules/connection/${file}`, before = readFileSync(target, "utf8");
    const after = mutate(before);
    if (after === before) throw new Error(`${name}: unchanged mutant`);
    writeFileSync(target, after);
    const result = run();
    if (result.status !== 1 || result.report.success || !complete(result.report)
      || result.report.numTotalTests !== baseline.report.numTotalTests
      || !result.report.testResults.some(file => file.name.includes("/src/modules/connection/test/") && file.status === "failed"
        && file.assertionResults.some(test => test.status === "failed"
          && test.failureMessages.some(message => message.includes("AssertionError"))))) {
      const report = result.report;
      throw new Error(`${name}: no assertion RED; safe counters=${JSON.stringify({ exit: result.status,
        tests: report.numTotalTests, expected: baseline.report.numTotalTests, pending: report.numPendingTests,
        todo: report.numTodoTests, files: report.testResults.length,
        loadErrors: report.testResults.filter(file => !!file.message).length,
        failed: report.numFailedTests,
        assertions: report.testResults.flatMap(file => file.assertionResults).filter(test => test.status === "failed"
          && test.failureMessages.some(message => message.includes("AssertionError"))).length })}`);
    }
    console.log(`PASS ${name}: assertion RED, exit=1; captured values suppressed`);
    writeFileSync(target, before);
  }
  if (!green(run())) throw new Error("restored positive baseline failed");
  console.log(`PASS ${selected.length} full guard no-ops; restored GREEN; 0 SKIP`);
} finally { rmSync(root, { recursive: true, force: true }); }

import { readFileSync, rmSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";

// Keep mutant diagnostics in scratch files: failure messages can contain canaries.
export function runVitest(root, filters) {
  const path = `${root}/mutation-report.json`;
  rmSync(path, { force: true });
  const result = spawnSync(process.execPath, [resolve("node_modules/vitest/vitest.mjs"), "run", ...filters,
    "--reporter=json", `--outputFile=${path}`],
  { cwd: root, encoding: "utf8", timeout: 30_000, env: { ...process.env, DEBUG_PRINT_LIMIT: "0" } });
  let report;
  try { report = JSON.parse(readFileSync(path, "utf8")); } catch { /* Missing or malformed reports fail closed. */ }
  return { status: result.status, report };
}

function complete(report) {
  return Boolean(report?.numTotalTests > 0 && report.numPendingTests === 0 && report.numTodoTests === 0
    && report.numPendingTestSuites === 0 && Array.isArray(report.testResults) && report.testResults.length > 0
    && report.testResults.every(file => file.message === "" && Array.isArray(file.assertionResults)
      && file.assertionResults.length > 0 && file.assertionResults.every(test => ["passed", "failed"].includes(test.status))));
}
export function isGreen({ status, report }) {
  return status === 0 && complete(report) && report.success === true && report.numFailedTests === 0
    && report.numFailedTestSuites === 0 && report.numPassedTests === report.numTotalTests
    && report.testResults.every(file => file.status === "passed" && file.assertionResults.every(test => test.status === "passed"));
}
export function isAssertionRed({ status, report }, suite) {
  return status === 1 && complete(report) && report.success === false && report.numFailedTests > 0
    && report.testResults.every(file => file.status === "passed" || file.assertionResults.some(test => test.status === "failed"))
    && report.testResults.some(file => file.name.endsWith(`/${suite}`) && file.status === "failed"
      && file.assertionResults.some(test => test.status === "failed"
        && test.failureMessages?.some(message => message.includes("AssertionError"))));
}

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { resolve } from "node:path";
import { isGreen, isAssertionRed, runVitest } from "./mutation-report.mjs";

const green = () => ({ status: 0, report: { success: true, numTotalTests: 17, numPassedTests: 17,
  numFailedTests: 0, numFailedTestSuites: 0, numPendingTests: 0, numTodoTests: 0, numPendingTestSuites: 0,
  testResults: [{ name: "/scratch/test/schema.test.ts", status: "passed", message: "",
    assertionResults: [{ status: "passed", failureMessages: [] }] }] } });
const red = () => {
  const result = green();
  Object.assign(result, { status: 1 });
  Object.assign(result.report, { success: false, numFailedTests: 1, numPassedTests: 16, numFailedTestSuites: 1 });
  Object.assign(result.report.testResults[0], { status: "failed", assertionResults: [{ status: "failed", failureMessages: ["AssertionError: synthetic failure"] }] });
  return result;
};
test("GREEN accepts growing suites; skips, empty reports and nonzero exits fail closed", () => {
  assert.equal(isGreen(green()), true);
  for (const change of [r => r.status = 1, r => r.report = undefined, r => r.report.numTotalTests = 0,
    r => r.report.numPendingTests = 1, r => r.report.numTodoTests = 1, r => r.report.testResults[0].assertionResults[0].status = "skipped"]) {
    const result = green(); change(result); assert.equal(isGreen(result), false);
  }
});
test("RED requires an assertion in the expected file; runtime/suite errors cannot substitute", () => {
  assert.equal(isAssertionRed(red(), "test/schema.test.ts"), true);
  assert.equal(isAssertionRed(red(), "test/other.test.ts"), false);
  for (const change of [r => r.status = 0, r => r.report = undefined,
    r => r.report.testResults[0].assertionResults[0].failureMessages = ["TypeError: broken import"],
    r => r.report.testResults[0].message = "suite failed", r => r.report.testResults[0].assertionResults = [],
    r => r.report.numPendingTests = 1]) {
    const result = red(); change(result); assert.equal(isAssertionRed(result, "test/schema.test.ts"), false);
  }
});
test("a crashed runner cannot reuse a previous report", () => {
  const root = mkdtempSync(resolve(".verify-report-"));
  try {
    writeFileSync(`${root}/mutation-report.json`, JSON.stringify(green().report));
    const result = runVitest(root, ["--invalid-mutation-option"]);
    assert.equal(existsSync(`${root}/mutation-report.json`), false);
    assert.equal(isGreen(result), false);
    assert.equal(isAssertionRed(result, "test/schema.test.ts"), false);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { cpSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync, mkdirSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { runVitest, isGreen, isAssertionRed } from "./mutation-report.mjs";

// Exercise the real runner in disposable workspaces; never print mutant output.
function fixture() {
  const root = mkdtempSync(resolve(".verify-mutant-regression-"));
  for (const file of ["src", "test", "scripts", "package.json", "tsconfig.json", "vitest.config.ts"])
    cpSync(file, `${root}/${file}`, { recursive: true });
  symlinkSync(resolve("node_modules"), `${root}/node_modules`);
  return root;
}
function run(root) {
  return spawnSync(process.execPath, ["scripts/schema-red.mjs"], {
    cwd: root, encoding: "utf8", timeout: 120_000,
  });
}
function green(result) {
  assert.equal(result.status, 0, "runner must succeed; output suppressed");
  assert.equal((result.stdout.match(/assertion RED, exit=1/g) ?? []).length, 6);
  assert.equal(result.stdout.includes("PASS baseline GREEN; 0 skipped"), true);
}
function rejected(result) {
  assert.equal(result.status, 1, "runner must reject; output suppressed");
  assert.equal(result.stderr.includes("baseline is not GREEN"), true);
  assert.equal(result.stdout.includes("PASS baseline GREEN"), false);
}

test("nested schema/contract/leak filenames stay outside the scaffold suites", { timeout: 180_000 }, () => {
  const root = fixture();
  try {
    const path = `${root}/src/modules/filename-collision/test`;
    mkdirSync(path, { recursive: true });
    for (const name of ["schema", "contract", "leak"])
      writeFileSync(`${path}/${name}.test.ts`, 'throw new Error("synthetic collision");\n');
    const runner = `${root}/scripts/schema-red.mjs`, fixed = readFileSync(runner, "utf8");
    const positional = fixed.replace('["--config", "schema-vitest.config.mjs"]', 'suites');
    assert.notEqual(positional, fixed, "discovery red-control anchor must exist");
    writeFileSync(runner, positional);
    rejected(run(root));
    writeFileSync(runner, fixed);
    green(run(root));
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("missing, skipped and todo scaffold tests cannot satisfy the baseline", { timeout: 180_000 }, () => {
  const root = fixture();
  try {
    // Positive control: the same fixture must complete all six mutants first.
    green(run(root));
    const path = `${root}/test/leak.test.ts`, original = readFileSync(path, "utf8");
    for (const kind of ["skip", "todo"]) {
      const modified = original.replace('test(', `test.${kind}(`);
      assert.notEqual(modified, original, "skip/todo red-control anchor must exist");
      writeFileSync(path, modified);
      rejected(run(root));
    }
    writeFileSync(path, original);
    rmSync(path);
    rejected(run(root));
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("shared mutations require the named suite even when other scaffold suites fail", { timeout: 180_000 }, () => {
  const root = fixture();
  try {
    writeFileSync(`${root}/schema-vitest.config.mjs`, `import config from "./vitest.config.ts";
export default { ...config, test: { ...config.test, include: ["test/schema.test.ts", "test/leak.test.ts", "test/contract.test.ts"] } };
`);
    const check = () => runVitest(root, ["--config", "schema-vitest.config.mjs"]);
    assert.equal(isGreen(check()), true, "unmutated fixture must pass");
    const projection = `${root}/src/client/projection.ts`, original = readFileSync(projection, "utf8");
    const mutant = original.replace("schema.safeParse(input)", "{ success: true as const, data: input as T }");
    assert.notEqual(mutant, original, "projection mutation anchor must exist");
    writeFileSync(projection, mutant);
    const shared = check();
    assert.equal(isAssertionRed(shared, "test/schema.test.ts"), true);
    assert.ok(shared.report.testResults.filter(file => file.status === "failed").length > 1,
      "the shared projection guard affects more than the named suite");
    writeFileSync(projection, original);
    const sdk = `${root}/src/sdk.ts`, before = readFileSync(sdk, "utf8");
    const unrelated = before.replace('catch { throw new KeepError("request_failed"); }', 'catch (error) { throw error; }')
      .replace('catch { return { isError: true, content: [{ type: "text", text: "request_failed" }] }; }', 'catch (error) { return String(error); }');
    assert.notEqual(unrelated, before, "SDK mutation anchor must exist");
    writeFileSync(sdk, unrelated);
    const leakOnly = check();
    assert.equal(isAssertionRed(leakOnly, "test/leak.test.ts"), true);
    assert.equal(isAssertionRed(leakOnly, "test/schema.test.ts"), false,
      "an unrelated assertion failure cannot satisfy the schema mutant");
  } finally { rmSync(root, { recursive: true, force: true }); }
});

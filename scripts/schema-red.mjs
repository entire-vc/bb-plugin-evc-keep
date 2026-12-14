import { readFileSync, writeFileSync, mkdtempSync, cpSync, symlinkSync, rmSync } from "node:fs";
import { resolve } from "node:path";
import { runVitest, isGreen, isAssertionRed } from "./mutation-report.mjs";
// Mutants live in ignored scratch space, never in the working source.
const root = mkdtempSync(resolve(".verify-mutant-"));
try {
  for (const file of ["src", "test", "package.json", "tsconfig.json", "vitest.config.ts"]) cpSync(file, `${root}/${file}`, { recursive: true });
  symlinkSync(resolve("node_modules"), `${root}/node_modules`);
  const suites = ["test/schema.test.ts", "test/leak.test.ts", "test/contract.test.ts"];
  const expectedTests = 22; // 15 schema, 1 leak, 6 contract
  // CLI file filters match substrings, including similarly named module suites.
  // Override discovery in the scratch config while preserving shared test settings.
  writeFileSync(`${root}/schema-vitest.config.mjs`, `import config from "./vitest.config.ts";
export default { ...config, test: { ...config.test, include: ${JSON.stringify(suites)} } };
`);
  const run = () => runVitest(root, ["--config", "schema-vitest.config.mjs"]);
  const complete = report => report?.numTotalTests === expectedTests
    && Array.isArray(report.testResults) && report.testResults.length === suites.length
    && suites.every(suite => report.testResults.some(file => file.name === resolve(root, suite)));
  const green = result => complete(result.report) && isGreen(result);
  // Shared guards may fail multiple scaffold suites; the named suite must fail.
  // Unrelated-only failures and runtime errors do not satisfy the shared helper.
  const assertionRed = (result, suite) => complete(result.report) && isAssertionRed(result, suite);
  const baseline = run();
  if (!green(baseline))
    throw new Error(`baseline is not GREEN (expected ${expectedTests} tests, found ${baseline.report?.numTotalTests ?? 0})`);
  const file = `${root}/src/client/projection.ts`, original = readFileSync(file, "utf8");
  const start = original.indexOf("  const result = schema.safeParse(input);");
  if (start < 0) throw new Error("mutation anchor missing");
  const noop = original.slice(0, start) + "  return input as T;\n}\n";
  for (const [name, source] of [["passthrough", original.replace("schema.safeParse(input)", "{ success: true as const, data: input as T }")], ["full-noop-delete-result", noop]]) {
    writeFileSync(file, source);
    const result = run();
    if (!assertionRed(result, "test/schema.test.ts"))
      throw new Error(`${name}: no assertion RED`);
    console.log(`PASS ${name}: test/schema.test.ts assertion RED, exit=1`);
  }
  writeFileSync(file, original);
  const guards = [
    ["nested-schema-passthrough", "src/client/schemas.ts", source => source.replaceAll("z.object(", "z.looseObject("), "schema"],
    ["http-error-full-noop", "src/client/http.ts", source => source.replace('catch { throw new KeepError("request_failed"); }', 'catch (error) { throw error; }'), "contract"],
    ["sdk-error-full-noop", "src/sdk.ts", source => source.replace('catch { throw new KeepError("request_failed"); }', 'catch (error) { throw error; }').replace('catch { return { isError: true, content: [{ type: "text", text: "request_failed" }] }; }', 'catch (error) { return String(error); }'), "leak"],
    ["origin-guard-full-noop", "src/client/http.ts", source => source.replace(/      if \(url.protocol[\s\S]*?throw new Error\(\);/, ""), "contract"],
  ];
  for (const [name, path, mutate, suite] of guards) {
    const target = `${root}/${path}`, before = readFileSync(target, "utf8"), after = mutate(before);
    if (before === after) throw new Error(`${name}: mutation anchor missing`);
    writeFileSync(target, after);
    const result = run();
    if (!assertionRed(result, `test/${suite}.test.ts`))
      throw new Error(`${name}: no assertion RED`);
    console.log(`PASS ${name}: test/${suite}.test.ts assertion RED, exit=1`);
    writeFileSync(target, before);
  }
  if (!green(run())) throw new Error("restored baseline failed");
  console.log("PASS baseline GREEN; 0 skipped; mutant input/output suppressed");
} finally { rmSync(root, { recursive: true, force: true }); }

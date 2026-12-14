import { existsSync } from "node:fs";
import { spawnSync } from "node:child_process";
const [name, mode] = process.argv.slice(2);
if (!["connection", "inventory", "delivery", "tools", "thread", "mapping"].includes(name)) process.exit(2);
const path = `src/modules/${name}/${mode === "--red" ? "red.mjs" : "test"}`;
if (!existsSync(path)) {
  console.error(`${name}: feature tests not implemented (${path})`);
  process.exit(2);
}
const result = spawnSync(mode === "--red" ? process.execPath : "node_modules/.bin/vitest",
  mode === "--red" ? [path] : ["run", path], { stdio: "inherit" });
process.exit(result.status ?? 2);

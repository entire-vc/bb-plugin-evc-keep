import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

function check() {
  const configuredPath = process.env.PUBLIC_HYGIENE_DENYLIST;
  if (!configuredPath) {
    console.error("Set PUBLIC_HYGIENE_DENYLIST to the policy file.");
    return 1;
  }
  const words = readFileSync(configuredPath, "utf8").split("\n").map(line => line.trim()).filter(Boolean);
  if (words.length === 0) {
    console.error("The public hygiene denylist is empty.");
    return 1;
  }
  const gitOptions = { encoding: "utf8", env: { ...process.env, LC_ALL: "C" } };
  const files = spawnSync("git", ["ls-files", "-z"], gitOptions);
  if (files.status !== 0) throw new Error();
  const escapedWords = words.map(word => word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  const denyName = new RegExp(`(?:^|[^a-z0-9_])(?:${escapedWords.join("|")})(?:$|[^a-z0-9_])`, "i");
  if (files.stdout.split("\0").some(path => denyName.test(path))) {
    console.error("Public hygiene denied a tracked path.");
    return 1;
  }
  const dir = mkdtempSync(join(tmpdir(), "public-hygiene-"));
  try {
    const patterns = join(dir, "patterns");
    writeFileSync(patterns, words.join("\n") + "\n", { mode: 0o600 });
    const scan = spawnSync("git", ["grep", "--cached", "-qIiFw", "-f", patterns, "--"], gitOptions);
    if (scan.status === 0) {
      console.error("Public hygiene denied tracked content.");
      return 1;
    }
    if (scan.status !== 1) throw new Error();
    console.log("Public hygiene passed.");
    return 0;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

try {
  process.exitCode = check();
} catch {
  console.error("Could not check the public hygiene policy.");
  process.exitCode = 1;
}

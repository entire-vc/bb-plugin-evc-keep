import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { build } from "esbuild";
import { chromium } from "@playwright/test";
const directory = ".verify/inventory-browser";
await mkdir(directory, { recursive: true });
await build({ entryPoints: ["src/modules/inventory/test/browser.tsx"], outfile: `${directory}/bundle.js`, bundle: true,
  platform: "browser", format: "iife", define: { "process.env.NODE_ENV": '"test"', "process.env": "{}" } });
await writeFile(`${directory}/index.html`, '<!doctype html><meta charset="utf-8"><title>Keep inventory</title><link rel="icon" href="data:,"><link rel="stylesheet" href="/bundle.css"><style>html,body,body>div{height:100%;margin:0}body{background:#fff}@media(prefers-color-scheme:dark){body{background:#181818}}</style><script src="/bundle.js" defer></script>');
const server = createServer(async (req, res) => {
  const file = req.url === "/" ? "index.html" : req.url?.slice(1);
  if (!["index.html", "bundle.js", "bundle.css"].includes(file)) { res.writeHead(404).end(); return; }
  res.setHeader("Content-Type", file.endsWith("js") ? "text/javascript" : file.endsWith("css") ? "text/css" : "text/html");
  res.end(await readFile(`${directory}/${file}`));
});
await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
const browser = await chromium.launch({ ...(process.env.INVENTORY_CHROME ? { executablePath: process.env.INVENTORY_CHROME } : {}) });
const errors = [], receipts = [];
try {
  const context = await browser.newContext();
  await context.route("https://keep.invalid/**", route => route.fulfill({ contentType: "text/html", body: "<title>Keep console fixture</title><p>External console</p>" }));
  const page = await context.newPage();
  page.setDefaultTimeout(10_000); page.setDefaultNavigationTimeout(15_000);
  page.on("console", msg => { if (msg.type() === "error") errors.push("console.error"); });
  page.on("pageerror", () => errors.push("pageerror"));
  page.on("response", response => { if (response.status() >= 500) errors.push("5xx"); });
  await page.goto(`http://127.0.0.1:${server.address().port}/`);
  console.log("Browser loaded");
  await page.getByRole("button", { name: "Inventory", exact: true }).click();
  await page.getByText("4 of 4 secrets · earliest deadline first").waitFor();
  console.log("Inventory loaded");
  await page.screenshot({ path: `${directory}/before.png` });
  await page.getByRole("combobox", { name: /^Class/ }).selectOption("backup");
  await page.getByText("1 of 4 secrets · earliest deadline first").waitFor();
  assert.equal(await page.getByRole("heading", { name: "Database", exact: true }).count(), 0);
  await page.getByRole("button", { name: "Open metadata", exact: true }).click();
  assert.equal(await page.evaluate(() => window.inventoryTest.inspection.navigateCalls[0].options.subPath), "inventory/backup");
  await page.getByText("View settings", { exact: true }).click();
  await page.getByRole("combobox", { name: /^Open metadata in/ }).selectOption("sidebar");
  await page.waitForFunction(() => window.inventoryTest.data.settings.location === "sidebar");
  await page.getByRole("button", { name: "Open metadata", exact: true }).click();
  assert.equal(await page.evaluate(() => window.inventoryTest.inspection.experimental_panelCalls[0].options.target.secretId), "backup");
  console.log("Panel and sidebar routed");
  await page.getByRole("combobox", { name: /^Open metadata in/ }).selectOption("external");
  await page.getByRole("link", { name: "Open metadata", exact: true }).waitFor();
  assert.equal(await page.getByRole("link", { name: "Open metadata", exact: true }).getAttribute("target"), "_blank");
  const external = async name => {
    const [popup] = await Promise.all([page.waitForEvent("popup"), page.getByRole("link", { name, exact: true }).click()]);
    await popup.waitForLoadState(); assert.equal(await popup.title(), "Keep console fixture");
    assert.equal(await popup.evaluate(() => window.opener === null), true); await popup.close();
  };
  await external("Open metadata");
  await page.getByRole("combobox", { name: /^Open metadata in/ }).selectOption("sidebar");
  await external("Open Keep console");
  await page.getByRole("button", { name: "Requests", exact: true }).click();
  assert.equal(await page.getByRole("link", { name: "Open approval in Keep" }).getAttribute("target"), "_blank");
  await external("Open approval in Keep");
  await page.getByRole("button", { name: "Rotation", exact: true }).click();
  const rotation = page.getByRole("region", { name: "Rotation", exact: true });
  await rotation.getByText("1 of 4 secrets · earliest deadline first").waitFor();
  await rotation.getByRole("heading", { name: "Backup", exact: true }).waitFor();
  await rotation.getByRole("combobox", { name: /^Class/ }).selectOption("");
  await rotation.getByText("3 of 4 secrets · earliest deadline first").waitFor();
  assert.equal(await rotation.getByRole("heading", { name: "New integration", exact: true }).count(), 0);
  await page.getByRole("button", { name: "Inventory", exact: true }).click();
  await page.getByText("4 of 4 secrets · earliest deadline first").waitFor();
  await page.getByRole("combobox", { name: /^Host/ }).selectOption("app-test");
  await page.getByText("1 of 4 secrets · earliest deadline first").waitFor();
  await page.getByRole("combobox", { name: /^Host/ }).selectOption("");
  await page.getByLabel("Search", { exact: true }).fill("new integration");
  await page.getByText("1 of 4 secrets · earliest deadline first").waitFor();
  await page.getByLabel("Search", { exact: true }).fill("");
  for (const width of [1440, 393]) for (const colorScheme of ["light", "dark"]) {
    await page.setViewportSize({ width, height: 900 }); await page.emulateMedia({ colorScheme });
    await page.locator(".keep-shell").evaluate(el => { el.scrollTop = 0; });
    const metrics = await page.locator(".keep-shell").evaluate(el => {
      el.scrollTop = el.scrollHeight; const moved = el.scrollTop > 0; el.scrollTop = 0;
      return { moved, overflow: document.documentElement.scrollWidth > innerWidth };
    });
    assert.equal(metrics.moved, true); assert.equal(metrics.overflow, false);
    const screenshot = `${directory}/${width}-${colorScheme}.png`;
    await page.screenshot({ path: screenshot }); receipts.push(screenshot);
  }
  assert.deepEqual(errors, []);
  console.log("PASS inventory browser: DOM filters, rotation, panel/sidebar/external, scroll; console.error=0 pageerror=0 5xx=0");
  console.log(`PASS screenshots: ${receipts.join(", ")}`);
  await writeFile(`${directory}/receipt.json`, JSON.stringify({ checks: "PASS", errors, screenshots: receipts }, null, 2));
  await context.close();
} finally { await browser.close(); await new Promise(resolve => server.close(resolve)); }

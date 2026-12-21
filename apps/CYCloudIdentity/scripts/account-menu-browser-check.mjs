#!/usr/bin/env node
// Optional browser acceptance for <cy-account-menu> (not part of CI: needs Playwright + Chrome).
//   PW=/path/to/playwright/index.js CHROME=/usr/bin/google-chrome node scripts/account-menu-browser-check.mjs [--shots DIR]
import { createServer } from "node:http";
import { readFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import assert from "node:assert/strict";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "ui", "account-menu");
const shotsDir = process.argv.includes("--shots") ? process.argv[process.argv.indexOf("--shots") + 1] : null;
if (shotsDir) mkdirSync(shotsDir, { recursive: true });
const pw = await import(process.env.PW ? pathToFileURL(process.env.PW).href : "playwright");
const chromium = pw.chromium ?? pw.default.chromium;

const server = createServer((req, res) => {
  const name = new URL(req.url, "http://x").pathname.slice(1) || "demo.html";
  let data;
  try { data = readFileSync(join(root, name)); } catch { res.writeHead(404).end(); return; }
  res.writeHead(200, { "content-type": name.endsWith(".js") ? "text/javascript" : "text/html; charset=utf-8" });
  res.end(data);
}).listen(0);
const base = `http://127.0.0.1:${server.address().port}/demo.html`;
const browser = await chromium.launch({ executablePath: process.env.CHROME || "/usr/bin/google-chrome", args: ["--no-sandbox"] });
let failed = 0;
const step = async (name, fn) => { try { await fn(); console.log("ok  ", name); } catch (e) { failed++; console.log("FAIL", name, "-", e.message); } };

for (const [label, viewport] of [["desktop", { width: 1440, height: 900 }], ["phone", { width: 390, height: 844 }]]) {
  for (const theme of ["light", "dark"]) {
    const page = await (await browser.newContext({ viewport, colorScheme: theme, deviceScaleFactor: 2 })).newPage();
    await page.goto(`${base}?theme=${theme}`);
    const menu = (id) => page.locator(`#${id}`);
    await step(`${label}/${theme} renders three roles with avatar initial and role label`, async () => {
      for (const [id, role, text] of [["m-super", "SUPER_ADMIN", "超級管理員"], ["m-admin", "ADMIN", "管理員"], ["m-user", "USER", "一般使用者"]]) {
        const info = await menu(id).evaluate((el) => ({ avatar: el.shadowRoot.querySelector(".avatar").textContent, role: el.shadowRoot.querySelector(".role")?.textContent, data: el.shadowRoot.querySelector(".menu").dataset.role }));
        assert.equal(info.data, role); assert.equal(info.role, text); assert.ok(info.avatar.length >= 1);
      }
    });
    await step(`${label}/${theme} trigger width is the same for every role (name block = 5 characters)`, async () => {
      const widths = [];
      for (const id of ["m-super", "m-admin", "m-user"]) widths.push(await menu(id).evaluate((el) => Math.round(el.shadowRoot.querySelector("button.trigger").getBoundingClientRect().width)));
      assert.ok(widths.every((w) => w === widths[0]), "widths differ: " + widths.join(","));
    });
    await step(`${label}/${theme} role colours are locked: host --cy-* overrides are ignored`, async () => {
      const before = await menu("m-super").evaluate((el) => getComputedStyle(el.shadowRoot.querySelector(".role")).color);
      await page.evaluate(() => { document.documentElement.style.setProperty("--cy-gold", "rgb(255, 0, 0)"); document.documentElement.style.setProperty("--cy-text-muted", "rgb(0, 255, 0)"); });
      const after = await menu("m-super").evaluate((el) => getComputedStyle(el.shadowRoot.querySelector(".role")).color);
      const user = await menu("m-user").evaluate((el) => getComputedStyle(el.shadowRoot.querySelector(".role")).color);
      await page.evaluate(() => { document.documentElement.style.removeProperty("--cy-gold"); document.documentElement.style.removeProperty("--cy-text-muted"); });
      assert.equal(after, before); assert.notEqual(user, "rgb(0, 255, 0)");
    });
    await step(`${label}/${theme} compact mode has aria-label and no name`, async () => {
      const t = menu("m-compact").locator("button.trigger");
      assert.equal(await t.getAttribute("aria-label"), "個人選單：劉建昌");
      assert.equal(await menu("m-compact").evaluate((el) => !!el.shadowRoot.querySelector(".name")), false);
    });
    await step(`${label}/${theme} click opens menu, aria state, outside click closes`, async () => {
      const t = menu("m-admin").locator("button.trigger");
      assert.equal(await t.getAttribute("aria-expanded"), "false");
      await t.click();
      assert.equal(await t.getAttribute("aria-expanded"), "true");
      assert.equal(await menu("m-admin").locator('[role="menu"]').getAttribute("aria-label"), "個人選單");
      assert.equal(await menu("m-admin").locator('[role="menuitem"]').count(), 3);
      assert.equal(await menu("m-admin").locator('[role="menuitem"]').last().textContent(), "登出");
      await page.mouse.click(5, 880 > viewport.height ? 5 : 600);
      assert.equal(await t.getAttribute("aria-expanded"), "false");
    });
    await step(`${label}/${theme} keyboard: Enter opens+focuses first, arrows wrap, Home/End, Escape returns focus`, async () => {
      const t = menu("m-user").locator("button.trigger");
      await t.focus(); await page.keyboard.press("Enter");
      const active = () => menu("m-user").evaluate((el) => el.shadowRoot.activeElement?.textContent);
      assert.equal(await active(), "我的待辦事項");
      await page.keyboard.press("ArrowDown"); assert.equal(await active(), "我的資料");
      await page.keyboard.press("End"); assert.equal(await active(), "登出");
      await page.keyboard.press("ArrowDown"); assert.equal(await active(), "我的待辦事項");
      await page.keyboard.press("ArrowUp"); assert.equal(await active(), "登出");
      await page.keyboard.press("Home"); assert.equal(await active(), "我的待辦事項");
      await page.keyboard.press("Escape");
      assert.equal(await t.getAttribute("aria-expanded"), "false");
      assert.equal(await menu("m-user").evaluate((el) => el.shadowRoot.activeElement?.className), "trigger");
      await page.keyboard.press("Space"); assert.equal(await t.getAttribute("aria-expanded"), "true");
      await page.keyboard.press("Tab"); assert.equal(await t.getAttribute("aria-expanded"), "false");
    });
    await step(`${label}/${theme} events: select and logout bubble from shadow DOM`, async () => {
      await page.evaluate(() => { window.__ev = []; document.addEventListener("cy-account-select", (e) => __ev.push(["s", e.detail.id])); document.addEventListener("cy-account-logout", () => __ev.push(["l"])); });
      const t = menu("m-super").locator("button.trigger");
      await t.click(); await menu("m-super").locator('[role="menuitem"]').nth(1).click();
      await t.click(); await menu("m-super").locator('[role="menuitem"]').last().click();
      assert.deepEqual(await page.evaluate(() => __ev), [["s", "account"], ["l"]]);
      assert.equal(await t.getAttribute("aria-expanded"), "false");
    });
    await step(`${label}/${theme} signing-out disables logout with aria-busy; no-logout hides it`, async () => {
      await page.evaluate(() => { const m = document.getElementById("m-user"); m.setAttribute("signing-out", ""); });
      await menu("m-user").locator("button.trigger").click();
      const logout = menu("m-user").locator('[role="menuitem"]').last();
      assert.equal(await logout.isDisabled(), true); assert.equal(await logout.getAttribute("aria-busy"), "true");
      await page.evaluate(() => { const m = document.getElementById("m-user"); m.removeAttribute("signing-out"); m.setAttribute("no-logout", ""); });
      assert.equal(await menu("m-user").locator('[role="menuitem"]').count(), 2);
      await page.evaluate(() => document.getElementById("m-user").removeAttribute("no-logout"));
    });
    if (shotsDir) {
      for (const id of ["m-super", "m-admin", "m-user", "m-compact"]) {
        await page.mouse.click(2, 2);
        await menu(id).locator("button.trigger").click();
        await page.locator(`.bar:has(#${id})`).screenshot({ path: join(shotsDir, `${label}-${theme}-${id}.png`) });
      }
      await page.mouse.click(2, 2);
      await page.screenshot({ path: join(shotsDir, `${label}-${theme}-closed.png`) });
    }
    await page.context().close();
  }
}
// A host that imports the module at runtime may set `items` before the element is defined (CY Web V0.34.7 lost its entries).
await step("items set before the module loads are kept; desktop popover is no wider than needed", async () => {
  const page = await (await browser.newContext({ viewport: { width: 1440, height: 600 } })).newPage();
  await page.route(base.replace("demo.html", "blank.html"), (route) => route.fulfill({ status: 200, contentType: "text/html; charset=utf-8", body: "<!doctype html><html><head></head><body></body></html>" }));
  await page.goto(base.replace("demo.html", "blank.html"));
  await page.setContent('<div style="display:flex;justify-content:flex-end;padding:20px"><cy-account-menu id="late" display-name="劉建昌" role="ADMIN"></cy-account-menu></div>');
  await page.evaluate(() => { document.getElementById("late").items = [{ id: "todos", label: "我的待辦事項" }, { id: "account", label: "我的資料" }]; });
  await page.addScriptTag({ type: "module", url: base.replace("demo.html", "v1.js") });
  await page.waitForFunction(() => !!customElements.get("cy-account-menu"));
  await page.locator("#late").locator("button.trigger").click();
  const info = await page.locator("#late").evaluate((el) => {
    const pop = el.shadowRoot.querySelector(".popover"), trigger = el.shadowRoot.querySelector("button.trigger");
    return { labels: [...pop.querySelectorAll("button")].map((b) => b.textContent.trim()), pop: pop.getBoundingClientRect().width, trigger: trigger.getBoundingClientRect().width };
  });
  assert.deepEqual(info.labels, ["我的待辦事項", "我的資料", "登出"]);
  assert.ok(Math.round(info.pop) === Math.round(info.trigger), `popover ${info.pop} vs trigger ${info.trigger}`);
  await page.context().close();
});
await browser.close(); server.close();
if (failed) { console.log(`${failed} check(s) failed`); process.exit(1); }
console.log("all browser checks passed");

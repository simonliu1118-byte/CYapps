#!/usr/bin/env node
// Optional browser acceptance for <cy-side-nav> (not part of CI: needs Playwright + Chrome).
//   PW=/path/to/playwright/index.js CHROME=/usr/bin/google-chrome node scripts/side-nav-browser-check.mjs
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const source = readFileSync(new URL("../ui/side-nav/v1.js", import.meta.url));
const html = `<!doctype html><html lang="zh-Hant"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><body style="margin:0">
<div style="display:flex"><cy-side-nav id="nav" app-name="示範工具" home-href="#a" active="a"><a href="#a">甲</a></cy-side-nav><main><cy-nav-toggle for="nav"></cy-nav-toggle><p>內容</p></main></div>
<script>window.log=[];const n=document.getElementById("nav");n.groups=[{label:"作業",items:[{key:"a",label:"甲",href:"#a",icon:["M4 6h16"]},{key:"b",label:"乙",href:"#b",badge:3},{key:"bad",label:"壞連結",href:"javascript:alert(1)"}]},{items:[{key:"x",label:"外部",href:"/x",external:true},{key:"act",label:"動作"}]},{label:"空的",items:[]}];
for(const t of ["cy-nav-select","cy-nav-home","cy-nav-toggle"])document.addEventListener(t,e=>{log.push([t,e.detail?.key??e.detail?.open]);if(window.hold)e.preventDefault()});</script>
<script type="module" src="/v1.js"></script></body></html>`;
const server = createServer((req, res) => {
  const js = req.url === "/v1.js";
  res.writeHead(200, { "content-type": js ? "text/javascript" : "text/html; charset=utf-8" });
  res.end(js ? source : html);
}).listen(0);
const pw = await import(process.env.PW ? pathToFileURL(process.env.PW).href : "playwright");
const browser = await (pw.chromium ?? pw.default.chromium).launch(process.env.CHROME ? { executablePath: process.env.CHROME, args: ["--no-sandbox"] } : {});
let failed = 0;
const step = async (name, fn) => { try { await fn(); console.log("ok  ", name); } catch (e) { failed++; console.log("FAIL", name, "-", e.message.split("\n").slice(0, 6).join(" ")); } };
const open = async (width) => {
  const page = await browser.newPage({ viewport: { width, height: 800 } });
  await page.goto(`http://127.0.0.1:${server.address().port}/`);
  await page.waitForFunction(() => customElements.get("cy-side-nav") && document.getElementById("nav").shadowRoot?.querySelector(".item"));
  return page;
};
const item = (page, key) => page.locator(`cy-side-nav [data-key="${key}"]`);

const desktop = await open(1280);
await step("groups set before the module loads are kept; empty groups are dropped", async () => assert.equal(await desktop.locator("cy-side-nav .group").count(), 2));
await step("brand: 志遠 ChihYuan above the App name", async () => assert.equal((await desktop.locator("cy-side-nav .brand").innerText()).replace(/\s*\n\s*/g, "|"), "志遠 ChihYuan|示範工具"));
await step("width 216, item 34 high, ≡ hidden", async () => {
  const box = await desktop.locator("cy-side-nav").boundingBox();
  assert.equal(box.width, 216); assert.equal(box.height, 800);
  assert.equal((await item(desktop, "a").boundingBox()).height, 34);
  assert.equal(await desktop.locator("cy-nav-toggle").isVisible(), false);
});
await step("active, badge, external and script links", async () => {
  assert.equal(await item(desktop, "a").getAttribute("aria-current"), "page");
  assert.equal(await item(desktop, "b").locator(".badge").innerText(), "3");
  assert.equal(await item(desktop, "x").getAttribute("target"), "_blank");
  assert.equal(await item(desktop, "bad").evaluate((n) => n.tagName), "BUTTON");
});
await step("a click reports the key and follows the link unless the host prevents it", async () => {
  await item(desktop, "b").click();
  assert.match(desktop.url(), /#b$/);
  await desktop.evaluate(() => { window.hold = true; });
  await item(desktop, "a").click();
  assert.match(desktop.url(), /#b$/);
  await item(desktop, "act").click();
  assert.deepEqual(await desktop.evaluate(() => window.log), [["cy-nav-select", "b"], ["cy-nav-select", "a"], ["cy-nav-select", "act"]]);
});
await step("a new groups value keeps focus on the same item", async () => {
  await item(desktop, "a").focus();
  await desktop.evaluate(() => { const n = document.getElementById("nav"); n.groups = [{ items: [{ key: "a", label: "甲", href: "#a", badge: 1 }] }]; });
  assert.equal(await desktop.evaluate(() => document.getElementById("nav").shadowRoot.activeElement?.dataset.key), "a");
});

const phone = await open(390);
const toggle = phone.locator("cy-nav-toggle button");
const isOpen = () => phone.locator("cy-side-nav").evaluate((n) => n.open);
await step("phone: closed drawer is inert and takes no room", async () => {
  assert.equal(await isOpen(), false);
  assert.equal(await phone.locator("cy-side-nav .panel").evaluate((n) => n.inert), true);
  assert.equal(await phone.evaluate(() => document.documentElement.scrollWidth), 390);
});
await step("phone: ≡ opens it, focus goes to the current item, items are 44 high, page does not scroll", async () => {
  await toggle.click();
  assert.equal(await isOpen(), true);
  assert.equal(await toggle.getAttribute("aria-expanded"), "true");
  assert.equal(await phone.evaluate(() => document.getElementById("nav").shadowRoot.activeElement?.dataset.key), "a");
  assert.equal((await item(phone, "a").boundingBox()).height, 44);
  assert.equal(await phone.evaluate(() => document.body.style.overflow), "hidden");
});
await step("phone: Tab stays inside", async () => {
  for (let i = 0; i < 9; i++) { await phone.keyboard.press("Tab"); assert.equal(await phone.evaluate(() => document.activeElement?.id), "nav"); }
});
await step("phone: Esc closes and returns focus to ≡", async () => {
  await phone.keyboard.press("Escape");
  assert.equal(await isOpen(), false);
  assert.equal(await phone.evaluate(() => document.activeElement?.tagName), "CY-NAV-TOGGLE");
  assert.equal(await phone.evaluate(() => document.body.style.overflow), "");
});
await step("phone: backdrop, ✕ and choosing an item close it; widening the window too", async () => {
  await toggle.click(); await phone.waitForTimeout(260); await phone.mouse.click(380, 400); assert.equal(await isOpen(), false);
  await toggle.click(); await phone.locator("cy-side-nav .close").click(); assert.equal(await isOpen(), false);
  await toggle.click(); await item(phone, "b").click(); assert.equal(await isOpen(), false); assert.match(phone.url(), /#b$/);
  await toggle.click(); await phone.setViewportSize({ width: 1280, height: 800 }); await phone.waitForTimeout(50);
  assert.equal(await isOpen(), false);
  assert.equal(await phone.locator("cy-side-nav .panel").evaluate((n) => n.inert), false);
});

// Sorting (opt-in per group): the button beside the label, wiggle, drag from anywhere, ✓／✕.
const SORT = `n=>{n.groups=[{items:[{key:"n",label:"公告",href:"#n"}]},{key:"biz",label:"業務模組",sortable:true,items:["甲","乙","丙","丁"].map((label,i)=>({key:"k"+i,label:"模組"+label,href:"#k"+i,icon:["M4 6h16"]}))},{label:"系統",items:[{key:"z",label:"設定",href:"#z"}]}];window.log=[];document.addEventListener("cy-nav-reorder",e=>log.push(e.detail))}`;
for (const width of [1280, 390]) {
  const page = await open(width);
  const nav = page.locator("cy-side-nav"), order = () => page.locator("cy-side-nav .group").nth(1).locator(".item").evaluateAll((all) => all.map((n) => n.dataset.key).join());
  const button = (name) => page.locator("cy-side-nav").getByRole("button", { name, exact: true });
  await nav.evaluate(new Function("return " + SORT)());
  if (width < 820) { await page.locator("cy-nav-toggle button").click(); await page.waitForTimeout(260); }
  const url = page.url(); await page.evaluate(() => { window.log = []; });
  const drag = async (key, rows) => {
    const box = await item(page, key).boundingBox();
    await page.mouse.move(box.x + 60, box.y + box.height / 2); await page.mouse.down();
    await page.mouse.move(box.x + 64, box.y + box.height / 2 + rows * (box.height + 2), { steps: 12 });
  };
  await step(`${width}: only the sortable group has the button; ✕ puts the order back`, async () => {
    assert.equal(await page.locator("cy-side-nav .sort").count(), 1);
    await button("調整業務模組順序").click();
    assert.equal(await item(page, "k1").evaluate((n) => getComputedStyle(n).animationName), "cy-nav-wiggle");
    assert.equal(await page.locator("cy-side-nav .group").first().evaluate((n) => n.inert), true);
    if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/sorting-${width}.png` });
    await drag("k0", 2);
    if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/dragging-${width}.png` });
    await page.mouse.up();
    assert.equal(await order(), "k1,k2,k0,k3");
    await button("取消排序").click();
    assert.equal(await order(), "k0,k1,k2,k3");
    assert.deepEqual(await page.evaluate(() => window.log), []);
  });
  await step(`${width}: drag, ↑ and ✓ report the order once; nothing navigates; items work again afterwards`, async () => {
    await button("調整業務模組順序").click();
    await drag("k3", -5); await page.mouse.up();
    assert.equal(await order(), "k3,k0,k1,k2");
    await item(page, "k2").focus(); await page.keyboard.press("ArrowUp");
    assert.equal(await order(), "k3,k0,k2,k1");
    assert.equal(page.url(), url);
    await button("儲存順序").click();
    assert.deepEqual(await page.evaluate(() => window.log), [{ group: "biz", keys: ["k3", "k0", "k2", "k1"] }]);
    assert.equal(await order(), "k3,k0,k2,k1");
    await item(page, "k2").click();
    assert.match(page.url(), /#k2$/);
  });
  await step(`${width}: Esc ends sorting first`, async () => {
    if (width < 820) await page.locator("cy-nav-toggle button").click();
    await button("調整業務模組順序").click(); await page.keyboard.press("Escape");
    assert.equal(await page.locator("cy-side-nav .sorting").count(), 0);
    if (width < 820) assert.equal(await nav.evaluate((n) => n.open), true);
  });
  await page.close();
}
await browser.close();
server.close();
console.log(failed ? `${failed} failed` : "all passed");
process.exit(failed ? 1 : 0);

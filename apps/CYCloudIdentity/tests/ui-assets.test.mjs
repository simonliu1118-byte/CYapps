import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { worker } from "./authority-fixture.mjs";

const URL_V1 = "https://identity.example.test/ui/account-menu/v1.js";
const sideNav = readFileSync(new URL("../ui/side-nav/v1.js", import.meta.url), "utf8");
const source = readFileSync(new URL("../ui/account-menu/v1.js", import.meta.url), "utf8");
// No DB / env bindings on purpose: the route must work without any authority or credential.
const get = (path = URL_V1, init) => worker.fetch(new Request(path, init), {});

test("generated UI asset is in sync with ui/account-menu/v1.js", () => {
  execFileSync(process.execPath, [new URL("../scripts/build-ui-assets.mjs", import.meta.url).pathname, "--check"]);
});

test("account menu v1 is served publicly with exact cache, CORS and sniffing headers", async () => {
  const response = await get();
  assert.equal(response.status, 200);
  assert.equal(await response.text(), source);
  assert.equal(response.headers.get("content-type"), "text/javascript; charset=utf-8");
  assert.equal(response.headers.get("cache-control"), "public, max-age=300");
  assert.equal(response.headers.get("access-control-allow-origin"), "*");
  assert.equal(response.headers.get("cross-origin-resource-policy"), "cross-origin");
  assert.equal(response.headers.get("x-content-type-options"), "nosniff");
  assert.equal(response.headers.get("set-cookie"), null);
  assert.ok(response.headers.get("etag"));
});

test("account menu route needs no auth, honours conditional GET, HEAD and CORS preflight", async () => {
  const first = await get(URL_V1, { headers: { authorization: "Bearer invalid", cookie: "cyid_session=ignored" } });
  assert.equal(first.status, 200);
  assert.equal(first.headers.get("set-cookie"), null);
  const conditional = await get(URL_V1, { headers: { "if-none-match": first.headers.get("etag") } });
  assert.equal(conditional.status, 304);
  assert.equal(conditional.headers.get("access-control-allow-origin"), "*");
  const head = await get(URL_V1, { method: "HEAD" });
  assert.equal(head.status, 200);
  assert.equal(await head.text(), "");
  const preflight = await get(URL_V1, { method: "OPTIONS", headers: { origin: "https://app.example.test" } });
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get("access-control-allow-origin"), "*");
  const post = await get(URL_V1, { method: "POST" });
  assert.equal(post.status, 405);
});

test("unknown UI paths and unversioned paths are not served", async () => {
  for (const path of ["/ui/account-menu/v2.js", "/ui/account-menu/", "/ui/account-menu/demo.html", "/ui/side-nav/v2.js", "/ui/side-nav/", "/ui/theme-switch/v2.js", "/ui/"]) {
    const response = await get(`https://identity.example.test${path}`);
    assert.equal(response.status, 404, path);
  }
});

test("side nav v1 is served like the account menu: public, conditional, exact source", async () => {
  const url = "https://identity.example.test/ui/side-nav/v1.js";
  const response = await get(url);
  assert.equal(response.status, 200);
  assert.equal(await response.text(), sideNav);
  assert.equal(response.headers.get("content-type"), "text/javascript; charset=utf-8");
  assert.equal(response.headers.get("cache-control"), "public, max-age=300");
  assert.equal(response.headers.get("set-cookie"), null);
  assert.equal((await get(url, { headers: { "if-none-match": response.headers.get("etag") } })).status, 304);
  assert.equal((await get(url, { method: "POST" })).status, 405);
});

test("side nav keeps the brand rule, the event names and the locked accents", () => {
  assert.match(sideNav, /ORG_NAME = "志遠 ChihYuan"/);
  for (const name of ["cy-nav-select", "cy-nav-home", "cy-nav-toggle"]) assert.match(sideNav, new RegExp(`"${name}"`));
  for (const accent of ["rose", "petrol"]) assert.match(sideNav, new RegExp(`accent="${accent}"`));
  assert.doesNotMatch(sideNav, /var\(--cy-/);   // host tokens never reach the component
});

test("component source never touches cookies, storage, network or dynamic code", () => {
  for (const forbidden of [/document\.cookie/, /localStorage/, /sessionStorage/, /\bfetch\s*\(/, /XMLHttpRequest/, /\bWebSocket\b/, /sendBeacon/, /\beval\s*\(/, /new Function/, /innerHTML/, /import\s*\(/]) {
    assert.doesNotMatch(source, forbidden, String(forbidden));
    assert.doesNotMatch(sideNav, forbidden, String(forbidden));
  }
  assert.match(source, /customElements\.define\(TAG/);
  assert.match(source, /"cy-account-select"/);
  assert.match(source, /"cy-account-logout"/);
});

test("theme switch v1 is served the same way and touches only its own preference cookie", async () => {
  const themeSwitch = readFileSync(new URL("../ui/theme-switch/v1.js", import.meta.url), "utf8");
  const response = await get("https://identity.example.test/ui/theme-switch/v1.js");
  assert.equal(response.status, 200);
  assert.equal(await response.text(), themeSwitch);
  assert.equal(response.headers.get("cache-control"), "public, max-age=300");
  assert.equal(response.headers.get("set-cookie"), null);
  assert.match(themeSwitch, /COOKIE_NAME = \/\^\[a-z0-9-\]\+-ui-theme\$\//);
  for (const forbidden of [/localStorage/, /sessionStorage/, /\bfetch\s*\(/, /XMLHttpRequest/, /sendBeacon/, /\beval\s*\(/, /innerHTML/, /import\s*\(/, /var\(--cy-/]) assert.doesNotMatch(themeSwitch, forbidden, String(forbidden));
  assert.match(source, /cy-theme-switch\[slot="appearance"\]/);   // the account menu places it beside the button on desktop
});

test("side nav sorting is opt-in per group and only reports the order to the host", () => {
  assert.match(sideNav, /CY_SIDE_NAV_VERSION = "1\.1\.0"/);
  assert.match(sideNav, /sortable: group\?\.sortable === true/);
  assert.match(sideNav, /_emit\("cy-nav-reorder", \{ group: key, keys \}\)/);
  assert.match(sideNav, /prefers-reduced-motion: reduce\)[^\n]*\.group\.sorting \.item \{ animation: none; \}/);
  assert.doesNotMatch(sideNav, /localStorage|sessionStorage|fetch\(/);
});

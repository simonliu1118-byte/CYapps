import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";
import worker from "../dist/index.js";

const TOKEN = "opaque-provider-token-0123456789abcdef";
const PASSWORD = "secret-pass";
const principal = {
  workspaceId: "ws_secret_internal", employeeId: "emp_internal", employeeNo: "0007", displayName: "王小明",
  workspaceRole: "USER", isIdentityAdmin: false, emailVerified: true, isWorkspaceSuperAdmin: false,
  credentialVersion: 1, employeeRevision: 2,
};
const asRole = (role, extra = {}) => ({ ...principal, workspaceRole: role, isWorkspaceSuperAdmin: role === "SUPER_ADMIN", ...extra });

// Fake CY ID Service Binding: records calls and answers with the given handler.
function setup(handler, extraEnv = {}) {
  const calls = [];
  const env = {
    IDENTITY_WORKSPACE_ID: "ws_example_workspace", IDENTITY_APPLICATION_ID: "cyenvelope", ...extraEnv,
    IDENTITY: { fetch: async (request) => {
      const body = request.method === "POST" && request.headers.get("content-type")?.includes("json") ? await request.clone().json() : null;
      calls.push({ path: new URL(request.url).pathname, headers: Object.fromEntries(request.headers), body });
      return handler(request, calls.at(-1));
    } },
  };
  return { env, calls };
}
const json = (status, body, headers = {}) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });
const call = (env, method, path, { body, token } = {}) => worker.fetch(new Request("https://env.example" + path, {
  method, headers: { ...(body ? { "content-type": "application/json" } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}) },
  body: body ? JSON.stringify(body) : undefined,
}), env);
const signIn = (env, password = PASSWORD) => call(env, "POST", "/v1/auth/login", { body: { employeeNo: "0007", password } });
const okLogin = (p = principal) => () => json(200, { principal: p, session: { token: TOKEN, expiresAt: "2026-12-22T00:00:00Z" } });

test("login forwards workspace and application, returns a trimmed principal and the session", async () => {
  const { env, calls } = setup(okLogin());
  const response = await call(env, "POST", "/v1/auth/login", { body: { employeeNo: " 0007 ", password: PASSWORD } });
  assert.equal(response.status, 200);
  const data = await response.json();
  assert.equal(data.ok, true);
  assert.deepEqual(data.session, { token: TOKEN, expiresAt: "2026-12-22T00:00:00Z" });
  assert.equal(data.principal.displayName, "王小明");
  assert.equal(data.principal.canAdminister, false);
  // Internal identifiers never reach the desktop program.
  assert.equal(JSON.stringify(data).includes("ws_secret_internal"), false);
  assert.equal(JSON.stringify(data).includes("emp_internal"), false);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.equal(response.headers.get("referrer-policy"), "no-referrer");
  assert.deepEqual(calls[0].body, { workspaceId: "ws_example_workspace", applicationId: "CYENVELOPE", employeeNo: "0007", password: PASSWORD });
  assert.equal(calls[0].path, "/v1/identity/login");
});

test("roles project directly: SUPER_ADMIN and ADMIN may administer, USER may not", async () => {
  for (const [role, administer, isSuper] of [["SUPER_ADMIN", true, true], ["ADMIN", true, false], ["USER", false, false]]) {
    const { env } = setup(okLogin(asRole(role)));
    const data = await (await signIn(env)).json();
    assert.equal(data.principal.workspaceRole, role);
    assert.equal(data.principal.canAdminister, administer, role);
    assert.equal(data.principal.isSuperAdmin, isSuper, role);
  }
  const { env } = setup(okLogin(asRole("ADMIN", { isIdentityAdmin: true })));
  const data = await (await signIn(env)).json();
  assert.equal(data.principal.workspaceRole, "ADMIN", "Identity Admin is a capability, not a role");
  assert.equal(data.principal.isIdentityAdmin, true);
});

test("an inconsistent or incomplete provider principal is refused (fail closed)", async () => {
  const broken = [
    asRole("USER", { isWorkspaceSuperAdmin: true }),
    asRole("SUPER_ADMIN", { isWorkspaceSuperAdmin: false }),
    asRole("USER", { isIdentityAdmin: true }),
    asRole("SUPER_ADMIN", { isIdentityAdmin: true }),
    { ...principal, employeeId: undefined },
    { ...principal, workspaceId: undefined },
    { ...principal, employeeNo: "7" },
    { ...principal, credentialVersion: 0 },
    { ...principal, employeeRevision: "2" },
    { ...principal, emailVerified: undefined },
    { ...principal, workspaceRole: "USER_ADMIN" },
  ];
  for (const p of broken) {
    const { env } = setup(okLogin(p));
    const response = await signIn(env);
    assert.equal(response.status, 502, JSON.stringify(p));
    assert.equal((await response.json()).error.code, "IDENTITY_UNAVAILABLE");
  }
  const { env } = setup(() => json(200, { principal, session: { token: "short", expiresAt: "x" } }));
  assert.equal((await signIn(env)).status, 502);
});

test("login input uses the shared 8-16 character password boundary and is checked before CY ID", async () => {
  const { env, calls } = setup(() => json(200, {}));
  for (const body of [{}, { employeeNo: "7", password: PASSWORD }, { employeeNo: "0007" }, { employeeNo: "0007", password: "1234567" },
    { employeeNo: "0007", password: "x".repeat(17) }, { employeeNo: "0007", password: 12345678 }]) {
    const response = await call(env, "POST", "/v1/auth/login", { body });
    assert.equal(response.status, 400, JSON.stringify(body));
    assert.equal((await response.json()).error.code, "INVALID_LOGIN_REQUEST");
  }
  const bad = await worker.fetch(new Request("https://env.example/v1/auth/login", { method: "POST", body: "not json" }), env);
  assert.equal(bad.status, 400);
  const big = await call(env, "POST", "/v1/auth/login", { body: { employeeNo: "0007", password: PASSWORD, pad: "y".repeat(5000) } });
  assert.equal(big.status, 400);
  assert.equal(calls.length, 0);
  // Unicode characters count as one each: 8 Chinese characters are a valid length.
  const { env: unicode, calls: seen } = setup(okLogin());
  assert.equal((await signIn(unicode, "志遠企業管理系統")).status, 200);
  assert.equal(seen.length, 1);
});

test("CY ID refusals map to the standard's stable classes without provider messages", async () => {
  const cases = [
    [401, { error: { code: "AUTHENTICATION_FAILED", message: "provider text" } }, 401, "LOGIN_FAILED"],
    [403, { error: { code: "APPLICATION_ACCESS_DENIED" } }, 403, "ACCESS_DENIED"],
    [400, { error: { code: "INVALID_LOGIN_REQUEST" } }, 400, "INVALID_LOGIN_REQUEST"],
    [503, { error: { code: "AUTH_RATE_LIMITER_UNAVAILABLE" } }, 503, "IDENTITY_UNAVAILABLE"],
    [500, {}, 503, "IDENTITY_UNAVAILABLE"],
    [418, {}, 503, "IDENTITY_UNAVAILABLE"],
  ];
  for (const [status, body, expectStatus, expectCode] of cases) {
    const { env } = setup(() => json(status, body));
    const response = await signIn(env);
    assert.equal(response.status, expectStatus, String(status));
    const data = await response.json();
    assert.equal(data.error.code, expectCode);
    assert.equal(JSON.stringify(data).includes("provider text"), false);
  }
});

test("rate limiting is LOGIN_RATE_LIMITED and keeps Retry-After", async () => {
  const { env } = setup(() => json(429, { error: { code: "AUTH_RATE_LIMITED" } }, { "retry-after": "30" }));
  const response = await signIn(env);
  assert.equal(response.status, 429);
  assert.equal(response.headers.get("retry-after"), "30");
  assert.equal((await response.json()).error.code, "LOGIN_RATE_LIMITED");
});

test("a first-login password is rejected and the ticket never becomes a session", async () => {
  const { env } = setup(() => json(200, { ok: true, passwordChangeRequired: true, firstLogin: { token: "secret-ticket-0123456789" } }));
  const response = await signIn(env);
  assert.equal(response.status, 403);
  const data = await response.json();
  assert.equal(data.error.code, "FIRST_LOGIN_REQUIRED");
  assert.equal(JSON.stringify(data).includes("secret-ticket"), false);
});

test("malformed or unreachable CY ID answers fail closed", async () => {
  const { env: down } = setup(() => { throw new Error("binding down"); });
  const response = await signIn(down);
  assert.equal(response.status, 503);
  assert.equal((await response.json()).error.code, "IDENTITY_UNAVAILABLE");
});

test("missing configuration is reported, not guessed", async () => {
  const { env } = setup(() => json(200, {}));
  for (const broken of [{ ...env, IDENTITY_WORKSPACE_ID: "" }, { ...env, IDENTITY_APPLICATION_ID: "x" }, { ...env, IDENTITY: undefined }]) {
    const response = await signIn(broken);
    assert.equal(response.status, 503);
    assert.equal((await response.json()).error.code, "IDENTITY_UNAVAILABLE");
    assert.equal((await (await call(broken, "GET", "/v1/health")).json()).identityConfigured, false);
  }
});

test("session resolves through CY ID with the application header and returns server time", async () => {
  const { env, calls } = setup(() => json(200, { principal: asRole("ADMIN"), session: { expiresAt: "2026-12-22T00:00:00Z" } }));
  const response = await call(env, "GET", "/v1/session", { token: TOKEN });
  assert.equal(response.status, 200);
  const data = await response.json();
  assert.equal(data.principal.workspaceRole, "ADMIN");
  assert.equal(data.principal.canAdminister, true);
  assert.equal(data.session.expiresAt, "2026-12-22T00:00:00Z");
  assert.match(data.serverTime, /^\d{4}-\d\d-\d\dT/);
  assert.equal(calls[0].path, "/v1/identity/session/resolve");
  assert.equal(calls[0].headers["authorization"], `Bearer ${TOKEN}`);
  assert.equal(calls[0].headers["x-identity-application"], "CYENVELOPE");
});

test("no token is AUTH_REQUIRED and never reaches CY ID", async () => {
  const { env, calls } = setup(() => json(200, {}));
  for (const token of [undefined, "short", "with space " + "x".repeat(20)]) {
    const response = await call(env, "GET", "/v1/session", { token });
    assert.equal(response.status, 401);
    assert.equal((await response.json()).error.code, "AUTH_REQUIRED");
  }
  assert.equal(calls.length, 0);
});

test("a revoked or expired session is AUTH_INVALID; an outage is IDENTITY_UNAVAILABLE", async () => {
  const { env: rejected } = setup(() => json(401, { error: { code: "SESSION_INVALID" } }));
  const invalid = await call(rejected, "GET", "/v1/session", { token: TOKEN });
  assert.equal(invalid.status, 401);
  assert.equal((await invalid.json()).error.code, "AUTH_INVALID");
  const { env: down } = setup(() => { throw new Error("down"); });
  const outage = await call(down, "GET", "/v1/session", { token: TOKEN });
  assert.equal(outage.status, 503);
  assert.equal((await outage.json()).error.code, "IDENTITY_UNAVAILABLE");
  const { env: odd } = setup(() => json(200, { principal: asRole("USER", { isWorkspaceSuperAdmin: true }), session: { expiresAt: "2026-12-22T00:00:00Z" } }));
  assert.equal((await call(odd, "GET", "/v1/session", { token: TOKEN })).status, 502);
});

test("logout revokes through CY ID, and is harmless without a token", async () => {
  const { env, calls } = setup(() => json(200, { loggedOut: true }));
  const response = await call(env, "POST", "/v1/auth/logout", { token: TOKEN });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).loggedOut, true);
  assert.equal(calls[0].path, "/v1/identity/logout");
  assert.equal(calls[0].headers["authorization"], `Bearer ${TOKEN}`);
  assert.equal(calls[0].headers["x-identity-application"], "CYENVELOPE");
  const none = await call(env, "POST", "/v1/auth/logout");
  assert.equal(none.status, 200);
  assert.equal(calls.length, 1);
  const { env: down } = setup(() => { throw new Error("down"); });
  assert.equal((await call(down, "POST", "/v1/auth/logout", { token: TOKEN })).status, 503);
});

test("health says whether CY ID is configured and gives only an https account portal", async () => {
  const { env } = setup(() => json(200, {}), { ACCOUNT_PORTAL_URL: "https://admin.example.com/" });
  const data = await (await call(env, "GET", "/v1/health")).json();
  assert.equal(data.service, "cyenvelope-cloud");
  assert.equal(data.identityConfigured, true);
  assert.equal(data.accountPortalUrl, "https://admin.example.com");
  assert.equal(JSON.stringify(data).includes("ws_example_workspace"), false);
  for (const portal of ["http://admin.example.com", "javascript:alert(1)", "https://u:p@admin.example.com", ""]) {
    const { env: other } = setup(() => json(200, {}), { ACCOUNT_PORTAL_URL: portal });
    assert.equal((await (await call(other, "GET", "/v1/health")).json()).accountPortalUrl, null, portal);
  }
});

test("routing: unknown path and wrong method", async () => {
  const { env } = setup(() => json(200, {}));
  assert.equal((await call(env, "GET", "/v1/nothing")).status, 404);
  const wrong = await call(env, "GET", "/v1/auth/login");
  assert.equal(wrong.status, 405);
  assert.equal(wrong.headers.get("allow"), "POST");
  assert.ok(wrong.headers.get("x-request-id"));
});

test("the declared CYID consumer version is inside the provider's supported window", () => {
  const marker = new URL("../../CYID_CONSUMER_VERSION", import.meta.url);
  if (!existsSync(marker)) return; // declared together with PROJECT_RULES adoption
  const parse = (text) => text.trim().split(".").map(Number);
  const cmp = (a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
  const declared = parse(readFileSync(marker, "utf8"));
  const root = new URL("../../../CYCloudIdentity/", import.meta.url);
  const current = parse(readFileSync(new URL("CONSUMER_CONTRACT_VERSION", root), "utf8"));
  const minimum = parse(readFileSync(new URL("CONSUMER_MIN_COMPATIBLE_VERSION", root), "utf8"));
  assert.ok(cmp(declared, minimum) >= 0 && cmp(declared, current) <= 0, `declared ${declared.join(".")} outside ${minimum.join(".")}..${current.join(".")}`);
});

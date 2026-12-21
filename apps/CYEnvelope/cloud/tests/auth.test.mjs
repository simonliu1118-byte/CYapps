import assert from "node:assert/strict";
import test from "node:test";
import worker from "../dist/index.js";

const TOKEN = "cyid_" + "a".repeat(64);
const principal = {
  workspaceId: "ws_secret_internal", employeeId: "emp_internal", employeeNo: "0007", displayName: "王小明",
  workspaceRole: "USER", isIdentityAdmin: false, emailVerified: true, isWorkspaceSuperAdmin: false,
  credentialVersion: 1, employeeRevision: 2, groupKeys: ["x"], applicationRoleKey: "USER",
};

// Fake CY ID Service Binding: records calls and answers with the given handler.
function setup(handler) {
  const calls = [];
  const env = {
    CYID_WORKSPACE_ID: "ws_example_workspace", CYID_APPLICATION_ID: "cyenvelope",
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

test("login forwards workspace and application, returns a trimmed principal and the session", async () => {
  const { env, calls } = setup(() => json(200, { principal, session: { token: TOKEN, expiresAt: "2026-12-22T00:00:00Z" } }));
  const response = await call(env, "POST", "/v1/auth/login", { body: { employeeNo: " 0007 ", password: "secret-pass" } });
  assert.equal(response.status, 200);
  const data = await response.json();
  assert.equal(data.ok, true);
  assert.deepEqual(data.session, { token: TOKEN, expiresAt: "2026-12-22T00:00:00Z" });
  assert.equal(data.principal.displayName, "王小明");
  assert.equal(data.principal.canAdminister, false);
  // Internal identifiers and legacy compatibility fields never reach the desktop program.
  assert.equal(JSON.stringify(data).includes("ws_secret_internal"), false);
  assert.equal(JSON.stringify(data).includes("emp_internal"), false);
  assert.equal("groupKeys" in data.principal, false);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.deepEqual(calls[0].body, { workspaceId: "ws_example_workspace", applicationId: "CYENVELOPE", employeeNo: "0007", password: "secret-pass" });
  assert.equal(calls[0].path, "/v1/identity/login");
});

test("ADMIN and SUPER_ADMIN may administer, USER may not", async () => {
  for (const [role, administer, isSuper] of [["SUPER_ADMIN", true, true], ["ADMIN", true, false], ["USER", false, false]]) {
    const { env } = setup(() => json(200, { principal: { ...principal, workspaceRole: role }, session: { token: TOKEN, expiresAt: "x" } }));
    const data = await (await call(env, "POST", "/v1/auth/login", { body: { employeeNo: "0007", password: "p" } })).json();
    assert.equal(data.principal.canAdminister, administer, role);
    assert.equal(data.principal.isSuperAdmin, isSuper, role);
  }
});

test("login input is validated before CY ID is called", async () => {
  const { env, calls } = setup(() => json(200, {}));
  for (const body of [{}, { employeeNo: "7", password: "x" }, { employeeNo: "0007" }, { employeeNo: "0007", password: "" }, { employeeNo: "0007", password: "x".repeat(201) }]) {
    const response = await call(env, "POST", "/v1/auth/login", { body });
    assert.equal(response.status, 400);
    assert.equal((await response.json()).error.code, "INVALID_LOGIN_REQUEST");
  }
  const bad = await worker.fetch(new Request("https://env.example/v1/auth/login", { method: "POST", body: "not json" }), env);
  assert.equal(bad.status, 400);
  const big = await call(env, "POST", "/v1/auth/login", { body: { employeeNo: "0007", password: "x", pad: "y".repeat(5000) } });
  assert.equal(big.status, 400);
  assert.equal(calls.length, 0);
});

test("CY ID refusals map to stable codes without provider messages", async () => {
  const cases = [
    [401, { error: { code: "AUTHENTICATION_FAILED", message: "provider text" } }, 401, "LOGIN_FAILED"],
    [403, { error: { code: "APPLICATION_ACCESS_DENIED" } }, 403, "ACCESS_DENIED"],
    [400, { error: { code: "INVALID_LOGIN_REQUEST" } }, 400, "INVALID_LOGIN_REQUEST"],
    [503, { error: { code: "AUTH_RATE_LIMITER_UNAVAILABLE" } }, 503, "IDENTITY_UNAVAILABLE"],
    [500, {}, 503, "IDENTITY_UNAVAILABLE"],
    [418, {}, 502, "IDENTITY_INVALID_RESPONSE"],
  ];
  for (const [status, body, expectStatus, expectCode] of cases) {
    const { env } = setup(() => json(status, body));
    const response = await call(env, "POST", "/v1/auth/login", { body: { employeeNo: "0007", password: "p" } });
    assert.equal(response.status, expectStatus, String(status));
    const data = await response.json();
    assert.equal(data.error.code, expectCode);
    assert.equal(JSON.stringify(data).includes("provider text"), false);
  }
});

test("rate limiting keeps Retry-After", async () => {
  const { env } = setup(() => json(429, { error: { code: "RATE_LIMITED" } }, { "retry-after": "30" }));
  const response = await call(env, "POST", "/v1/auth/login", { body: { employeeNo: "0007", password: "p" } });
  assert.equal(response.status, 429);
  assert.equal(response.headers.get("retry-after"), "30");
  assert.equal((await response.json()).error.code, "RATE_LIMITED");
});

test("an initial password is reported as first-login required and never as a session", async () => {
  const { env } = setup(() => json(200, { ok: true, passwordChangeRequired: true, firstLogin: { token: "secret-ticket" } }));
  const response = await call(env, "POST", "/v1/auth/login", { body: { employeeNo: "0007", password: "p" } });
  assert.equal(response.status, 403);
  const data = await response.json();
  assert.equal(data.error.code, "FIRST_LOGIN_REQUIRED");
  assert.equal(JSON.stringify(data).includes("secret-ticket"), false);
});

test("malformed or unreachable CY ID answers fail closed", async () => {
  const { env: garbled } = setup(() => json(200, { principal: { workspaceRole: "ROOT" }, session: {} }));
  assert.equal((await call(garbled, "POST", "/v1/auth/login", { body: { employeeNo: "0007", password: "p" } })).status, 502);
  const { env: down } = setup(() => { throw new Error("binding down"); });
  const response = await call(down, "POST", "/v1/auth/login", { body: { employeeNo: "0007", password: "p" } });
  assert.equal(response.status, 503);
  assert.equal((await response.json()).error.code, "IDENTITY_UNAVAILABLE");
});

test("missing configuration is reported, not guessed", async () => {
  const { env } = setup(() => json(200, {}));
  for (const broken of [{ ...env, CYID_WORKSPACE_ID: "" }, { ...env, CYID_APPLICATION_ID: "x" }, { ...env, IDENTITY: undefined }]) {
    const response = await call(broken, "POST", "/v1/auth/login", { body: { employeeNo: "0007", password: "p" } });
    assert.equal(response.status, 503);
    assert.equal((await response.json()).error.code, "IDENTITY_NOT_CONFIGURED");
  }
});

test("session resolves through CY ID with the application header and returns server time", async () => {
  const { env, calls } = setup(() => json(200, { principal: { ...principal, workspaceRole: "ADMIN" }, session: { expiresAt: "2026-12-22T00:00:00Z" } }));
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

test("session without a well-formed token never reaches CY ID", async () => {
  const { env, calls } = setup(() => json(200, {}));
  for (const token of [undefined, "short", "cyid_" + "z".repeat(64)]) {
    const response = await call(env, "GET", "/v1/session", { token });
    assert.equal(response.status, 401);
    assert.equal((await response.json()).error.code, "SESSION_INVALID");
  }
  assert.equal(calls.length, 0);
});

test("a revoked or expired session is SESSION_INVALID; an outage is not", async () => {
  const { env: rejected } = setup(() => json(401, { error: { code: "SESSION_INVALID" } }));
  const invalid = await call(rejected, "GET", "/v1/session", { token: TOKEN });
  assert.equal(invalid.status, 401);
  assert.equal((await invalid.json()).error.code, "SESSION_INVALID");
  const { env: down } = setup(() => { throw new Error("down"); });
  const outage = await call(down, "GET", "/v1/session", { token: TOKEN });
  assert.equal(outage.status, 503);
  assert.equal((await outage.json()).error.code, "IDENTITY_UNAVAILABLE");
});

test("logout revokes through CY ID, and is harmless without a token", async () => {
  const { env, calls } = setup(() => json(200, { loggedOut: true }));
  const response = await call(env, "POST", "/v1/auth/logout", { token: TOKEN });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).loggedOut, true);
  assert.equal(calls[0].path, "/v1/identity/logout");
  assert.equal(calls[0].headers["x-identity-application"], "CYENVELOPE");
  const none = await call(env, "POST", "/v1/auth/logout");
  assert.equal(none.status, 200);
  assert.equal(calls.length, 1);
  const { env: down } = setup(() => { throw new Error("down"); });
  assert.equal((await call(down, "POST", "/v1/auth/logout", { token: TOKEN })).status, 503);
});

test("routing: health, unknown path and wrong method", async () => {
  const { env } = setup(() => json(200, {}));
  assert.equal((await call(env, "GET", "/v1/health")).status, 200);
  assert.equal((await call(env, "GET", "/v1/nothing")).status, 404);
  const wrong = await call(env, "GET", "/v1/auth/login");
  assert.equal(wrong.status, 405);
  assert.equal(wrong.headers.get("allow"), "POST");
  assert.ok(wrong.headers.get("x-request-id"));
});

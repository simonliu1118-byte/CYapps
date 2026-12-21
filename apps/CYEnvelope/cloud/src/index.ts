// CYEnvelope cloud Worker, login slice.
//
// The desktop program cannot call CY ID directly (CY ID only accepts private Service Binding
// calls), so this Worker is the only CY ID consumer. It keeps no state: the opaque CY ID session
// token lives in the desktop program, and every protected request is re-resolved against CY ID.
// Passwords and tokens are passed through and are never logged or stored here.

export interface Env {
  IDENTITY: Fetcher;
  CYID_WORKSPACE_ID: string;
  CYID_APPLICATION_ID: string;
  APP_ENV?: string;
}

type Role = "SUPER_ADMIN" | "ADMIN" | "USER";

interface Principal {
  employeeNo: string;
  displayName: string;
  workspaceRole: Role;
  isIdentityAdmin: boolean;
  emailVerified: boolean;
  // SUPER_ADMIN and ADMIN share the CYEnvelope administration rights (review, edit database and formats).
  canAdminister: boolean;
  isSuperAdmin: boolean;
}

const MAX_BODY_BYTES = 4096;
const IDENTITY_ORIGIN = "https://identity.internal";

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const requestId = crypto.randomUUID();
    try {
      return await route(request, env, requestId);
    } catch {
      return fail(requestId, 500, "INTERNAL_ERROR", "Unexpected error.");
    }
  },
} satisfies ExportedHandler<Env>;

async function route(request: Request, env: Env, requestId: string): Promise<Response> {
  const { pathname } = new URL(request.url);
  const routes: Record<string, { method: string; run: () => Promise<Response> }> = {
    "/v1/health": { method: "GET", run: async () => ok(requestId, { service: "cyenvelope-cloud" }) },
    "/v1/auth/login": { method: "POST", run: () => login(request, env, requestId) },
    "/v1/auth/logout": { method: "POST", run: () => logout(request, env, requestId) },
    "/v1/session": { method: "GET", run: () => session(request, env, requestId) },
  };
  const entry = routes[pathname];
  if (!entry) return fail(requestId, 404, "NOT_FOUND", "Unknown endpoint.");
  if (request.method !== entry.method) {
    return fail(requestId, 405, "METHOD_NOT_ALLOWED", "Method not allowed.", { Allow: entry.method });
  }
  return entry.run();
}

function configured(env: Env): { workspaceId: string; applicationId: string } | null {
  const workspaceId = (env.CYID_WORKSPACE_ID ?? "").trim();
  // CY ID compares application ids upper-cased; send exactly that form.
  const applicationId = (env.CYID_APPLICATION_ID ?? "").trim().toUpperCase();
  if (!env.IDENTITY || typeof env.IDENTITY.fetch !== "function") return null;
  if (workspaceId.length < 5 || !/^[A-Z0-9_-]{2,64}$/.test(applicationId)) return null;
  return { workspaceId, applicationId };
}

async function login(request: Request, env: Env, requestId: string): Promise<Response> {
  const config = configured(env);
  if (!config) return fail(requestId, 503, "IDENTITY_NOT_CONFIGURED", "Identity service is not configured.");

  const body = await readJson(request);
  const employeeNo = typeof body?.employeeNo === "string" ? body.employeeNo.trim() : "";
  const password = typeof body?.password === "string" ? body.password : "";
  if (!/^\d{4}$/.test(employeeNo) || password.length < 1 || password.length > 200) {
    return fail(requestId, 400, "INVALID_LOGIN_REQUEST", "Employee number or password is invalid.");
  }

  const reply = await callIdentity(env, "/v1/identity/login", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      workspaceId: config.workspaceId,
      applicationId: config.applicationId,
      employeeNo,
      password,
    }),
  });
  if (!reply) return fail(requestId, 503, "IDENTITY_UNAVAILABLE", "Identity service is unavailable.");

  if (reply.status === 200) {
    if (reply.json?.passwordChangeRequired === true) {
      return fail(requestId, 403, "FIRST_LOGIN_REQUIRED", "Complete first-time setup in CY Web before using CYEnvelope.");
    }
    const principal = toPrincipal(reply.json?.principal);
    const token = reply.json?.session?.token;
    const expiresAt = reply.json?.session?.expiresAt;
    if (!principal || typeof token !== "string" || typeof expiresAt !== "string") {
      return fail(requestId, 502, "IDENTITY_INVALID_RESPONSE", "Identity service returned an invalid response.");
    }
    return ok(requestId, { principal, session: { token, expiresAt }, serverTime: new Date().toISOString() });
  }
  return identityFailure(requestId, reply, "login");
}

async function session(request: Request, env: Env, requestId: string): Promise<Response> {
  const config = configured(env);
  if (!config) return fail(requestId, 503, "IDENTITY_NOT_CONFIGURED", "Identity service is not configured.");
  const token = bearer(request);
  if (!token) return fail(requestId, 401, "SESSION_INVALID", "Session is missing or invalid.");

  const reply = await callIdentity(env, "/v1/identity/session/resolve", {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "x-identity-application": config.applicationId },
  });
  if (!reply) return fail(requestId, 503, "IDENTITY_UNAVAILABLE", "Identity service is unavailable.");

  if (reply.status === 200) {
    const principal = toPrincipal(reply.json?.principal);
    const expiresAt = reply.json?.session?.expiresAt;
    if (!principal || typeof expiresAt !== "string") {
      return fail(requestId, 502, "IDENTITY_INVALID_RESPONSE", "Identity service returned an invalid response.");
    }
    return ok(requestId, { principal, session: { expiresAt }, serverTime: new Date().toISOString() });
  }
  return identityFailure(requestId, reply, "session");
}

async function logout(request: Request, env: Env, requestId: string): Promise<Response> {
  const config = configured(env);
  if (!config) return fail(requestId, 503, "IDENTITY_NOT_CONFIGURED", "Identity service is not configured.");
  const token = bearer(request);
  if (!token) return ok(requestId, { loggedOut: true });

  const reply = await callIdentity(env, "/v1/identity/logout", {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "x-identity-application": config.applicationId },
  });
  if (!reply || reply.status !== 200) {
    return fail(requestId, 503, "IDENTITY_UNAVAILABLE", "Identity service is unavailable.");
  }
  return ok(requestId, { loggedOut: true });
}

// Maps a CY ID refusal to a stable code. Provider messages are never passed on.
function identityFailure(requestId: string, reply: IdentityReply, kind: "login" | "session"): Response {
  const code = typeof reply.json?.error?.code === "string" ? reply.json.error.code : "";
  switch (reply.status) {
    case 400:
      return fail(requestId, 400, "INVALID_LOGIN_REQUEST", "Employee number or password is invalid.");
    case 401:
      return kind === "login"
        ? fail(requestId, 401, "LOGIN_FAILED", "Employee number or password is incorrect.")
        : fail(requestId, 401, "SESSION_INVALID", "Session is missing or no longer authorized.");
    case 403:
      return fail(requestId, 403, "ACCESS_DENIED", "This account may not use CYEnvelope.");
    case 429: {
      const retry = reply.retryAfter ? { "Retry-After": reply.retryAfter } : undefined;
      return fail(requestId, 429, "RATE_LIMITED", "Too many attempts. Try again later.", retry);
    }
    default:
      return code === "AUTH_RATE_LIMITER_UNAVAILABLE" || reply.status >= 500
        ? fail(requestId, 503, "IDENTITY_UNAVAILABLE", "Identity service is unavailable.")
        : fail(requestId, 502, "IDENTITY_INVALID_RESPONSE", "Identity service returned an invalid response.");
  }
}

interface IdentityReply {
  status: number;
  retryAfter: string | null;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  json: any;
}

async function callIdentity(env: Env, path: string, init: RequestInit): Promise<IdentityReply | null> {
  try {
    const response = await env.IDENTITY.fetch(new Request(IDENTITY_ORIGIN + path, init));
    const json = await response.json().catch(() => null);
    return { status: response.status, retryAfter: response.headers.get("retry-after"), json };
  } catch {
    return null;
  }
}

function toPrincipal(value: unknown): Principal | null {
  if (!value || typeof value !== "object") return null;
  const source = value as Record<string, unknown>;
  const role = source.workspaceRole;
  if (role !== "SUPER_ADMIN" && role !== "ADMIN" && role !== "USER") return null;
  if (typeof source.employeeNo !== "string" || typeof source.displayName !== "string") return null;
  return {
    employeeNo: source.employeeNo,
    displayName: source.displayName,
    workspaceRole: role,
    isIdentityAdmin: source.isIdentityAdmin === true,
    emailVerified: source.emailVerified === true,
    canAdminister: role === "SUPER_ADMIN" || role === "ADMIN",
    isSuperAdmin: role === "SUPER_ADMIN",
  };
}

function bearer(request: Request): string | null {
  const match = /^Bearer\s+(\S+)$/i.exec(request.headers.get("authorization")?.trim() ?? "");
  return match && /^cyid_[0-9a-f]{64}$/.test(match[1]) ? match[1] : null;
}

async function readJson(request: Request): Promise<Record<string, unknown> | null> {
  const text = await request.text();
  if (text.length === 0 || new TextEncoder().encode(text).length > MAX_BODY_BYTES) return null;
  try {
    const parsed: unknown = JSON.parse(text);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function respond(requestId: string, status: number, payload: unknown, extra?: Record<string, string>): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
      "x-request-id": requestId,
      ...extra,
    },
  });
}

function ok(requestId: string, data: Record<string, unknown>): Response {
  return respond(requestId, 200, { ok: true, ...data });
}

function fail(requestId: string, status: number, code: string, message: string, extra?: Record<string, string>): Response {
  return respond(requestId, status, { ok: false, error: { code, message } }, extra);
}

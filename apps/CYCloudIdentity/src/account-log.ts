import { json } from "./http";
import { isCoreAccountApplication } from "./role-access";
import { requireWorkspaceSuperAdmin } from "./admin-auth";
import type { Env, JsonValue } from "./types";

/** What happened to an account, by the action a reader filters on. */
const ACTIONS: Readonly<Record<string, readonly string[]>> = {
  created: ["employee_created_pending_activation"],
  updated: ["employee_updated", "employee_email_recovery_forced"],
  status: ["employee_status_updated"],
  deleted: ["employee_pending_activation_deleted"],
  application_access: ["employee_application_access_updated"],
  identity_admin: ["employee_identity_admin_updated"],
  super_admin: ["workspace_super_admin_transferred"],
};
const ACCOUNT_EVENTS = Object.values(ACTIONS).flat();
/** Only these detail keys leave CYID; anything else stays internal. */
const DETAIL_KEYS = ["changes", "emailChanged", "enabled", "previousEnabled", "roleKey"];
const PARAMETERS = ["scope", "actions", "from", "to", "q", "cursor", "limit"];

interface AccountLogRow {
  event_id: string;
  event_type: string;
  detail_json: string | null;
  created_at: string;
  actor_employee_no: string | null;
  actor_name: string | null;
  target_employee_no: string | null;
  target_name: string | null;
  application_id: string | null;
  display_name: string | null;
  display_name_zh: string | null;
}

function instant(value: string | null): string | null | undefined {
  if (!value) return null;
  const time = /^\d{4}-\d{2}-\d{2}T/.test(value) ? new Date(value) : null;
  return time && Number.isFinite(time.getTime()) ? time.toISOString() : undefined;
}

function publicDetail(text: string | null): Record<string, JsonValue> {
  if (!text) return {};
  try {
    const value = JSON.parse(text) as Record<string, JsonValue> | null;
    if (!value || typeof value !== "object" || Array.isArray(value)) return {};
    return Object.fromEntries(DETAIL_KEYS.filter(key => value[key] !== undefined).map(key => [key, value[key]]));
  } catch {
    return {};
  }
}

const person = (employeeNo: string | null, displayName: string | null) =>
  employeeNo || displayName ? { employeeNo, displayName } : null;

/** GET /v1/admin/identity/account-log — newest first, core portal Super Admin only, read-only. */
export async function handleAccountLog(request: Request, env: Env, requestId: string): Promise<Response> {
  const coreApplicationId = request.headers.get("x-identity-application")?.trim().toUpperCase() ?? "";
  const actor = isCoreAccountApplication(env, coreApplicationId)
    ? await requireWorkspaceSuperAdmin(request, env) : null;
  if (!actor) {
    return json(env, requestId, 403, {
      error: { code: "CORE_SUPER_ADMIN_REQUIRED", message: "Current Workspace Super Admin authority through the core account application is required." },
    });
  }

  const query = new URL(request.url).searchParams;
  const scope = query.get("scope") || "account";
  const actions = (query.get("actions") ?? "").split(",").filter(Boolean);
  const from = instant(query.get("from")), to = instant(query.get("to"));
  const q = (query.get("q") ?? "").trim();
  const limit = Number(query.get("limit") || "50");
  const cursor = query.get("cursor") || null;
  const mark = cursor ? /^(\d{4}-\d{2}-\d{2}T[\d:.]+Z)~(audit_[A-Za-z0-9_-]{1,80})$/.exec(cursor) : null;
  if ([...query.keys()].some(key => !PARAMETERS.includes(key))
      || !["account", "all"].includes(scope)
      || actions.some(action => !Object.prototype.hasOwnProperty.call(ACTIONS, action))
      || from === undefined || to === undefined || [...q].length > 100
      || !Number.isInteger(limit) || limit < 1 || limit > 100
      || (cursor && !mark)) {
    return json(env, requestId, 400, {
      error: { code: "INVALID_ACCOUNT_LOG_QUERY", message: "Account log query is invalid." },
    });
  }

  // The NOT IN term is what lets SQLite use idx_identity_audit_account_log.
  const where = ["e.workspace_id = ?", "e.event_type NOT IN ('sso_handoff_issued', 'sso_handoff_redeemed')"];
  const values: (string | number)[] = [actor.workspaceId];
  const types = actions.length ? actions.flatMap(action => ACTIONS[action]) : scope === "account" ? ACCOUNT_EVENTS : [];
  if (types.length) { where.push(`e.event_type IN (${types.map(() => "?").join(",")})`); values.push(...types); }
  if (from) { where.push("e.created_at >= ?"); values.push(from); }
  if (to) { where.push("e.created_at < ?"); values.push(to); }
  if (mark) { where.push("e.created_at <= ? AND (e.created_at < ? OR e.event_id < ?)"); values.push(mark[1], mark[1], mark[2]); }
  if (q) {
    where.push(`instr(lower(COALESCE(e.actor_employee_no, '') || char(10) || COALESCE(e.actor_name, '') || char(10)
      || COALESCE(e.target_employee_no, '') || char(10) || COALESCE(e.target_name, '')), lower(?)) > 0`);
    values.push(q);
  }
  const result = await env.DB.prepare(
    `SELECT e.event_id, e.event_type, e.detail_json, e.created_at, e.application_id,
            e.actor_employee_no, e.actor_name, e.target_employee_no, e.target_name,
            a.display_name, a.display_name_zh
       FROM identity_audit_events e
       LEFT JOIN applications a ON a.application_id = e.application_id
      WHERE ${where.join(" AND ")}
      ORDER BY e.created_at DESC, e.event_id DESC
      LIMIT ?`
  ).bind(...values, limit + 1).all<AccountLogRow>();
  const rows = result.results ?? [];
  const page = rows.slice(0, limit), last = page[page.length - 1];

  return json(env, requestId, 200, {
    events: page.map(row => ({
      eventId: row.event_id,
      eventType: row.event_type,
      occurredAt: row.created_at,
      actor: person(row.actor_employee_no, row.actor_name),
      target: person(row.target_employee_no, row.target_name),
      application: row.application_id
        ? { displayName: row.display_name ?? row.application_id, displayNameZh: row.display_name_zh } : null,
      detail: publicDetail(row.detail_json),
    })) as unknown as JsonValue,
    nextCursor: rows.length > limit && last ? `${last.created_at}~${last.event_id}` : null,
  });
}

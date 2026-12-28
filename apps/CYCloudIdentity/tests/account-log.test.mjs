import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { worker, fixture, token } from "./authority-fixture.mjs";

const target = "employee-target";
function setup(options) {
  const f = fixture(options);
  f.db.exec(`INSERT INTO employees(employee_id,workspace_id,employee_no,name,email_normalized,email_verified_at,role_key,activated_at)
    VALUES ('${target}','workspace-one','0002','Synthetic Target','target@example.test','2026-01-01','USER','2026-01-01');
    INSERT INTO employee_credentials(employee_id,algorithm,verifier) VALUES ('${target}','pbkdf2-sha256','${"x".repeat(96)}');`);
  return f;
}
const call = async (f, path, method = "GET", body, application = "CORE_TEST") => {
  const response = await worker.fetch(new Request("https://identity.test/v1/admin/identity/" + path, { method,
    headers: { authorization: "Bearer " + token, "x-identity-application": application, "content-type": "application/json" },
    ...(body ? { body: JSON.stringify(body) } : {}) }), f.env);
  return { status: response.status, body: await response.json() };
};
const log = async (f, query = "") => (await call(f, "account-log" + (query ? "?" + query : ""))).body.events;
const insert = (f, id, type, at, workspace = "workspace-one") => f.db.prepare(
  "INSERT INTO identity_audit_events(event_id,workspace_id,actor_employee_id,event_type,created_at) VALUES (?,?,?,?,?)")
  .run("audit_" + id, workspace, workspace === "workspace-one" ? "employee-one" : "employee-two", type, at);

test("account changes are recorded with before and after, and no Email address", async () => {
  const f = setup();
  try {
    assert.equal((await call(f, "employees/" + target, "PATCH", { roleKey: "ADMIN", employeeNo: "0012", revision: 1 })).status, 200);
    assert.equal((await call(f, `employees/${target}/identity-admin`, "PUT", { enabled: true })).status, 200);
    assert.equal((await call(f, `employees/${target}/applications/OTHER_APP`, "PUT", { enabled: true })).status, 200);
    assert.equal((await call(f, `employees/${target}/applications/OTHER_APP`, "PUT", { enabled: false })).status, 200);
    const revision = f.db.prepare("SELECT revision FROM employees WHERE employee_id=?").get(target).revision;
    assert.equal((await call(f, "employees/" + target, "PATCH", { enabled: false, revision })).status, 200);
    const events = await log(f);
    const by = type => events.filter(event => event.eventType === type).map(event => event.detail);
    assert.deepEqual(by("employee_updated")[0].changes, { employeeNo: ["0002", "0012"], roleKey: ["USER", "ADMIN"] });
    assert.deepEqual(by("employee_status_updated")[0].changes, { enabled: [true, false] });
    assert.deepEqual(by("employee_identity_admin_updated"), [{ enabled: true, previousEnabled: false }]);
    assert.deepEqual(by("employee_application_access_updated").map(d => [d.previousEnabled, d.enabled]).sort(), [[false, true], [true, false]]);
    assert.ok(events.every(event => event.actor.displayName === "Synthetic Super" && event.target.employeeNo === "0012"));
    assert.equal(events.find(event => event.application).application.displayName, "Other App");
    assert.doesNotMatch(JSON.stringify(events), /@example\.test|employee-|revision/);
  } finally { f.db.close(); }
});

test("filters: action, period, person, scope and paging; other Workspaces and SSO never appear", async () => {
  const f = setup();
  try {
    insert(f, "a", "employee_updated", "2026-02-01T00:00:00.000Z");
    insert(f, "b", "employee_updated", "2026-02-01T00:00:00.000Z");
    insert(f, "c", "employee_status_updated", "2026-02-02T00:00:00.000Z");
    insert(f, "d", "employee_password_changed", "2026-02-03T00:00:00.000Z");
    insert(f, "e", "sso_handoff_issued", "2026-02-04T00:00:00.000Z");
    insert(f, "f", "employee_updated", "2026-02-05T00:00:00.000Z", "workspace-two");
    const ids = async query => (await log(f, query)).map(event => event.eventId.slice(6)).join("");
    assert.equal(await ids(), "cba");
    assert.equal(await ids("scope=all"), "dcba");
    assert.equal(await ids("actions=status"), "c");
    assert.equal(await ids("actions=updated,status&from=2026-02-02T00:00:00.000Z"), "c");
    assert.equal(await ids("to=2026-02-02T00:00:00.000Z"), "ba");
    assert.equal(await ids("q=" + encodeURIComponent("synthetic SUPER")), "cba");
    assert.equal(await ids("q=%25"), "");
    let cursor = "", seen = "";
    do {
      const { body } = await call(f, "account-log?limit=1&cursor=" + encodeURIComponent(cursor));
      seen += body.events.map(event => event.eventId.slice(6)).join(""); cursor = body.nextCursor ?? "";
    } while (cursor);
    assert.equal(seen, "cba");
    for (const query of ["scope=x", "actions=toString", "from=yesterday", "limit=101", "cursor=x", "other=1"])
      assert.equal((await call(f, "account-log?" + query)).status, 400, query);
  } finally { f.db.close(); }
});

test("only the Super Admin through the core portal reads the log", async () => {
  const f = setup();
  try {
    f.db.exec(`UPDATE workspaces SET super_admin_employee_id='${target}' WHERE workspace_id='workspace-one'; UPDATE employees SET identity_admin=1 WHERE employee_id='employee-one'`);
    assert.equal((await call(f, "account-log")).status, 403);
  } finally { f.db.close(); }
  const other = setup({ application: "OTHER_APP" });
  try { assert.equal((await call(other, "account-log", "GET", undefined, "OTHER_APP")).status, 403); } finally { other.db.close(); }
});

test("the page query uses the account log index", () => {
  const f = setup();
  try {
    const plan = f.db.prepare(`EXPLAIN QUERY PLAN SELECT event_id FROM identity_audit_events e WHERE e.workspace_id = ?
      AND e.event_type NOT IN ('sso_handoff_issued', 'sso_handoff_redeemed') AND e.event_type IN (?,?)
      ORDER BY e.created_at DESC, e.event_id DESC LIMIT 51`).all("w", "a", "b").map(row => row.detail).join("\n");
    assert.match(plan, /idx_identity_audit_account_log/); assert.doesNotMatch(plan, /TEMP B-TREE/);
    assert.match(readFileSync(new URL("../src/account-log.ts", import.meta.url), "utf8"), /NOT IN \('sso_handoff_issued', 'sso_handoff_redeemed'\)/);
  } finally { f.db.close(); }
});

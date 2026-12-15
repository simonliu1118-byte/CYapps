import {resumeUnknownIssues,syncInvoiceIssues,type IssueReport} from "./invoice-sync-issues";
import {decryptCompanyBusinessData} from "./company-settings";
import {resumeApprovedInvoiceVoids} from "./invoice-void-one-shot-coordinator";
import {invoiceVoidProgress,invoiceVoidReturnReason} from "./invoice-void-view";
import {resumeApprovedCloudAllowances,systemReturnReason,type AllowanceExecutionEnv} from "./allowance-one-shot-coordinator";
import { readDeviceSelfStatus } from "./device-self-status";
import { employeeSnapshot } from "./employee-authority";
import { usesCyId, cyIdBinding, cyIdDevice, CyIdError, type CyIdEnv } from "./cyid";
import { approvalSteps, describePreApproval } from "./allowance-approval-display";

interface Env extends AllowanceExecutionEnv { API_VERSION: string }

const isAllowanceId = (value: unknown): value is string => typeof value === "string" && /^[A-Za-z0-9_-]{8,100}$/.test(value);

// Read each frozen reference only once, even if it appears in multiple projections.
async function addAllowanceReferences(env: Env, workspaceId: string, projections: Array<Record<string, unknown>>) {
  if (env.COMPANY_SETTINGS_KEY_HEX && projections.length) {
    const byKey = new Map<string, Array<Record<string, unknown>>>();
    for (const row of projections) {
      const key = `${row.operation}:${row.application_id}`;
      const matching = byKey.get(key) ?? [];
      matching.push(row);
      byKey.set(key, matching);
    }
    const invoiceVoidIds = JSON.stringify([...new Set(projections.filter(row => row.operation === "invoice_void").map(row => row.application_id))]);
    if (invoiceVoidIds !== "[]") {
      const page = await env.DB.prepare(`SELECT application_id,request_hash,frozen_ciphertext AS ciphertext FROM invoice_void_requests
        WHERE workspace_id=?1 AND application_id IN (SELECT value FROM json_each(?2))`).bind(workspaceId, invoiceVoidIds).all<Record<string,string>>();
      for (const ref of page.results) {
        const rows = byKey.get(`invoice_void:${ref.application_id}`) ?? [];
        try {
          const frozen = JSON.parse(await decryptCompanyBusinessData(env.COMPANY_SETTINGS_KEY_HEX, workspaceId,
            "invoice-void/" + ref.application_id + "/" + ref.request_hash, ref.ciphertext));
          for (const row of rows) if (typeof frozen.invoiceNumber === "string" && /^[A-Z]{2}\d{8}$/.test(frozen.invoiceNumber)) row.originalInvoiceNumber = frozen.invoiceNumber;
        } catch { for (const row of rows) row.referenceError = "ALLOWANCE_REFERENCE_UNAVAILABLE"; }
      }
    }
    const keys = (operation: string) => JSON.stringify([...new Set(projections.filter(row => row.operation === operation).map(row => row.application_id))]);
    const issueKeys = keys("issue"), voidKeys = keys("void");
    const references=await Promise.all([
      issueKeys === "[]" ? [] : env.DB.prepare(`SELECT f.application_id,f.request_hash,f.template_ciphertext AS ciphertext,'issue' AS operation
        FROM allowance_frozen_requests f WHERE f.workspace_id=?1
        AND f.application_id IN (SELECT value FROM json_each(?2))`).bind(workspaceId,issueKeys).all<Record<string,string>>().then(page => page.results),
      voidKeys === "[]" ? [] : env.DB.prepare(`SELECT application_id,request_hash,frozen_ciphertext AS ciphertext,'void' AS operation
        FROM allowance_void_requests WHERE workspace_id=?1
        AND application_id IN (SELECT value FROM json_each(?2))`).bind(workspaceId,voidKeys).all<Record<string,string>>().then(page => page.results)
    ]);
    for(const ref of references.flat()){
      const rows=byKey.get(`${ref.operation}:${ref.application_id}`)??[];
      try{
        const field=(ref.operation==="issue"?"allowance-frozen/":"allowance-void/")+ref.application_id+"/"+ref.request_hash;
        const frozen=JSON.parse(await decryptCompanyBusinessData(env.COMPANY_SETTINGS_KEY_HEX,workspaceId,field,ref.ciphertext));
        const number=ref.operation==="void"?frozen.originalInvoiceNumber:JSON.parse(frozen.templateJson).ProductItem?.[0]?.OriginalInvoiceNumber;
        for (const row of rows) {
          if(typeof number==="string"&&/^[A-Z]{2}\d{8}$/.test(number))row.originalInvoiceNumber=number;
          if(ref.operation==="void"&&typeof frozen.allowanceNumber==="string")row.allowanceNumber=frozen.allowanceNumber;
        }
      }catch{for (const row of rows) row.referenceError="ALLOWANCE_REFERENCE_UNAVAILABLE";}
    }
  }
}

function describeAllowance(row: Record<string, unknown>) {
  if (row.operation === "invoice_void") {
    const system = !!row.returnAcknowledgementRequired;
    row.progress = system ? "光貿拒絕，系統已退回結案：" + invoiceVoidReturnReason(String(row.last_error ?? ""))
      : invoiceVoidProgress({ status: row.status, execution_state: row.execution_state, last_error: row.last_error, returnedAt: row.returnedAt });
    if (row.returnedAt || system) row.status = "withdrawn";
    delete row.returnedAt;
    return;
  }
  if(row.returnedAt)row.status="withdrawn";
  if(row.returnAcknowledgementRequired){
    row.status="withdrawn";
    row.progress="光貿拒絕，系統已退回結案："+systemReturnReason(String(row.last_error??""));
    delete row.providerCode; delete row.returnedAt; delete row.approvalStage;
    return;
  }
  const approval=describePreApproval(row.status,row.execution_state,row.last_error,row.approvalStage);
  row.progress=row.status==="withdrawn"?"已退回":row.execution_state==="completed"?(row.operation==="void"?"已作廢":"已完成"):
    row.execution_state==="problem"?approval?.label??(row.last_error==="AMEGO_UPLOAD_FAILED"?"上傳財政部失敗":"處理未完成"):row.status==="open"||row.status==="review"?"待主管核准":
    row.providerCode===0||row.providerCode===4050141?(row.operation==="void"?"光貿已接收，等待作廢處理":"光貿已接收，等待處理"):
    row.allowanceNumber?"正在依原單號送出／查證":"主管已核准，程式自動配號中";
  if (approval) row.approvalProblem=approval;
  delete row.providerCode; delete row.returnedAt; delete row.approvalStage;
}

async function readUnclosedAllowances(env: Env, workspaceId: string, environment: "test" | "production") {
  // The existing Workspace/status indexes bound the scan to open work in this
  // Workspace. Every match in the requested environment is returned this round.
  const rows = await env.DB.prepare(`
    SELECT a.application_id,a.environment,a.status,a.execution_state,a.last_error,a.request_id,'issue' AS operation,
      CASE WHEN a.execution_state='problem' THEN (
        SELECT e.stage FROM allowance_execution_events e
        WHERE e.workspace_id=a.workspace_id AND e.application_id=a.application_id AND e.operation='issue'
          AND e.request_id=a.request_id AND e.stage IN (SELECT value FROM json_each(?3))
        ORDER BY e.event_id DESC LIMIT 1) END AS approvalStage
    FROM allowance_applications a INDEXED BY idx_allowance_applications_workspace_status
    WHERE a.workspace_id=?1 AND a.environment=?2 AND a.status IN ('open','review','approved') AND (a.status<>'approved' OR a.execution_state<>'completed') AND a.returned_at IS NULL
    UNION ALL
    SELECT a.application_id,a.environment,a.status,a.execution_state,a.last_error,a.request_id,'void' AS operation,
      CASE WHEN a.execution_state='problem' THEN (
        SELECT e.stage FROM allowance_execution_events e
        WHERE e.workspace_id=a.workspace_id AND e.application_id=a.application_id AND e.operation='void'
          AND e.request_id=a.request_id AND e.stage IN (SELECT value FROM json_each(?3))
        ORDER BY e.event_id DESC LIMIT 1) END AS approvalStage
    FROM allowance_void_requests a INDEXED BY idx_allowance_void_workspace_queue
    WHERE a.workspace_id=?1 AND a.environment=?2 AND a.status IN ('open','approved') AND (a.status='open' OR a.execution_state<>'completed') AND a.returned_at IS NULL
  `).bind(workspaceId,environment,JSON.stringify(approvalSteps)).all<Record<string,unknown>>();
  // Cross-machine invoice voids (operation 'invoice_void'): open + approved unfinished.
  const invoiceVoids = Number(env.SCHEMA_VERSION) >= 24 ? (await env.DB.prepare(`
    SELECT a.application_id,a.environment,a.status,a.execution_state,a.last_error,a.request_id,'invoice_void' AS operation
    FROM invoice_void_requests a INDEXED BY idx_invoice_void_queue
    WHERE a.workspace_id=?1 AND a.environment=?2 AND a.returned_at IS NULL AND (a.status='open' OR a.execution_state<>'completed')
    ORDER BY a.application_id LIMIT 100`).bind(workspaceId, environment).all<Record<string, unknown>>()).results : [];
  return [...rows.results, ...invoiceVoids];
}

// System returns (AMEGO refused an approved request) that no administrator has
// acknowledged yet. Separate from the open work list: older desktop builds
// reject non-open statuses there. Bounded per operation; the partial indexes
// cover the system-return condition.
const PENDING_RETURN_CONDITION = {
  issue: "a.status='withdrawn' AND a.actor_id='system' AND a.returned_at IS NOT NULL",
  void: "a.status='approved' AND a.returned_at IS NOT NULL",
  invoice_void: "a.status='approved' AND a.returned_at IS NOT NULL",
} as const;
type Operation = "issue" | "void" | "invoice_void";
const TABLES: Record<Operation, string> = { issue: "allowance_applications", void: "allowance_void_requests", invoice_void: "invoice_void_requests" };
const NO_ACK = (operation: Operation) =>
  `NOT EXISTS(SELECT 1 FROM allowance_return_acknowledgements k WHERE k.operation='${operation}' AND k.application_id=a.application_id)`;

async function readPendingReturnAcknowledgements(env: Env, workspaceId: string, environment: "test" | "production") {
  const read = async (operation: Operation) => (await env.DB.prepare(`
    SELECT a.application_id,a.environment,a.status,a.execution_state,a.last_error,a.request_id,'${operation}' AS operation
    FROM ${TABLES[operation]} a
    WHERE a.workspace_id=?1 AND a.environment=?2 AND ${PENDING_RETURN_CONDITION[operation]} AND ${NO_ACK(operation)}
    ORDER BY a.returned_at DESC,a.application_id LIMIT 100`)
    .bind(workspaceId, environment).all<Record<string, unknown>>()).results;
  const rows = [...await read("issue"), ...await read("void"), ...(await read("invoice_void"))].slice(0, 100);
  for (const row of rows) row.returnAcknowledgementRequired = true;
  return rows;
}

// Mark returned rows of the per-id projections that still await acknowledgement.
async function markPendingReturns(env: Env, workspaceId: string, projections: Array<Record<string, unknown>>) {
  for (const operation of ["issue", "void", "invoice_void"] as const) {
    const ids = [...new Set(projections.filter(row => row.operation === operation && row.returnedAt).map(row => row.application_id))];
    if (!ids.length) continue;
    const found = await env.DB.prepare(`SELECT a.application_id FROM ${TABLES[operation]} a
      WHERE a.workspace_id=?1 AND a.application_id IN (SELECT value FROM json_each(?2))
      AND ${PENDING_RETURN_CONDITION[operation]} AND ${NO_ACK(operation)}`)
      .bind(workspaceId, JSON.stringify(ids)).all<{ application_id: string }>();
    const pending = new Set(found.results.map(row => row.application_id));
    for (const row of projections)
      if (row.operation === operation && pending.has(row.application_id as string)) row.returnAcknowledgementRequired = true;
  }
}

export async function handleRuntimeSync(request: Request, env: Env, context?:ExecutionContext): Promise<Response | null> {
  if (request.method !== "POST" || new URL(request.url).pathname !== "/v1/runtime/sync") return null;
  const requestId = crypto.randomUUID();
  const deviceResponse = await readDeviceSelfStatus(request, env, requestId);
  if (!deviceResponse.ok) return deviceResponse;
  const self = await deviceResponse.json<Record<string, unknown>>();
  const result: Record<string, unknown> = { ok: true, device: { deviceId: self.deviceId, workspaceId: self.workspaceId,
    status: self.status, workspaceStatus: self.workspaceStatus, revokedAt: self.revokedAt } };
  const respond = () => Response.json(result, { headers: { "cache-control": "no-store" } });
  // Return only terminal self-state. Provider state must never hide an explicit revoke.
  if (self.status === "revoked" || self.workspaceStatus !== "active") return respond();
  let body: { invoiceIssues?:IssueReport; synchronize?: boolean; authorities?: unknown[]; allowanceIds?:string[]; allowanceIssueCursor?:string; allowanceVoidCursor?:string;invoiceVoidCursor?:string;allowanceEventCursor?:number; allowanceEnvironment?: unknown };
  try { body = await request.json(); } catch { return Response.json({ ok: false }, { status: 400 }); }
  if (!body || typeof body.synchronize !== "boolean" || !Array.isArray(body.authorities) || body.authorities.length > 10_000)
    return Response.json({ ok: false }, { status: 400 });
  const allowanceEnvironment = body.allowanceEnvironment;
  if (allowanceEnvironment !== undefined &&
      (!body.synchronize || allowanceEnvironment !== "test" && allowanceEnvironment !== "production"))
    return Response.json({ ok: false }, { status: 400 });
  try {
    if (usesCyId(env)) {
      const binding = cyIdBinding(env);
      await cyIdDevice(request, env);
      result.binding = { provider: "CYID", ...binding };
      if(body.synchronize&&env.ALLOWANCE_API_ENABLED==="true"&&Number(env.SCHEMA_VERSION)>=21){
        const work=Promise.all([resumeApprovedCloudAllowances(env,binding.workspaceId),resumeApprovedInvoiceVoids(env,binding.workspaceId)])
          .catch(()=>console.warn("ALLOWANCE_RECOVERY_STORAGE_FAILED"));
        if(context)context.waitUntil(work);else await work;
        const ids=Array.isArray(body.allowanceIds)?body.allowanceIds.filter(isAllowanceId).slice(0,100):[];
        const cursor=(value:unknown)=>typeof value==="string"&&/^[A-Za-z0-9_-]{8,100}$/.test(value)?value:"";
        const columns="application_id,environment,status,execution_state,last_error,request_id"+(Number(env.SCHEMA_VERSION)>=23?
          ",returned_at AS returnedAt,(SELECT allowance_number FROM allowance_number_ledger l WHERE l.application_id=a.application_id ORDER BY attempt DESC LIMIT 1) AS allowanceNumber,(SELECT provider_code FROM allowance_execution_events e WHERE e.application_id=a.application_id AND e.stage='send_response' ORDER BY event_id DESC LIMIT 1) AS providerCode":"");
        // Known operations are checked directly. Independent indexed cursors prevent
        // one operation kind or a long history from hiding another device's work.
        const known=await env.DB.prepare(`SELECT ${columns},'issue' AS operation FROM allowance_applications a
          WHERE workspace_id=?1 AND application_id IN (SELECT value FROM json_each(?2))
          UNION ALL SELECT ${columns},'void' AS operation FROM allowance_void_requests a
          WHERE workspace_id=?1 AND application_id IN (SELECT value FROM json_each(?2)) LIMIT 100`)
          .bind(binding.workspaceId,JSON.stringify(ids)).all<Record<string,unknown>>();
        const invoiceColumns="application_id,environment,status,execution_state,last_error,request_id,returned_at AS returnedAt";
        const knownInvoiceVoids=Number(env.SCHEMA_VERSION)>=24?await env.DB.prepare(`SELECT ${invoiceColumns},'invoice_void' AS operation FROM invoice_void_requests a
          WHERE workspace_id=?1 AND application_id IN (SELECT value FROM json_each(?2)) LIMIT 100`)
          .bind(binding.workspaceId,JSON.stringify(ids)).all<Record<string,unknown>>():{results:[]};
        const issue=await env.DB.prepare(`SELECT ${columns},'issue' AS operation FROM allowance_applications a
          WHERE workspace_id=?1 AND application_id>?2 ORDER BY application_id LIMIT 25`)
          .bind(binding.workspaceId,cursor(body.allowanceIssueCursor)).all<Record<string,unknown>>();
        const voids=await env.DB.prepare(`SELECT ${columns},'void' AS operation FROM allowance_void_requests a
          WHERE workspace_id=?1 AND application_id>?2 ORDER BY application_id LIMIT 25`)
          .bind(binding.workspaceId,cursor(body.allowanceVoidCursor)).all<Record<string,unknown>>();
        const invoiceVoidPage=Number(env.SCHEMA_VERSION)>=24?await env.DB.prepare(`SELECT ${invoiceColumns},'invoice_void' AS operation FROM invoice_void_requests a
          WHERE workspace_id=?1 AND application_id>?2 ORDER BY application_id LIMIT 25`)
          .bind(binding.workspaceId,cursor(body.invoiceVoidCursor)).all<Record<string,unknown>>():{results:[]};
        result.allowances=[...new Map([...known.results,...knownInvoiceVoids.results,...issue.results,...voids.results,...invoiceVoidPage.results]
          .map(row=>[`${row.operation}:${row.application_id}`,row])).values()];
        const after=Number.isSafeInteger(body.allowanceEventCursor)&&Number(body.allowanceEventCursor)>=0?Number(body.allowanceEventCursor):0;
        const events=await env.DB.prepare(`SELECT event_id,application_id,operation,stage,attempt,provider_code,http_status,response_received,request_id,error_code,recorded_at
          FROM allowance_execution_events WHERE workspace_id=?1 AND event_id>?2 ORDER BY event_id LIMIT 100`).bind(binding.workspaceId,after).all<{event_id:number}>();
        result.allowanceEvents=events.results;
        result.allowanceEventCursor=events.results.at(-1)?.event_id??after;
        result.allowanceCursors={issue:issue.results.length===25?issue.results.at(-1)!.application_id:"",
          void:voids.results.length===25?voids.results.at(-1)!.application_id:"",
          invoiceVoid:invoiceVoidPage.results.length===25?invoiceVoidPage.results.at(-1)!.application_id:""};
      }
      if (body.synchronize) {
        if (!env.IDENTITY_AUTHORITY) throw new CyIdError(503, "IDENTITY_CONFIGURATION_INVALID");
        const sync = await env.IDENTITY_AUTHORITY.invalidateCache({ workspaceId: binding.identityWorkspaceId,
          applicationId: binding.applicationId, authorities: body.authorities }) as Record<string, unknown>;
        if (!sync || sync.workspaceId !== binding.identityWorkspaceId || sync.applicationId !== binding.applicationId
            || typeof sync.available !== "boolean" || !Array.isArray(sync.invalidated)
            || sync.invalidated.some(id => typeof id !== "string")) throw new CyIdError(502, "IDENTITY_RESPONSE_INVALID");
        result.permissions = { ok: sync.available, invalidated: sync.invalidated,
          ...(sync.available ? {} : { code: "ACCESS_DENIED" }) };
        if (sync.available && Array.isArray(result.allowances)) {
          if (Number(env.SCHEMA_VERSION)>=25 && allowanceEnvironment !== undefined && env.COMPANY_SETTINGS_KEY_HEX) {
            const db=env.DB as D1Database;
            result.invoiceIssues=await syncInvoiceIssues(db,env.COMPANY_SETTINGS_KEY_HEX,binding.workspaceId,
              String(self.deviceId),allowanceEnvironment,body.invoiceIssues??{});
            const work=resumeUnknownIssues(db,env.COMPANY_SETTINGS_KEY_HEX,binding.workspaceId)
              .catch(()=>console.warn("INVOICE_RECOVERY_STORAGE_FAILED"));
            if (context) context.waitUntil(work); else await work;
          }
          const unclosed = allowanceEnvironment !== undefined && Number(env.SCHEMA_VERSION) >= 23
            ? await readUnclosedAllowances(env, binding.workspaceId, allowanceEnvironment) : undefined;
          const acknowledgements = allowanceEnvironment !== undefined && Number(env.SCHEMA_VERSION) >= 24
            ? await readPendingReturnAcknowledgements(env, binding.workspaceId, allowanceEnvironment) : undefined;
          if (Number(env.SCHEMA_VERSION) >= 24) await markPendingReturns(env, binding.workspaceId, result.allowances as Array<Record<string, unknown>>);
          const projections = [...result.allowances, ...(unclosed ?? []), ...(acknowledgements ?? [])];
          await addAllowanceReferences(env, binding.workspaceId, projections);
          projections.forEach(describeAllowance);
          if (unclosed) result.unclosedAllowances = unclosed;
          if (acknowledgements) result.pendingReturnAcknowledgements = acknowledgements;
        }
      } else {
        const health = await env.IDENTITY!.fetch(new Request("https://cyid.private/v1/health", { signal: AbortSignal.timeout(4000) }));
        const status = await health.json<Record<string, unknown>>();
        if (!health.ok || status.identity !== "ready") throw new Error("IDENTITY_UNAVAILABLE");
      }
    } else {
      result.binding = { provider: "BUILT_IN", workspaceId: self.workspaceId };
      if (body.synchronize) {
        const response = await employeeSnapshot(request, env, requestId);
        const snapshot = await response.json<Record<string, unknown>>();
        result.permissions = response.ok ? { ok: true, employeeSnapshot: snapshot.employeeSnapshot }
          : { ok: false, code: (snapshot.error as { code?: string })?.code ?? "IDENTITY_UNAVAILABLE" };
      }
    }
  } catch (error) {
    result.permissions = { ok: false, code: error instanceof CyIdError ? error.code : "IDENTITY_UNAVAILABLE" };
  }
  // Check even when the provider failed while revocation was occurring.
  const final = await readDeviceSelfStatus(request, env, requestId);
  if (!final.ok) return final;
  const latest = await final.json<Record<string, unknown>>();
  if (latest.status === "revoked" || latest.workspaceStatus !== "active") {
    result.device = { deviceId: latest.deviceId, workspaceId: latest.workspaceId, status: latest.status,
      workspaceStatus: latest.workspaceStatus, revokedAt: latest.revokedAt };
    delete result.binding;
    delete result.permissions;
    delete result.invoiceIssues;
    delete result.allowances;
    delete result.unclosedAllowances;
    delete result.pendingReturnAcknowledgements;
    delete result.allowanceCursors;
    delete result.allowanceEvents;
    delete result.allowanceEventCursor;
  }
  return respond();
}

// 看圖判斷的設定（資料庫頁，只有管理員）：連接 Offhand、選哪一個 GPT、關閉／試跑／全部。
import {ApiError, json, readBody} from './http.js';
import {auditStmt} from './audit.js';
import {isAdmin} from './trash.js';
import {normalizeItemNo} from './cyweb.js';
import {vaultReady} from './vault.js';
import {OffhandAuthError, OffhandRefused, OffhandUnavailable, callTool} from './offhand.js';
import {accessToken, beginLink, expireLink, finishLink, linkStatus, removeLinkStmts} from './match-link.js';
import {AGENT_SETTING, agentName} from './match-jobs.js';
import {PHOTO_SETTING, TRIAL_SETTING, photoSetting} from './photo-match.js';

const PATH = '/api/admin/matching', MODES = ['off', 'trial', 'on'], TRIAL_MAX = 50;

async function overview(env) {
  const {DB} = env, setting = await photoSetting(DB);
  const trial = (await DB.prepare(`SELECT cyweb_item_no AS itemNo, name, cyweb_photo_id<>'' AS photo FROM tracked_products WHERE deleted_at IS NULL AND id IN (SELECT value FROM json_each(?)) ORDER BY name`)
    .bind(JSON.stringify(setting.trial)).all()).results.map(r => ({...r, photo: Boolean(r.photo)}));
  const count = async sql => (await DB.prepare(sql).first()).n;
  return {ready: vaultReady(env), link: await linkStatus(DB), mode: setting.mode, agent: await agentName(DB), trial, trialMax: TRIAL_MAX,
    photos: await count("SELECT COUNT(*) AS n FROM tracked_products WHERE deleted_at IS NULL AND cyweb_photo_id<>''"),
    waiting: await count("SELECT COUNT(*) AS n FROM latest_candidates WHERE grp='waiting'"),
    open: await count("SELECT COUNT(*) AS n FROM match_jobs WHERE status IN ('sending','sent')"),
    lastAnswered: (await DB.prepare("SELECT answered_count AS n FROM match_jobs WHERE status IN ('done','missed') ORDER BY closed_at DESC LIMIT 1").first())?.n ?? null};
}

async function trialIds(DB, itemNos) {
  if (!Array.isArray(itemNos)) throw new ApiError(400, '試跑商品的格式不正確');
  const wanted = [...new Set(itemNos.map(normalizeItemNo))];
  if (wanted.length > TRIAL_MAX) throw new ApiError(400, `試跑最多 ${TRIAL_MAX} 件`);
  const rows = (await DB.prepare('SELECT id, cyweb_item_no AS no FROM tracked_products WHERE deleted_at IS NULL AND cyweb_item_no IN (SELECT value FROM json_each(?))').bind(JSON.stringify(wanted.filter(Boolean))).all()).results;
  const missing = itemNos.filter(no => !rows.some(r => r.no === normalizeItemNo(no)));
  if (missing.length) throw new ApiError(400, `沒有追蹤這個品號：${missing.map(String).join('、').slice(0, 200)}`);
  return rows.map(r => r.id).sort();
}

async function saveSettings(env, actor, body) {
  const {DB} = env, old = await photoSetting(DB);
  const before = {mode: old.mode, agent: await agentName(DB), trial: [...old.trial].sort()}, after = {...before};
  if (body.mode !== undefined) {
    if (!MODES.includes(body.mode)) throw new ApiError(400, '請選擇關閉、試跑或全部');
    after.mode = body.mode;
  }
  if (body.agent !== undefined) {
    after.agent = String(body.agent).trim();
    if (!/^[^\u0000-\u001f]{1,100}$/.test(after.agent)) throw new ApiError(400, '請選擇由哪一個 AI 看圖');
  }
  if (body.trial !== undefined) after.trial = await trialIds(DB, body.trial);
  if (after.mode !== 'off' && (!vaultReady(env) || (await linkStatus(DB)).state !== 'connected')) throw new ApiError(400, '請先連接 GPT 再開啟');
  if (after.mode === 'trial' && !after.trial.length) throw new ApiError(400, '請先填要試跑的品號');
  if (JSON.stringify(after) === JSON.stringify(before)) return;
  const now = new Date().toISOString();
  const put = (key, value) => DB.prepare(`INSERT INTO app_settings (key,value,updated_at,updated_by) VALUES (?,?,?,?)
    ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at,updated_by=excluded.updated_by`).bind(key, value, now, actor.employeeId);
  const summary = s => ({mode: s.mode, agent: s.agent, trial: s.trial.length});
  await DB.batch([put(PHOTO_SETTING, after.mode), put(TRIAL_SETTING, JSON.stringify(after.trial)), put(AGENT_SETTING, after.agent),
    auditStmt(DB, actor, now, 'match.settings', null, summary(before), summary(after))]);
}

export async function handleMatchAdminApi(request, env, url, actor) {
  const path = url.pathname, {method} = request, {DB} = env;
  if (path !== PATH && !path.startsWith(PATH + '/')) return null;
  const now = Date.now(), audit = (action, after) => auditStmt(DB, actor, new Date(now).toISOString(), action, null, null, after);
  try {
    if (!isAdmin(actor)) throw new ApiError(403, '只有管理員可以設定看圖判斷');
    if (path === PATH && method === 'GET') return json(await overview(env));
    if (path === PATH && method === 'PUT') { await saveSettings(env, actor, await readBody(request)); return json(await overview(env)); }
    if (path === `${PATH}/link` && method === 'DELETE') {
      await DB.batch([...removeLinkStmts(DB), audit('match.link', {connected: false})]);
      return json(await overview(env));
    }
    if (!vaultReady(env)) throw new ApiError(503, '網站還沒有設定加密金鑰，請重新部署一次');
    if (path === `${PATH}/link` && method === 'POST') return json({link: await beginLink(env, actor, now)});
    if (path === `${PATH}/link/check` && method === 'POST') {
      const {state, statements} = await finishLink(env, actor, now);
      if (statements) await DB.batch([...statements, audit('match.link', {connected: true})]);
      return json({state});
    }
    if (path === `${PATH}/agents` && method === 'GET') {
      const token = await accessToken(env, now);
      if (!token) throw new ApiError(409, '還沒有連接 GPT，或授權已經失效，請重新連接');
      const {agents} = await callTool(token, 'list_todos', {limit: 1});
      return json({agents: (agents ?? []).map(a => ({name: String(a.name ?? ''), label: String(a.label ?? a.name ?? '')})).filter(a => a.name)});
    }
  } catch (error) {
    if (error instanceof ApiError) return json({error: error.message}, error.status);
    if (error instanceof OffhandAuthError) { await expireLink(DB, now); return json({error: '授權已經失效，請重新連接'}, 409); }
    if (error instanceof OffhandRefused || error instanceof OffhandUnavailable) return json({error: `Offhand：${error.message}`}, 502);
    throw error;
  }
  return null;
}

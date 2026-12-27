// Offhand 的授權：存放（加密）、換新、失效。只有這支讀寫 service_credentials。
// 兩列：LINK 是使用中的授權；PENDING 是正在等管理員核准的連接，核准前不影響原本的授權。
import {seal, unseal} from './vault.js';
import {OffhandAuthError, pickUpConnection, renewTokens, startConnection} from './offhand.js';

const LINK = 'offhand', PENDING = 'offhand-pending', EARLY_MS = 5 * 60 * 1000, LOCK_MS = 60 * 1000;
const rowOf = (DB, name) => DB.prepare('SELECT * FROM service_credentials WHERE name=?').bind(name).first();
const removeStmt = (DB, name) => DB.prepare('DELETE FROM service_credentials WHERE name=?').bind(name);
const saveStmt = (DB, name, state, text, expiresAt, at, by) => DB.prepare(`INSERT INTO service_credentials (name,state,sealed,expires_at,updated_at,updated_by) VALUES (?,?,?,?,?,?)
  ON CONFLICT(name) DO UPDATE SET state=excluded.state,sealed=excluded.sealed,expires_at=excluded.expires_at,lock_until=0,updated_at=excluded.updated_at,updated_by=excluded.updated_by`)
  .bind(name, state, text, expiresAt, at, by);

/** What the settings panel may know: never the credential itself. */
export async function linkStatus(DB) {
  const row = await rowOf(DB, LINK);
  return {state: row?.state ?? 'none', problem: row?.problem ?? ''};
}

/** Starts connecting; the link goes only to the admin who asked and is never stored in the clear. */
export async function beginLink(env, actor, now) {
  const {link, expiresIn, ...device} = await startConnection();
  await saveStmt(env.DB, PENDING, 'pending', await seal(env, PENDING, device), now + expiresIn * 1000, new Date(now).toISOString(), actor.employeeId).run();
  return link;
}

/** After the admin said Allow: {state, statements}; the statements store the grant and go into the caller's audited batch. */
export async function finishLink(env, actor, now) {
  const row = await rowOf(env.DB, PENDING), device = row?.expires_at > now ? await unseal(env, PENDING, row.sealed) : null;
  if (!device) return {state: 'expired'};
  const answer = await pickUpConnection(device);
  if (answer.state !== 'ok') return {state: answer.state};
  const {expiresIn, ...tokens} = answer.tokens;
  return {state: 'connected', statements: [removeStmt(env.DB, PENDING), removeStmt(env.DB, LINK),
    saveStmt(env.DB, LINK, 'connected', await seal(env, LINK, {...tokens, clientId: device.clientId}), now + expiresIn * 1000, new Date(now).toISOString(), actor.employeeId)]};
}

export const removeLinkStmts = DB => [removeStmt(DB, PENDING), removeStmt(DB, LINK)];
export const expireLink = (DB, now) => DB.prepare("UPDATE service_credentials SET state='expired',sealed='',lock_until=0,updated_at=? WHERE name=? AND state='connected'").bind(new Date(now).toISOString(), LINK).run();
export const noteProblem = (DB, text) => DB.prepare('UPDATE service_credentials SET problem=? WHERE name=? AND problem<>?').bind(text, LINK, text).run();

/**
 * A usable access token, or null (not connected, or another run is renewing it right now). The refresh token may change with
 * every renewal, so only the run that takes the lock renews, and it stores the new pair before anything else happens.
 */
export async function accessToken(env, now) {
  const row = await rowOf(env.DB, LINK);
  if (row?.state !== 'connected') return null;
  const grant = await unseal(env, LINK, row.sealed);
  if (!grant) { await expireLink(env.DB, now); return null; }
  if (row.expires_at - EARLY_MS > now) return grant.accessToken;
  const lock = await env.DB.prepare("UPDATE service_credentials SET lock_until=? WHERE name=? AND state='connected' AND sealed=? AND lock_until<?").bind(now + LOCK_MS, LINK, row.sealed, now).run();
  if (!lock.meta.changes) return null;
  let fresh;
  try { fresh = await renewTokens(grant); }
  catch (error) { if (error instanceof OffhandAuthError) await expireLink(env.DB, now); throw error; }
  const {expiresIn, ...tokens} = fresh;
  await saveStmt(env.DB, LINK, 'connected', await seal(env, LINK, {...tokens, clientId: grant.clientId}), now + expiresIn * 1000, row.updated_at, row.updated_by).run();
  return tokens.accessToken;
}

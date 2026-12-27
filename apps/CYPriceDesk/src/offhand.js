// 只負責和 Offhand 說話：核准連接、換新授權、呼叫工具。不讀寫 D1，也不認識商品。
// 錯誤分三種：授權失效（要人重新連接）、對方拒絕（說得出原因）、其他（連不上或太忙，下一輪再試）。錯誤訊息不含授權。
const HOST = 'https://offhandapp.com', TIMEOUT_MS = 20000, CLIENT = 'CYPriceDesk';
export class OffhandAuthError extends Error {}
export class OffhandRefused extends Error {}
export class OffhandUnavailable extends Error {}

async function post(path, headers, body) {
  let response;
  try { response = await fetch(HOST + path, {method: 'POST', headers, body, redirect: 'manual', signal: AbortSignal.timeout(TIMEOUT_MS)}); }
  catch { throw new OffhandUnavailable('連不上 Offhand'); }
  return response;
}
async function form(path, fields) {
  const response = await post(path, {'content-type': 'application/x-www-form-urlencoded', accept: 'application/json'}, new URLSearchParams(fields).toString());
  if (response.status >= 500 || response.status === 429) throw new OffhandUnavailable(`Offhand 回應 ${response.status}`);
  return {ok: response.ok, data: await response.json().catch(() => ({}))};
}
const tokensOf = (data, old = {}) => ({accessToken: data.access_token, refreshToken: data.refresh_token || old.refreshToken || '', expiresIn: Number(data.expires_in) || 3600});

/** Starts a connection: the link the person opens and what is needed to pick the approval up. */
export async function startConnection() {
  const {ok, data} = await form('/oauth/device_authorization', {client_name: CLIENT});
  const link = String(data.verification_uri_complete ?? '');
  if (!ok || !data.device_code || !data.client_id || !link.startsWith(HOST + '/')) throw new OffhandUnavailable('Offhand 沒有給連接網址');
  return {link, deviceCode: data.device_code, clientId: data.client_id, expiresIn: Number(data.expires_in) || 600};
}
/** {state:'waiting'} | {state:'denied'} | {state:'expired'} | {state:'ok', tokens} */
export async function pickUpConnection({deviceCode, clientId}) {
  const {ok, data} = await form('/oauth/token', {grant_type: 'urn:ietf:params:oauth:grant-type:device_code', device_code: deviceCode, client_id: clientId});
  if (ok && data.access_token) return {state: 'ok', tokens: tokensOf(data)};
  if (['authorization_pending', 'slow_down'].includes(data.error)) return {state: 'waiting'};
  return {state: data.error === 'access_denied' ? 'denied' : 'expired'};
}
export async function renewTokens({clientId, refreshToken}) {
  const {ok, data} = await form('/oauth/token', {grant_type: 'refresh_token', refresh_token: refreshToken, client_id: clientId});
  if (!ok || !data.access_token) throw new OffhandAuthError('Offhand 不接受原本的授權');
  return tokensOf(data, {refreshToken});
}

// A JSON answer, or the last message of an event stream.
async function rpcResult(response) {
  const text = await response.text();
  try {
    if (!(response.headers.get('content-type') ?? '').includes('text/event-stream')) return JSON.parse(text);
    return text.split(/\r?\n\r?\n/).map(e => e.split(/\r?\n/).filter(l => l.startsWith('data:')).map(l => l.slice(5).trim()).join('\n')).filter(Boolean)
      .map(d => JSON.parse(d)).filter(m => 'result' in m || 'error' in m).at(-1);
  } catch { return null; }
}
/** Calls one tool and returns its data. */
export async function callTool(accessToken, name, args) {
  const response = await post('/mcp', {authorization: `Bearer ${accessToken}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream'},
    JSON.stringify({jsonrpc: '2.0', id: 1, method: 'tools/call', params: {name, arguments: args}}));
  if (response.status === 401) throw new OffhandAuthError('Offhand 授權已失效');
  if (!response.ok) throw new OffhandUnavailable(`Offhand 回應 ${response.status}`);
  const message = await rpcResult(response), result = message?.result;
  const text = (result?.content ?? []).filter(c => c.type === 'text').map(c => c.text).join('\n');
  if (message?.error || result?.isError) throw new OffhandRefused(String(message?.error?.message || text || '沒有說明').slice(0, 300));
  if (result?.structuredContent) return result.structuredContent;
  try { return JSON.parse(text); } catch { throw new OffhandUnavailable('Offhand 的回應讀不懂'); }
}

// Fake CYID provider behind the IDENTITY service binding.
import {randomBytes} from 'node:crypto';

export const WORKSPACE_ID = 'workspace-test';
export const APPLICATION_ID = 'CYIS_TEST';

// Handoff codes are 43-character base64url strings; `issueCode` registers one that redeem accepts exactly once.
export function createFakeIdentity() {
  const sessions = new Map();
  const codes = new Map();
  const calls = [];
  const redeemHeaders = [];
  const uiRequests = [];
  const state = {rateLimited: false, unavailable: false, ui: 'ok'};
  const principal = (employeeNo, workspaceRole = 'USER') => ({
    workspaceId: WORKSPACE_ID, employeeId: `emp-${employeeNo}`, employeeNo, displayName: `員工${employeeNo}`,
    workspaceRole, isIdentityAdmin: false, emailVerified: true, isWorkspaceSuperAdmin: workspaceRole === 'SUPER_ADMIN',
    credentialVersion: 1, employeeRevision: 1
  });
  const reply = (status, data) => new Response(JSON.stringify(data), {status, headers: {'content-type': 'application/json'}});
  return {
    calls,
    sessions,
    redeemHeaders,
    uiRequests,
    state,
    // A ready-made Session for tests that are not about sign-in; returns the cookie header value.
    cookieFor(employeeNo = '0001', workspaceRole = 'USER') {
      const token = `cyid_${randomBytes(32).toString('hex')}`;
      sessions.set(token, principal(employeeNo, workspaceRole));
      return `cyis_session=${token}`;
    },
    issueCode(employeeNo = '0001') {
      const code = randomBytes(32).toString('base64url');
      codes.set(code, employeeNo);
      return code;
    },
    async fetch(request) {
      const path = new URL(request.url).pathname;
      calls.push(path);
      if (path === '/ui/account-menu/v1.js' || path === '/ui/side-nav/v1.js' || path === '/ui/theme-switch/v1.js') {
        uiRequests.push([...request.headers.keys()]);
        if (state.ui === 'down') throw new Error('provider down');
        if (state.ui === 'hang') return new Promise(() => {});
        if (state.ui === 'error') return reply(500, {});
        const headers = {'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'public, max-age=300', etag: '"menu-v1"', 'access-control-allow-origin': '*'};
        if (request.headers.get('if-none-match') === '"menu-v1"') return new Response(null, {status: 304, headers});
        return new Response('export const MENU = 1;', {status: 200, headers});
      }
      if (path === '/v1/identity/sso/handoff/redeem') {
        redeemHeaders.push(request.headers.get('x-identity-application'));
        if (state.rateLimited) return reply(429, {error: {code: 'AUTH_RATE_LIMITED'}});
        if (state.unavailable) return reply(503, {error: {code: 'IDENTITY_UNAVAILABLE'}});
        const {code} = await request.json();
        const employeeNo = codes.get(code);
        if (!employeeNo || request.headers.get('x-identity-application') !== APPLICATION_ID) return reply(401, {error: {code: 'SSO_HANDOFF_INVALID'}});
        codes.delete(code);
        const token = `cyid_${randomBytes(32).toString('hex')}`;
        sessions.set(token, principal(employeeNo));
        return reply(200, {ok: true, principal: principal(employeeNo), session: {token, expiresAt: new Date(Date.now() + 8 * 3600_000).toISOString()}});
      }
      const token = (request.headers.get('authorization') || '').replace(/^Bearer /, '');
      if (request.headers.get('x-identity-application') !== APPLICATION_ID) return reply(403, {error: {code: 'APPLICATION_ACCESS_DENIED'}});
      if (path === '/v1/identity/session/resolve') {
        const found = sessions.get(token);
        return found ? reply(200, {principal: found, session: {expiresAt: new Date(Date.now() + 8 * 3600_000).toISOString()}}) : reply(401, {error: {code: 'SESSION_INVALID'}});
      }
      if (path === '/v1/identity/logout') {
        sessions.delete(token);
        return reply(200, {ok: true});
      }
      return reply(404, {});
    }
  };
}

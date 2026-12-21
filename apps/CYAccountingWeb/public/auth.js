// Authentication navigation belongs to this module; callers only report server responses.
// Signing in happens at the CY Web portal; the Worker issues the redirect from this route.
const CYACC_SSO_START_URL = '/auth/sso/start';
const CYACC_SIGNED_OUT_URL = '/auth/sso/signed-out';
window.cyaccHandleAuthResponse = (response, data = {}) => {
  if (response.status !== 401 && data?.code !== 'AUTH_REQUIRED') return false;
  location.replace(CYACC_SSO_START_URL);
  return true;
};

let cyaccAuthStarted = false;

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', startCyaccAuth, { once: true });
} else {
  startCyaccAuth();
}

function startCyaccAuth() {
  if (cyaccAuthStarted) return;
  cyaccAuthStarted = true;

  const accountMenu = document.querySelector('#cyAccountMenu');
  const fallbackName = document.querySelector('#cyAccountFallbackName');
  const fallbackLogout = document.querySelector('#cyAccountFallbackLogout');
  const readOnlyNotice = document.querySelector('#readOnlyNotice');

  // The shared <cy-account-menu> only reports the click; logging out stays this App's own flow.
  let signingOut = false;
  async function signOut() {
    if (signingOut) return;
    signingOut = true;
    accountMenu?.setAttribute('signing-out', '');
    if (fallbackLogout) fallbackLogout.disabled = true;
    try {
      await fetchWithTimeout('/api/auth/logout', {
        method: 'POST',
        credentials: 'include',
        cache: 'no-store'
      }, 8_000);
    } finally {
      location.replace(CYACC_SIGNED_OUT_URL);
    }
  }
  accountMenu?.addEventListener('cy-account-logout', signOut);
  fallbackLogout?.addEventListener('click', signOut);

  window.cyaccSessionPromise = checkSessionFallback();
  window.cyaccSessionPromise
    .then(user => {
      window.cyaccCurrentUser = user;
      applyUser(user);
    })
    .catch(() => {});

  async function checkSessionFallback() {
    try {
      setBootStage('正在驗證帳號…');
      const response = await fetchWithTimeout('/api/auth/me', {
        cache: 'no-store',
        credentials: 'include'
      }, 8_000);
      const data = await response.json().catch(() => ({}));
      if (window.cyaccHandleAuthResponse(response, data)) {
        throw new Error('AUTH_REQUIRED');
      }
      if (!response.ok || data.ok === false) {
        throw new Error(data.error || '帳號服務目前無法驗證登入狀態。');
      }
      if (!validBootUser(data.user)) throw new Error('帳號資料格式不正確。');
      scheduleSessionExpiry(data.session?.expiresAt);
      return data.user;
    } catch (error) {
      if (String(error?.message || '') === 'AUTH_REQUIRED') throw error;
      const message = ['AbortError', 'TimeoutError'].includes(error?.name)
        ? '帳號驗證逾時，請重新整理後再試。'
        : (error?.message || '帳號服務目前無法驗證登入狀態。');
      setBootFailure(message);
      throw new Error(message);
    }
  }

  function scheduleSessionExpiry(expiresAt) {
    const deadline = Date.parse(expiresAt);
    if (!Number.isFinite(deadline)) return;
    // Use only CYID's expiry timestamp. This is navigation, not a second session policy.
    const checkExpiry = () => {
      const remaining = deadline - Date.now();
      if (remaining <= 0) { location.replace(CYACC_SSO_START_URL); return; }
      window.setTimeout(checkExpiry, Math.min(remaining, 2_147_483_647));
    };
    checkExpiry();
    window.addEventListener('pageshow', () => { if (Date.now() >= deadline) location.replace(CYACC_SSO_START_URL); });
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && Date.now() >= deadline) location.replace(CYACC_SSO_START_URL);
    });
  }

  function validBootUser(user) {
    return Boolean(
      user
      && /^\d{4}$/.test(String(user.employeeNo || ''))
      && ['USER', 'ADMIN', 'SUPER_ADMIN'].includes(String(user.role || ''))
    );
  }

  function applyUser(user) {
    const role = String(user.role || '');
    const displayName = String(user.name || user.employeeNo || '使用者');
    if (fallbackName) fallbackName.textContent = displayName;
    // Attributes only: the component derives the avatar, role label and colours itself.
    accountMenu?.setAttribute('role', role);
    accountMenu?.setAttribute('display-name', displayName);
    document.body.dataset.cyaccRole = role;
    if (user.canWriteAccounting === false || role === 'USER') {
      document.body.dataset.cyaccReadOnly = 'true';
      readOnlyNotice?.classList.remove('hidden');
      activateReadOnlyMobileLedger();
    } else {
      delete document.body.dataset.cyaccReadOnly;
      readOnlyNotice?.classList.add('hidden');
    }
  }

  function activateReadOnlyMobileLedger(attempt = 0) {
    if (!window.matchMedia('(max-width: 767px)').matches) return;
    const ledgerButton = document.querySelector('#mobileMainNav [data-mobile-page="ledger"]');
    if (ledgerButton) {
      ledgerButton.click();
      return;
    }
    if (attempt < 60) window.setTimeout(() => activateReadOnlyMobileLedger(attempt + 1), 50);
  }
}

function setBootStage(message) {
  const status = document.querySelector('#cyaccBootStatus');
  if (status) status.textContent = message;
}

function setBootFailure(message) {
  const status = document.querySelector('#cyaccBootStatus');
  document.body.classList.remove('cyacc-booting');
  document.body.classList.add('cyacc-boot-failed');
  if (status) {
    status.hidden = false;
    status.textContent = message;
  }
}

async function fetchWithTimeout(input, init = {}, timeoutMs = 8_000) {
  const controller = new AbortController();
  let timeoutId;
  const request = Promise.resolve().then(() => fetch(input, { ...init, signal: controller.signal }));
  const timeout = new Promise((_, reject) => {
    timeoutId = window.setTimeout(() => {
      controller.abort();
      const error = new Error('CYACC_BROWSER_TIMEOUT');
      error.name = 'TimeoutError';
      reject(error);
    }, timeoutMs);
  });

  try {
    return await Promise.race([request, timeout]);
  } finally {
    if (timeoutId !== undefined) window.clearTimeout(timeoutId);
  }
}

import fs from 'node:fs';
import {fileURLToPath} from 'node:url';
import path from 'node:path';
import {createD1} from './fake-d1.js';
import {createFakeIdentity, APPLICATION_ID, WORKSPACE_ID} from './fake-identity.js';

export const FETCHER_SECRET = 'test-secret';

const PUBLIC_DIR = fileURLToPath(new URL('../../public/', import.meta.url));
const TYPES = {'.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png'};

const ASSETS = {
  async fetch(request) {
    const file = path.join(PUBLIC_DIR, new URL(request.url).pathname);
    if (!file.startsWith(PUBLIC_DIR) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) return new Response('not found', {status: 404});
    return new Response(fs.readFileSync(file), {headers: {'content-type': TYPES[path.extname(file)] || 'application/octet-stream'}});
  }
};

// Stand-in for CY Web's PriceDeskReader entrypoint (Service Binding RPC). Tests put items and 調價紀錄 in `items` / `changes`
// and set `down` to simulate CY Web being unreachable. Prices are keyed by CY Web platform id (1 蝦皮, 2 momo, 3 酷澎).
export function createFakeCyweb() {
  const cyweb = {
    items: new Map(), changes: new Map(), down: false, calls: [],
    set(itemNo, {name = '商品 ' + itemNo, spec = '', unit = '個', active = true, prices = {}} = {}) {
      cyweb.items.set(itemNo, {itemNo, name, spec, unit, active, prices: {1: null, 2: null, 3: null, ...prices}});
    },
    binding: {
      async getItemByNo(itemNo) { cyweb.calls.push(['getItemByNo', itemNo]); if (cyweb.down) throw new Error('down'); return structuredClone(cyweb.items.get(itemNo) ?? null); },
      async getItemsByNos(itemNos) {
        cyweb.calls.push(['getItemsByNos', itemNos]);
        if (cyweb.down) throw new Error('down');
        return itemNos.map(no => cyweb.items.get(no)).filter(Boolean).map(x => structuredClone(x));
      },
      async getPriceChanges(itemNo) { cyweb.calls.push(['getPriceChanges', itemNo]); if (cyweb.down) throw new Error('down'); return structuredClone(cyweb.changes.get(itemNo) ?? []); }
    }
  };
  return cyweb;
}

export function createTestEnv() {
  const identity = createFakeIdentity();
  const DB = createD1();
  const cyweb = createFakeCyweb();
  return {
    identity, cyweb,
    env: {
      DB, ASSETS, IDENTITY: identity, CYWEB: cyweb.binding,
      CYID_APPLICATION_ID: APPLICATION_ID, CYID_WORKSPACE_ID: WORKSPACE_ID, CYWEB_PORTAL_URL: 'https://portal.example.test/',
      CYPD_FETCHER_URL: 'https://fetcher.example.test', CYPD_FETCHER_SECRET: FETCHER_SECRET
    }
  };
}

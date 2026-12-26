import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {createD1} from './support/fake-d1.js';

const MIGRATION = fs.readFileSync(new URL('../migrations/0011_read_reduction.sql', import.meta.url), 'utf8');
const BACKFILL = MIGRATION.slice(MIGRATION.indexOf('UPDATE tracked_products SET'), MIGRATION.indexOf(';', MIGRATION.indexOf('UPDATE tracked_products SET')) + 1);

test('0011 回填：最近一次查價狀態與各平台最後可用時間；沒查過的留空', () => {
  const {sqlite: db} = createD1();
  const product = id => db.prepare(`INSERT INTO tracked_products (id,name,model,attributes_json,package_quantity,package_unit,keyword,next_run_at,created_at,created_by,updated_at,updated_by)
    VALUES (?,?,?,'{}',1,'入','k',0,'t','x','t','x')`).run(id, id, 'm');
  product('a'); product('b');
  const run = (id, started, momo, feebee) => db.prepare(`INSERT INTO tracked_runs (id,product_id,started_at,finished_at,momo_status,feebee_status,trigger)
    VALUES (?,?,?,?,?,?,'schedule')`).run(crypto.randomUUID(), id, started, started + 'Z', momo, feebee);
  run('a', '2026-12-01', 'ok', 'blocked');
  run('a', '2026-12-08', 'no_match', 'ok');
  run('a', '2026-12-15', 'rate_limited', 'skipped');
  db.exec(BACKFILL);
  const row = id => db.prepare('SELECT last_momo_status m, last_feebee_status f, last_momo_ok_at mo, last_feebee_ok_at fo FROM tracked_products WHERE id=?').get(id);
  assert.deepEqual({...row('a')}, {m: 'rate_limited', f: 'skipped', mo: '2026-12-08Z', fo: '2026-12-08Z'});
  assert.deepEqual({...row('b')}, {m: null, f: null, mo: null, fo: null});
});

test('候選清單依分組有索引：清單只讀同規格／其他包裝那幾列', () => {
  const {sqlite: db} = createD1();
  const plan = db.prepare("EXPLAIN QUERY PLAN SELECT product_id, source, listing_key, price, grp, parsed_json FROM latest_candidates WHERE grp IN ('same','other') AND price IS NOT NULL").all();
  assert.match(plan.map(p => p.detail).join(' '), /idx_latest_candidates_grp/);
  const pending = db.prepare("EXPLAIN QUERY PLAN SELECT product_id, COUNT(*) n FROM latest_candidates WHERE grp='pending' GROUP BY product_id").all();
  assert.match(pending.map(p => p.detail).join(' '), /COVERING INDEX idx_latest_candidates_grp/);
});

// 不重新查價，用目前存著的賣場清單重新分組：改了規格、收到看圖的答案、或商品照換了的時候用。
import {flagsOf, judgmentOf, parsedOf} from './grouping.js';
import {groupCandidate, matchKey} from './photo-match.js';

export const asListing = row => ({source: row.source, key: row.listing_key, title: row.title, image: row.image});

// After the model, spec or package changes, the listings of the latest run are grouped again at once instead of waiting
// for the next run (清單第 14 項). Each write only lands if the product is at `revision` (for an edit: the update in the same
// batch did). With `untouched`, a listing that a person judged or a check rewrote after it was read here is left alone.
export async function regroupStatements(DB, id, product, revision, matches, {untouched = false} = {}) {
  const judgments = new Map((await DB.prepare('SELECT * FROM listing_judgments WHERE product_id=?').bind(id).all()).results
    .map(j => [matchKey(j.source, j.listing_key), judgmentOf(j)]));
  const rows = (await DB.prepare('SELECT source, listing_key, title, image, grp, parsed_json, run_id FROM latest_candidates WHERE product_id=?').bind(id).all()).results;
  const writes = [];
  for (const row of rows) {
    const result = groupCandidate(product, asListing(row), judgments.get(matchKey(row.source, row.listing_key)), flagsOf(JSON.parse(row.parsed_json)), matches);
    const parsed = JSON.stringify(parsedOf(result));
    if (result.group === 'own') {
      writes.push(DB.prepare(`DELETE FROM latest_candidates WHERE product_id=? AND source=? AND listing_key=?
        AND EXISTS(SELECT 1 FROM tracked_products WHERE id=? AND revision=? AND deleted_at IS NULL)`).bind(id, row.source, row.listing_key, id, revision));
      continue;
    }
    if (result.group === row.grp && parsed === row.parsed_json) continue;
    writes.push(DB.prepare(`UPDATE latest_candidates SET grp=?, parsed_json=? WHERE product_id=? AND source=? AND listing_key=?
      AND EXISTS(SELECT 1 FROM tracked_products WHERE id=? AND revision=? AND deleted_at IS NULL)${untouched ? ' AND run_id=? AND parsed_json=?' : ''}`)
      .bind(result.group, parsed, id, row.source, row.listing_key, id, revision, ...(untouched ? [row.run_id, row.parsed_json] : [])));
  }
  return writes;
}

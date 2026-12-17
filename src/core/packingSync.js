// 持ち物データの3-way merge。base = 前回同期した内容、local = この端末、remote = 中継。
// 片方だけが変えた所はその変更を採り、同じ欄を両方が変えたときはこの端末を採る。
// base が null（初めての同期）のときは、両方を合わせる。
import { emptyPacking, MAX_OPTIONS, MAX_ROWS, PACKAGE_NAMES } from './packing.js';

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const pick = (base, local, remote) => (same(local, base) ? remote : local);

// 行に「持ち物名 + 同名の何番目か」の鍵を付ける（行には id がないため）
function keyed(rows = []) {
  const seen = new Map();
  return new Map(rows.map((row) => {
    const n = seen.get(row.item) ?? 0;
    seen.set(row.item, n + 1);
    return [JSON.stringify([row.item, n]), row];
  }));
}

function mergeRows(base, local, remote, first) {
  const b = keyed(base), l = keyed(local), r = keyed(remote);
  const rows = [];
  for (const key of new Set([...r.keys(), ...l.keys()])) {
    const br = b.get(key), lr = l.get(key), rr = r.get(key);
    if (lr && rr) {
      rows.push(br ? {
        item: rr.item,
        count: pick(br.count, lr.count, rr.count),
        c1: pick(br.c1, lr.c1, rr.c1),
        c2: pick(br.c2, lr.c2, rr.c2),
      } : { ...rr, c1: lr.c1 || rr.c1, c2: lr.c2 || rr.c2 });
    } else if (first || !br) {
      rows.push({ ...(lr ?? rr) }); // 片方が足した行。base にあって片方に無い行は、削除
    }
  }
  return rows.slice(0, MAX_ROWS);
}

export function mergePacking(base, local, remote) {
  const first = base === null;
  const b = base ?? emptyPacking();

  const options = [...new Set([...remote.options, ...local.options])].filter((name) => {
    const inL = local.options.includes(name), inR = remote.options.includes(name);
    return (inL && inR) || !b.options.includes(name);
  }).slice(0, MAX_OPTIONS);

  const packages = {};
  for (const name of PACKAGE_NAMES) {
    const l = local.packages[name], r = remote.packages[name];
    packages[name] = first ? (r.length > 0 ? r : l) : pick(b.packages[name], l, r);
  }

  const lists = {};
  for (const id of new Set([...Object.keys(remote.lists), ...Object.keys(local.lists)])) {
    const startMs = (remote.lists[id] ?? local.lists[id]).startMs;
    const rows = mergeRows(b.lists[id]?.rows, local.lists[id]?.rows, remote.lists[id]?.rows, first);
    if (rows.length > 0) lists[id] = { startMs, rows };
  }
  return { options, lists, packages };
}

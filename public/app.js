'use strict';

const CW = 150, CH = 184;          // розмір картки
const COUPLE_GAP = 28;             // між подружжям
const UNIT_GAP = 72;               // між різними родинами в ряду
const SIB_GAP = 24;                // між братами й сестрами
const ROW_GAP = 96;                // між поколіннями
const PAD = 80;

const $ = (s) => document.querySelector(s);
const viewport = $('#viewport'), canvas = $('#canvas'), cardsEl = $('#cards'), linksEl = $('#links');

let people = [];
let byId = new Map();
let selectedId = null;
let layout = null, layoutKey = null;
// Експортований HTML: дані вбудовані у файл, редагування вимкнене.
const STATIC = window.RODOVID_STATIC || null;
if (STATIC) document.documentElement.classList.add('readonly');
const PRINT = !!(STATIC && STATIC.print);
// Режим порівняння версій (лише перегляд): { aName, bName, people, info, added, removed, changed }.
let compare = null;
// Підсвічений зв'язок між двома людьми: { a, b, steps: [{ from, to, type: 'U'|'D'|'S' }], nodes }.
let relation = null;
let pickFrom = null; // id першої людини, поки обираємо другу
// Дерево предків: { root, visible: Set } — показуємо лише видимих, решту розкриваємо кнопкою «+».
let focus = null;
const readOnly = () => !!STATIC || !!compare;
const storage = { get: (k) => { try { return localStorage.getItem(k); } catch { return null; } }, set: (k, v) => { try { localStorage.setItem(k, v); } catch {} } };
let flipped = STATIC && 'flipped' in STATIC ? !!STATIC.flipped : storage.get('rodovid.flipped') === '1';
const view = { x: 0, y: 0, s: 1 };
let firstLoad = true;

/* ---------------- helpers ---------------- */
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const year = (d) => { const m = String(d || '').match(/\d{4}/); return m ? m[0] : ''; };
const fullName = (p) => [p.lastName, p.firstName, p.patronymic].filter(Boolean).join(' ') || 'Без імені';
const shortName = (p) => [p.firstName, p.lastName].filter(Boolean).join(' ') || 'Без імені';
const initials = (p) => ((p.firstName || '')[0] || '') + ((p.lastName || '')[0] || '') || '?';
const birthKey = (p) => Number(year(p.birthDate)) || 9999;
const byBirth = (a, b) => birthKey(byId.get(a) || a) - birthKey(byId.get(b) || b);

function years(p) {
  const b = year(p.birthDate), d = year(p.deathDate);
  if (b && d) return `${b} – ${d}`;
  if (b) return `нар. ${b}`;
  if (d) return `† ${d}`;
  return p.deathDate ? '†' : '';
}

function avatar(p, cls = '') {
  if (p.photo) return `<img class="avatar ${cls}" src="${esc(p.photo)}" alt="">`;
  return `<div class="avatar ${cls} ${p.gender}">${esc(initials(p).toUpperCase())}</div>`;
}

function toast(msg, isError) {
  const t = $('#toast');
  t.textContent = msg;
  t.className = 'toast' + (isError ? ' error' : '');
  t.hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => (t.hidden = true), isError ? 5000 : 2200);
}

async function api(method, url, body) {
  if (window.RodovidCloud) return window.RodovidCloud.api(method, url, body);
  const r = await fetch(url, {
    method,
    headers: body ? { 'content-type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(d.error || 'Помилка ' + r.status);
  return d;
}

const parentsOf = (p) => [p.fatherId, p.motherId].filter((id) => id && byId.has(id));
const spousesOf = (p) => (p.spouseIds || []).filter((id) => byId.has(id));
const childrenOf = (id) => people.filter((q) => q.fatherId === id || q.motherId === id).map((q) => q.id).sort(byBirth);
function siblingsOf(p) {
  const ps = parentsOf(p);
  if (!ps.length) return [];
  return people.filter((q) => q.id !== p.id && parentsOf(q).some((x) => ps.includes(x))).map((q) => q.id).sort(byBirth);
}

/* ---------------- layout ---------------- */
// Вага прямої гілки впливає на порядок і вирівнювання, але не на склад сімей.
function computeLayout(direct = new Set()) {
  const hasKids = new Set(people.flatMap((q) => [q.fatherId, q.motherId]).filter(Boolean));
  const isolated = people.filter((p) => !parentsOf(p).length && !spousesOf(p).length && !hasKids.has(p.id))
    .sort((a, b) => fullName(a).localeCompare(fullName(b), 'uk'));
  const isoSet = new Set(isolated.map((p) => p.id));
  const tree = people.filter((p) => !isoSet.has(p.id))
    .sort((a, b) => String(a.id).localeCompare(String(b.id)));
  const sorted = [...tree].sort((a, b) => birthKey(a) - birthKey(b) || shortName(a).localeCompare(shortName(b), "uk"));

  const kids = new Map();
  for (const p of tree) for (const q of parentsOf(p)) { if (!kids.has(q)) kids.set(q, []); kids.get(q).push(p.id); }
  // Спільні батьки дитини вважаються парою, навіть якщо шлюб не позначено.
  const coparents = new Map();
  for (const p of tree) {
    const ps = parentsOf(p);
    if (ps.length !== 2) continue;
    for (const [a, b] of [[ps[0], ps[1]], [ps[1], ps[0]]]) {
      if (!coparents.has(a)) coparents.set(a, new Set());
      coparents.get(a).add(b);
    }
  }
  const isSpouse = (a, b) => spousesOf(byId.get(a)).includes(b);
  const partners = (id) => [...new Set([...spousesOf(byId.get(id)), ...(coparents.get(id) || [])])];

  // 1. Покоління за точними зв'язками: дитина рівно на рівень нижче батьків, пари — на одному рівні.
  //    Так брати, сестри й кузени опиняються в одному ряду.
  const gen = new Map();
  const steps = (id) => [
    ...parentsOf(byId.get(id)).map((q) => [q, -1]),
    ...(kids.get(id) || []).map((c) => [c, 1]),
    ...partners(id).map((s) => [s, 0]),
  ];
  for (const start of sorted) {
    if (gen.has(start.id)) continue;
    gen.set(start.id, 0);
    const comp = [start.id], queue = [start.id];
    while (queue.length) {
      const id = queue.shift();
      for (const [n, d] of steps(id)) {
        if (gen.has(n)) continue;
        gen.set(n, gen.get(id) + d);
        comp.push(n);
        queue.push(n);
      }
    }
    const mn = Math.min(...comp.map((id) => gen.get(id)));
    comp.forEach((id) => gen.set(id, gen.get(id) - mn));
  }
  // Якщо дані суперечливі (наприклад, шлюб між поколіннями) — все одно тримаємо дітей нижче батьків.
  for (let it = 0; it < tree.length * 3 + 10; it++) {
    let changed = false;
    const bump = (id, g) => { if (g > gen.get(id)) { gen.set(id, g); changed = true; } };
    for (const p of tree) {
      for (const q of parentsOf(p)) bump(p.id, gen.get(q) + 1);
      for (const s of partners(p.id)) bump(p.id, gen.get(s));
    }
    if (!changed) break;
  }

  // 2. Блоки: пара (або кілька шлюбів) в одному ряду.
  const unitOf = new Map();
  const units = [];
  for (const p of sorted) {
    if (unitOf.has(p.id)) continue;
    const g = gen.get(p.id);
    const comp = [], stack = [p.id], seen = new Set([p.id]);
    while (stack.length) {
      const id = stack.pop();
      comp.push(id);
      for (const s of partners(id)) if (!seen.has(s) && gen.get(s) === g) { seen.add(s); stack.push(s); }
    }
    let members;
    if (comp.length <= 2) {
      members = comp.sort((a, b) => (byId.get(a).gender === 'F') - (byId.get(b).gender === 'F'));
    } else {
      const hub = comp.reduce((a, b) => (partners(b).length > partners(a).length ? b : a));
      const rest = comp.filter((x) => x !== hub);
      const half = Math.ceil(rest.length / 2);
      members = [...rest.slice(0, half), hub, ...rest.slice(half)];
    }
    const u = { members, gen: g, w: members.length * CW + (members.length - 1) * COUPLE_GAP, x: 0, order: null, key: units.length };
    members.forEach((m) => unitOf.set(m, u));
    units.push(u);
  }

  // 3. Початковий порядок — обхід у глибину від предків.
  let seq = 0;
  const childUnits = (u) => {
    const ids = [...new Set(u.members.flatMap((m) => kids.get(m) || []))].sort(byBirth);
    return [...new Set(ids.map((id) => unitOf.get(id)))];
  };
  const visit = (u) => { if (u.order !== null) return; u.order = seq++; childUnits(u).forEach(visit); };
  [...units].sort((a, b) => a.gen - b.gen || a.key - b.key).forEach(visit);

  const rows = [];
  for (const u of units) (rows[u.gen] ||= []).push(u);
  rows.forEach((r) => r && r.sort((a, b) => a.order - b.order));

  // Сім'я походження блоку: батьки «кровного» члена (того, в кого найбільше братів/сестер).
  const parentKey = (id) => [...parentsOf(byId.get(id))].sort().join('|');
  const sibCount = new Map();
  for (const p of tree) { const key = parentKey(p.id); if (key) sibCount.set(key, (sibCount.get(key) || 0) + 1); }
  for (const u of units) {
    const blood = u.members.filter((m) => parentKey(m))
      .sort((a, b) => sibCount.get(parentKey(b)) - sibCount.get(parentKey(a)))[0];
    u.blood = blood || u.members[0];
    u.sib = blood ? parentKey(blood) : 'solo:' + u.key;
  }
  // «Клан» — групи, що мають спільного батька чи матір (зведені брати й сестри стоять поруч).
  const clanRoot = new Map();
  const find = (k) => { while (clanRoot.has(k) && clanRoot.get(k) !== k) k = clanRoot.get(k); return k; };
  for (const u of units) {
    const ps = u.sib.startsWith('solo:') ? [u.sib] : u.sib.split('|');
    for (const q of ps) { if (!clanRoot.has(q)) clanRoot.set(q, q); }
    for (const q of ps.slice(1)) clanRoot.set(find(q), find(ps[0]));
  }
  for (const u of units) u.clan = find(u.sib.split('|')[0]);

  const offset = (id) => { const u = unitOf.get(id); return u.members.indexOf(id) * (CW + COUPLE_GAP) + CW / 2 - u.w / 2; };
  const cx = (id) => unitOf.get(id).x + offset(id);
  const mean = (a) => a.reduce((s, v) => s + v, 0) / a.length;
  const parentX = (id) => { const ps = parentsOf(byId.get(id)); return ps.length ? mean(ps.map(cx)) : null; };

  function place(row, desired) {
    const n = row.length, L = [], R = [];
    const gap = (i, j) => (row[i].w + row[j].w) / 2 + (row[i].sib === row[j].sib ? SIB_GAP : UNIT_GAP);
    for (let i = 0; i < n; i++) L[i] = i ? Math.max(desired[i], L[i - 1] + gap(i - 1, i)) : desired[i];
    for (let i = n - 1; i >= 0; i--) R[i] = i < n - 1 ? Math.min(desired[i], R[i + 1] - gap(i, i + 1)) : desired[i];
    row.forEach((u, i) => (u.x = (L[i] + R[i]) / 2));
  }
  // Сортує ряд за бажаними позиціями (зі збереженням порядку при рівності) і розставляє.
  function arrange(g, desiredOf, reorder) {
    const row = rows[g];
    if (!row) return;
    const d = new Map(row.map((u) => [u, desiredOf(u)]));
    if (reorder) {
      // Брати й сестри — суцільною групою, від старшого до молодшого; групи — за бажаною позицією.
      const idx = new Map(row.map((u, i) => [u, i]));
      const grp = new Map();
      for (const u of row) { if (!grp.has(u.sib)) grp.set(u.sib, []); grp.get(u.sib).push(u); }
      const gd = new Map([...grp].map(([key, us]) => [key, mean(us.map((u) => d.get(u)))]));
      const gi = new Map([...grp].map(([key, us]) => [key, Math.min(...us.map((u) => idx.get(u)))]));
      const cg = new Map();
      for (const u of row) { if (!cg.has(u.clan)) cg.set(u.clan, []); cg.get(u.clan).push(d.get(u)); }
      const cd = new Map([...cg].map(([key, v]) => [key, mean(v)]));
      row.sort((a, b) => cd.get(a.clan) - cd.get(b.clan) || (a.clan < b.clan ? -1 : a.clan > b.clan ? 1 : 0)
        || gd.get(a.sib) - gd.get(b.sib) || gi.get(a.sib) - gi.get(b.sib)
        || (a.sib === b.sib ? byBirth(a.blood, b.blood) : 0) || idx.get(a) - idx.get(b));
      // Центруємо групу навколо її спільної бажаної позиції.
      for (const [key, us] of grp) {
        const ordered = row.filter((u) => u.sib === key);
        const total = ordered.reduce((s, u) => s + u.w, 0) + (ordered.length - 1) * SIB_GAP;
        let x = gd.get(key) - total / 2;
        for (const u of ordered) { d.set(u, x + u.w / 2); x += u.w + SIB_GAP; }
      }
    }
    place(row, row.map((u) => d.get(u)));
  }
  // Кожен із пари стає на бік своїх батьків.
  function orderMembersByParents(u) {
    if (u.members.length !== 2) return;
    const [a, b] = u.members;
    const ka = parentX(a), kb = parentX(b);
    if (ka === null && kb === null) return;
    const va = ka ?? u.x, vb = kb ?? u.x;
    if (va > vb) u.members = [b, a];
  }
  const fromParents = (u) => {
    const d = u.members.filter((m) => parentsOf(byId.get(m)).length).map((m) => parentX(m) - offset(m));
    return d.length ? mean(d) : u.x;
  };
  const fromChildren = (u) => {
    const withKids = u.members.filter((m) => kids.has(m));
    if (!withKids.length) return u.x;
    const ch = [...new Set(withKids.flatMap((m) => kids.get(m)))];
    // Додаткова вага утримує батьків ближче до дитини на прямій лінії.
    const main = ch.filter((id) => direct.has(id));
    const target = main.length
      ? (mean(ch.map(cx)) + mean(main.map(cx))) / 2 : mean(ch.map(cx));
    return target - mean(withKids.map(offset));
  };
  const topDown = (reorder) => {
    for (let g = 1; g < rows.length; g++) {
      if (!rows[g]) continue;
      if (reorder) rows[g].forEach(orderMembersByParents);
      arrange(g, fromParents, reorder);
    }
  };
  const bottomUp = (reorder) => { for (let g = rows.length - 2; g >= 0; g--) arrange(g, fromChildren, reorder); };

  rows.forEach((r) => r && place(r, r.map(() => 0)));
  for (let i = 0; i < 8; i++) { topDown(true); bottomUp(true); }
  for (let i = 0; i < 6; i++) { topDown(false); bottomUp(false); }

  // Групи «батьки → діти».
  const groups = new Map();
  for (const p of tree) {
    const ps = parentsOf(p);
    if (!ps.length) continue;
    const key = [...ps].sort().join('|');
    if (!groups.has(key)) groups.set(key, { parents: ps, children: [] });
    groups.get(key).children.push(p.id);
  }

  // Геометрія ліній; px — центр картки по X, py — верх картки.
  function buildEdges(px, py) {
    const paths = [], H = [], V = [];
    const hs = (y, x1, x2, g) => { if (Math.abs(x2 - x1) > 0.5) H.push({ y, a: Math.min(x1, x2), b: Math.max(x1, x2), g }); };
    const vs = (x, y1, y2, g) => V.push({ x, a: Math.min(y1, y2), b: Math.max(y1, y2), g });
    let gi = 0;
    for (const u of units) {
      for (let i = 0; i < u.members.length - 1; i++) {
        const a = u.members[i], b = u.members[i + 1];
        const spouse = isSpouse(a, b);
        if (!spouse && !(coparents.get(a) || new Set()).has(b)) continue;
        const y = py(a) + CH / 2, x1 = px(a) + CW / 2, x2 = px(b) - CW / 2;
        hs(y, x1, x2, 's' + gi++);
        paths.push({ d: `M${x1} ${y}H${x2}`, cls: spouse ? 'spouse' : 'partner', ids: [a, b] });
      }
    }
    // Шини різних сімей в одному проміжку — на різних висотах, щоб не зливались.
    const gs = [...groups.values()].map(({ parents, children }) => {
      const sameUnit = parents.length === 2 && unitOf.get(parents[0]) === unitOf.get(parents[1])
        && Math.abs(unitOf.get(parents[0]).members.indexOf(parents[0]) - unitOf.get(parents[1]).members.indexOf(parents[1])) === 1;
      const ox = mean(parents.map(px));
      const xs = [ox, ...children.map(px), ...(sameUnit ? [] : parents.map(px))];
      return { parents, children, sameUnit, ox, top: Math.max(...parents.map(py)) + CH, a: Math.min(...xs), b: Math.max(...xs) };
    });
    const byTop = new Map();
    for (const g of gs) { if (!byTop.has(g.top)) byTop.set(g.top, []); byTop.get(g.top).push(g); }
    for (const list of byTop.values()) {
      // Порядок шин по висоті: для кожної пари, що накладається, рахуємо, скільки перетинів дасть «i вище j»:
      // спуски до дітей i проходять крізь шину j, а стовбур j — крізь шину i. Обираємо порядок із мінімумом.
      const n = list.length;
      const overlap = (p, q) => p.a < q.b + 16 && q.a < p.b + 16;
      const inside = (x, g) => x > g.a + 1 && x < g.b - 1;
      list.forEach((g) => {
        g.drops = g.children.map(px);
        g.trunks = g.sameUnit ? [g.ox] : g.parents.map(px);
      });
      const cost = list.map((p) => list.map((q) => (p === q || !overlap(p, q) ? 0
        : p.drops.filter((x) => inside(x, q)).length + q.trunks.filter((x) => inside(x, p)).length)));
      const idx = new Map(list.map((g, i) => [g, i]));
      const order = [...list].sort((p, q) => (q.b - q.a) - (p.b - p.a) || p.a - q.a);
      if (n > 1) {
        // Кожну шину переставляємо на найкраще місце в порядку (лінійний прохід з накопиченням ціни).
        for (let pass = 0; pass < 4; pass++) {
          let moved = false;
          for (const g of [...order]) {
            const i0 = order.indexOf(g);
            order.splice(i0, 1);
            const gi = idx.get(g);
            let c = order.reduce((s, o) => s + cost[gi][idx.get(o)], 0);
            let bestK = 0, bestC = c, origC = null;
            for (let k = 0; k <= order.length; k++) {
              if (k > 0) { const o = idx.get(order[k - 1]); c += cost[o][gi] - cost[gi][o]; }
              if (k === i0) origC = c;
              if (c < bestC) { bestC = c; bestK = k; }
            }
            const k = origC !== null && origC <= bestC ? i0 : bestK;
            order.splice(k, 0, g);
            if (k !== i0) moved = true;
          }
          if (!moved) break;
        }
      }
      // Рівні: кожна шина — нижче за всі попередні в порядку, з якими вона накладається.
      let levels = 0;
      order.forEach((g, i) => {
        g.level = 0;
        for (let k = 0; k < i; k++) if (overlap(order[k], g)) g.level = Math.max(g.level, order[k].level + 1);
        levels = Math.max(levels, g.level + 1);
      });
      const step = Math.min(12, (ROW_GAP - 30) / Math.max(1, levels - 1));
      for (const g of list) g.busY = g.top + ROW_GAP / 2 + (g.level - (levels - 1) / 2) * step;
    }
    for (const g of gs) {
      const key = 'g' + gi++;
      const { parents, children, ox, busY } = g;
      let trunk;
      if (g.sameUnit) {
        const y0 = py(parents[0]) + CH / 2;
        trunk = `M${ox} ${y0}V${busY}`;
        vs(ox, y0, busY, key);
      } else {
        parents.forEach((id) => { vs(px(id), py(id) + CH, busY, key); hs(busY, px(id), ox, key); });
      }
      if (g.sameUnit) paths.push({ d: trunk, ids: parents, children });
      // Окремий відрізок від кожного з батьків — щоб можна було підсвітити лише одного.
      else parents.forEach((id) => paths.push({ d: `M${px(id)} ${py(id) + CH}V${busY}H${ox}`, ids: parents, children, via: id }));
      for (const c of children) {
        paths.push({ d: `M${ox} ${busY}H${px(c)}V${py(c)}`, ids: [...parents, c], child: c });
        hs(busY, ox, px(c), key);
        vs(px(c), busY, py(c), key);
      }
    }
    return { paths, H, V };
  }

  // Оцінка: перетини ліній (головне) + накладання шин + загальна довжина.
  // Лінії групуються за смугами висоти, тож порівнюються лише ті, що можуть перетнутись.
  const rowY = (id) => gen.get(id) * (CH + ROW_GAP);
  const BAND = (CH + ROW_GAP) / 2;
  let lastCross = 0;
  function score() {
    const { H, V } = buildEdges(cx, rowY);
    const hb = new Map();
    let cross = 0, len = 0;
    for (const h of H) {
      len += h.b - h.a;
      const k = Math.floor(h.y / BAND);
      if (!hb.has(k)) hb.set(k, []);
      hb.get(k).push(h);
    }
    for (const v of V) {
      for (let k = Math.floor(v.a / BAND); k <= Math.floor(v.b / BAND); k++) {
        const list = hb.get(k);
        if (list) for (const h of list) if (h.g !== v.g && v.x > h.a + 1 && v.x < h.b - 1 && h.y > v.a + 1 && h.y < v.b - 1) cross++;
      }
    }
    for (const list of hb.values()) for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) {
      const p = list[i], q = list[j];
      if (p.g !== q.g && Math.abs(p.y - q.y) < 2 && Math.min(p.b, q.b) - Math.max(p.a, q.a) > 1) cross++;
    }
    lastCross = cross;
    let mainSpan = 0;
    for (const id of direct) {
      if (!unitOf.has(id)) continue;
      const x = parentX(id);
      if (x !== null) mainSpan += Math.abs(cx(id) - x);
    }
    return cross * 100000 + len + mainSpan * 2 + inversions() * 3000;
  }
  // Брати й сестри бажано від старшого до молодшого (невідомий рік — без штрафу).
  function inversions() {
    let n = 0;
    for (const row of rows) {
      if (!row) continue;
      for (let i = 0; i < row.length; i++) for (let j = i + 1; j < row.length; j++) {
        if (row[i].sib !== row[j].sib) continue;
        const a = birthKey(byId.get(row[i].blood)), b = birthKey(byId.get(row[j].blood));
        if (a < 9999 && b < 9999 && a > b) n++;
      }
    }
    return n;
  }

  // 3a. Оптимізація порядку (без координат): перетини між сусідніми рядами рахуються комбінаторно — швидко,
  //     тож перебір сходиться повністю навіть для великих дерев.
  const famGroups = new Map();
  for (const p of tree) {
    const ps = parentsOf(p);
    if (!ps.length) continue;
    const key = [...ps].sort().join('|');
    if (!famGroups.has(key)) famGroups.set(key, { parents: ps, children: [] });
    famGroups.get(key).children.push(p.id);
  }
  const famList = [...famGroups.values()];
  // Ребра «батьки → дитина», згруповані за рядом дитини; для кожного ряду — які проміжки він зачіпає.
  const gapEdges = new Map(), touches = new Map();
  const touch = (g, gap) => { if (!touches.has(g)) touches.set(g, new Set()); touches.get(g).add(gap); };
  famList.forEach((f) => f.children.forEach((c) => {
    const g = gen.get(c);
    if (!gapEdges.has(g)) gapEdges.set(g, []);
    gapEdges.get(g).push([f.parents, c]);
    touch(g, g);
    f.parents.forEach((q) => touch(gen.get(q), g));
  }));
  const slot = new Map();
  const setSlots = (g) => rows[g] && rows[g].forEach((u, i) => u.members.forEach((m, j) => slot.set(m, i + (j + 0.5) / u.members.length)));
  const bkOf = new Map(units.map((u) => [u, birthKey(byId.get(u.blood))]));
  // Кількість пар (a,b), що перетинаються: сортуємо за батьками й рахуємо інверсії за дітьми злиттям — O(n log n).
  // Діти однієї родини мають однакову позицію батьків, тож між собою не рахуються.
  function countCross(arr) {
    let n = 0;
    const tmp = new Array(arr.length);
    const sort = (lo, hi) => {
      if (hi - lo < 2) return;
      const mid = (lo + hi) >> 1;
      sort(lo, mid); sort(mid, hi);
      let i = lo, j = mid, k = lo;
      while (i < mid && j < hi) {
        if (arr[j][1] < arr[i][1]) { n += mid - i; tmp[k++] = arr[j++]; } else tmp[k++] = arr[i++];
      }
      while (i < mid) tmp[k++] = arr[i++];
      while (j < hi) tmp[k++] = arr[j++];
      for (let t = lo; t < hi; t++) arr[t] = tmp[t];
    };
    sort(0, arr.length);
    return n;
  }
  function gapCost(gap) {
    const es = gapEdges.get(gap);
    if (!es) return 0;
    let spread = 0;
    const arr = es.map(([ps, c]) => {
      let pa = 0;
      for (const q of ps) pa += slot.get(q);
      pa /= ps.length;
      const y = slot.get(c);
      spread += Math.abs(pa - y) * (direct.has(c) ? 3 : 1);
      return [pa, y];
    });
    arr.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    return countCross(arr) * 1000 + spread;
  }
  function rowInversions(g) {
    const row = rows[g];
    let n = 0;
    for (let i = 0; i < row.length; i++) {
      const a = bkOf.get(row[i]);
      if (a === 9999) continue;
      for (let j = i + 1; j < row.length; j++) {
        if (row[i].sib !== row[j].sib) continue;
        const b = bkOf.get(row[j]);
        if (b < 9999 && a > b) n++;
      }
    }
    return n;
  }
  // Вартість, що залежить від порядку в ряду g: перетини й розкид на сусідніх проміжках + старшинство братів і сестер.
  function localCost(g) {
    let v = rowInversions(g) * 30;
    for (const gap of touches.get(g) || []) v += gapCost(gap);
    return v;
  }

  if (tree.length > 2) {
    rows.forEach((r, g) => setSlots(g));
    const blocksOf = (row) => {
      const bl = [];
      for (const u of row) {
        const last = bl[bl.length - 1];
        if (last && last[0].sib === u.sib) last.push(u); else bl.push([u]);
      }
      return bl;
    };
    const until = performance.now() + (window.__layoutBudget || 250);
    let timeUp = false;
    const tryOrder = (g, change, cur) => {
      if (timeUp || (timeUp = performance.now() > until)) return cur;
      const row = rows[g], saved = [...row], mem = row.map((u) => [...u.members]);
      change();
      setSlots(g);
      const v = localCost(g);
      if (v < cur - 1e-6) return v;
      row.splice(0, row.length, ...saved);
      row.forEach((u, i) => (u.members = mem[i]));
      setSlots(g);
      return cur;
    };
    for (let pass = 0; pass < 40 && !timeUp; pass++) {
      let improved = false;
      for (let g = 0; g < rows.length && !timeUp; g++) {
        const row = rows[g];
        if (!row) continue;
        const start = localCost(g);
        let best = start;
        const nb = blocksOf(row).length;
        for (let i = 0; i < nb; i++) for (let j = 0; j < nb; j++) {
          if (i === j) continue;
          best = tryOrder(g, () => {
            const bl = blocksOf(row);
            const [blk] = bl.splice(i, 1);
            bl.splice(j, 0, blk);
            row.splice(0, row.length, ...bl.flat());
          }, best);
        }
        const bl = blocksOf(row);
        for (let b = 0; b < bl.length; b++) {
          const n = bl[b].length;
          for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) {
            if (i === j) continue;
            best = tryOrder(g, () => {
              const blk = blocksOf(row)[b];
              const at = row.indexOf(blk[0]);
              const [u] = blk.splice(i, 1);
              blk.splice(j, 0, u);
              row.splice(at, blk.length, ...blk);
            }, best);
          }
        }
        for (const u of row) if (u.members.length > 1) best = tryOrder(g, () => u.members.reverse(), best);
        if (best < start - 0.5) improved = true;
      }
      if (!improved) break;
    }
    rows.forEach((r) => r && place(r, r.map(() => 0)));
    for (let i = 0; i < 4; i++) { topDown(false); bottomUp(false); }
  }
  // 3b. Локальний пошук: переставляємо групи братів/сестер і місця в парах, поки зменшуються перетини.
  if (tree.length > 2) {
    const base = units.map((u) => u.x);
    const evaluate = () => {
      units.forEach((u, i) => (u.x = base[i]));
      for (let i = 0; i < 6; i++) { topDown(false); bottomUp(false); }
      return score();
    };
    const save = () => ({ rows: rows.map((r) => r && [...r]), mem: units.map((u) => [...u.members]) });
    const load = (s) => {
      s.rows.forEach((r, g) => r && rows[g].splice(0, rows[g].length, ...r));
      units.forEach((u, i) => (u.members = [...s.mem[i]]));
    };
    const blocksOf = (row) => {
      const bl = [];
      for (const u of row) {
        const last = bl[bl.length - 1];
        if (last && last[0].sib === u.sib) last.push(u); else bl.push([u]);
      }
      return bl;
    };
    const moveBlock = (row, i, j) => {
      const bl = blocksOf(row);
      const [blk] = bl.splice(i, 1);
      bl.splice(j, 0, blk);
      row.splice(0, row.length, ...bl.flat());
    };
    const moveWithin = (row, b, i, j) => {
      const blk = blocksOf(row)[b];
      const start = row.indexOf(blk[0]);
      const [u] = blk.splice(i, 1);
      blk.splice(j, 0, u);
      row.splice(start, blk.length, ...blk);
    };
    // Ряди нижче g: групи стабільно сортуються за середнім місцем батьків у ряду вище.
    const repairBelow = (g) => {
      for (let k = g + 1; k < rows.length; k++) {
        if (!rows[k] || !rows[k - 1]) continue;
        const slot = new Map();
        rows[k - 1].forEach((u, i) => u.members.forEach((m, j) => slot.set(m, i + j / u.members.length)));
        let prev = -Infinity;
        const keyed = blocksOf(rows[k]).map((blk, i) => {
          const ps = blk.flatMap((u) => u.members.flatMap((m) => parentsOf(byId.get(m)))).filter((q) => slot.has(q));
          prev = ps.length ? mean(ps.map((q) => slot.get(q))) : prev;
          return { blk, key: prev, i };
        });
        keyed.sort((p, q) => p.key - q.key || p.i - q.i);
        rows[k].splice(0, rows[k].length, ...keyed.flatMap((x) => x.blk));
      }
    };
    // Застосовує зміну (сам по собі і з підлаштуванням рядів нижче); лишає кращий варіант, якщо він кращий за поточний.
    const deadline = performance.now() + (window.__layoutBudget || 250);
    const tryChange = (change, cur, g) => {
      if (performance.now() > deadline) return cur;
      const s = save();
      change();
      const v1 = evaluate();
      const s1 = save();
      repairBelow(g);
      const v2 = evaluate();
      if (v2 < cur - 0.5 && v2 <= v1) return v2;
      if (v1 < cur - 0.5) { load(s1); return v1; }
      load(s);
      return cur;
    };
    const polishRow = (g, cur) => {
      const row = rows[g];
      if (!row) return cur;
      const nb = blocksOf(row).length;
      for (let i = 0; i < nb; i++) for (let j = 0; j < nb; j++) if (i !== j) cur = tryChange(() => moveBlock(row, i, j), cur, g);
      const bl = blocksOf(row);
      for (let b = 0; b < bl.length; b++) {
        const n = bl[b].length;
        for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) if (i !== j) cur = tryChange(() => moveWithin(row, b, i, j), cur, g);
      }
      for (const u of row) if (u.members.length === 2) cur = tryChange(() => u.members.reverse(), cur, g);
      return cur;
    };

    let best = evaluate();
    for (let pass = 0; pass < 6; pass++) {
      const before = best;
      for (let g = 0; g < rows.length; g++) best = polishRow(g, best);
      if (best >= before - 0.5) break;
    }    evaluate();
  }
  const pos = new Map();
  const minX = units.length ? Math.min(...units.map((u) => u.x - u.w / 2)) : 0;
  let maxX = 0, maxY = 0;
  for (const p of tree) {
    const x = cx(p.id) - CW / 2 - minX + PAD;
    const y = gen.get(p.id) * (CH + ROW_GAP) + PAD;
    pos.set(p.id, { x, y, cx: x + CW / 2 });
    maxX = Math.max(maxX, x + CW); maxY = Math.max(maxY, y + CH);
  }

  // 4. Лінії.
  let { paths } = buildEdges((id) => pos.get(id).cx, (id) => pos.get(id).y);

  const mirrorH = tree.length ? PAD + maxY : 0;


  // 5. Люди без жодних зв'язків — окремим блоком під деревом.
  const labels = [];
  if (isolated.length) {
    const top = (tree.length ? maxY + ROW_GAP : PAD) + 30;
    const perRow = Math.max(4, Math.floor((Math.max(maxX, 0) - PAD + UNIT_GAP) / (CW + UNIT_GAP)));
    labels.push({ x: PAD, y: top - 18, text: 'Зв\'язок із деревом не встановлено' });
    isolated.forEach((p, i) => {
      const x = PAD + (i % perRow) * (CW + UNIT_GAP);
      const y = top + Math.floor(i / perRow) * (CH + 40);
      pos.set(p.id, { x, y, cx: x + CW / 2 });
      maxX = Math.max(maxX, x + CW); maxY = Math.max(maxY, y + CH);
    });
  }

  const cost = tree.length > 2 ? score() : 0;
  return { pos, paths, labels, width: maxX + PAD, height: maxY + PAD, cost, crossings: lastCross, mirrorH, isolated: isolated.map((p) => p.id) };
}

/* ---------------- фонове уточнення розкладки ---------------- */
// Швидка розкладка показується одразу, а глибший пошук мінімуму перетинів іде у фоновому потоці (Web Worker),
// не гальмуючи екран. Найкращий результат кешується в браузері для цих самих даних.
const DEEP_BUDGET = 4000;
try { localStorage.removeItem('rodovid.layout'); } catch {}
let layoutWorker = null;
const hashKey = (s) => { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return (h >>> 0).toString(36) + ':' + s.length; };
const packLayout = (L) => JSON.stringify({ ...L, pos: [...L.pos] });
const unpackLayout = (s) => { const L = JSON.parse(s); L.pos = new Map(L.pos); return L; };

function cachedLayout(key) {
  if (PRINT) return null;
  const c = readLayoutCache().find((e) => e.h === hashKey(key));
  try { return c ? Object.assign(unpackLayout(c.l), { deep: true }) : null; } catch { return null; }
}
function readLayoutCache() {
  try { const c = JSON.parse(storage.get('rodovid.layouts') || '[]'); return Array.isArray(c) ? c : []; } catch { return []; }
}
function saveLayoutCache(key, L) {
  const h = hashKey(key);
  const list = [{ h, l: packLayout(L) }, ...readLayoutCache().filter((e) => e.h !== h)].slice(0, 6);
  try { localStorage.setItem('rodovid.layouts', JSON.stringify(list)); }
  catch { try { localStorage.setItem('rodovid.layouts', JSON.stringify(list.slice(0, 1))); } catch { /* немає місця */ } }
}

function getLayoutWorker() {
  if (layoutWorker !== null) return layoutWorker;
  try {
    const helpers = { year, fullName, shortName, birthKey, byBirth, parentsOf, spousesOf };
    const src = [
      'const window = self;',
      `const CW = ${CW}, CH = ${CH}, COUPLE_GAP = ${COUPLE_GAP}, UNIT_GAP = ${UNIT_GAP}, SIB_GAP = ${SIB_GAP}, ROW_GAP = ${ROW_GAP}, PAD = ${PAD};`,
      'let people = [], byId = new Map();',
      ...Object.entries(helpers).map(([n, fn]) => `const ${n} = ${fn.toString()};`),
      computeLayout.toString(),
      'self.onmessage = (e) => { const d = e.data; people = d.people; byId = new Map(people.map((p) => [p.id, p])); ',
      '  self.__layoutBudget = d.budget; postMessage({ key: d.key, layout: computeLayout(new Set(d.direct)) }); };',
    ].join('\n');
    layoutWorker = new Worker(URL.createObjectURL(new Blob([src], { type: 'text/javascript' })));
    layoutWorker.onmessage = (e) => {
      layoutWorker.busy = false;
      const { key, layout: L } = e.data;
      if (key !== layoutKey || !baseLayout) return;
      L.deep = true;
      L.pos = new Map(L.pos);
      const better = L.crossings < baseLayout.crossings ||
        (L.crossings === baseLayout.crossings && L.cost < baseLayout.cost - 1);
      if (better || !baseLayout.deep) saveLayoutCache(key, better ? L : baseLayout);
      baseLayout.deep = true;
      if (better) {
        const anchor = selectedId || focus?.root || lineRoot;
        const before = layout.pos.get(anchor);
        setBaseLayout(L);
        const after = layout.pos.get(anchor);
        if (before && after) {
          view.x += (before.x - after.x) * view.s;
          view.y += (before.y - after.y) * view.s;
          applyView();
        }
        render();
      }
    };
    layoutWorker.onerror = () => { layoutWorker = false; };
  } catch { layoutWorker = false; }
  return layoutWorker;
}

function requestDeepLayout(key, direct) {
  if (PRINT || (baseLayout && baseLayout.deep)) return;
  // Попередній розрахунок застарів — зупиняємо його, щоб не стояти в черзі.
  if (layoutWorker && layoutWorker.busy) { layoutWorker.terminate(); layoutWorker = null; }
  const w = getLayoutWorker();
  if (!w) return;
  const lite = people.map(({ id, fatherId, motherId, spouseIds, gender, birthDate, firstName, lastName, patronymic }) =>
    ({ id, fatherId, motherId, spouseIds, gender, birthDate, firstName, lastName, patronymic }));
  w.busy = true;
  w.postMessage({ key, people: lite, direct: [...direct], budget: DEEP_BUDGET });
}

// Перевернутий вигляд (наймолодші зверху) — дзеркало тієї ж розкладки, тож оптимізація спільна для обох напрямків.
function mirrorLayout(L) {
  if (!L.mirrorH) return L;
  const T = L.mirrorH, iso = new Set(L.isolated || []);
  const pos = new Map([...L.pos].map(([id, q]) => [id, iso.has(id) ? q : { ...q, y: T - q.y - CH }]));
  const fy = (y) => +(T - y).toFixed(1);
  const paths = L.paths.map((p) => ({
    ...p,
    d: p.d.replace(/M(-?[\d.]+) (-?[\d.]+)/g, (_, x, y) => `M${x} ${fy(+y)}`).replace(/V(-?[\d.]+)/g, (_, y) => `V${fy(+y)}`),
  }));
  return { ...L, pos, paths };
}
let baseLayout = null, shownFlip = null;
function setBaseLayout(L) { baseLayout = L; layout = flipped ? mirrorLayout(L) : L; shownFlip = flipped; }

// Вибір зберігається лише в цьому браузері. Порожній рядок вимикає акцент.
const lineKey = 'rodovid.lineRoot';
let lineRoot = null;
function chooseRoot() {
  const saved = storage.get(lineKey);
  if (PRINT || saved === '') return null;
  if (saved && byId.has(saved)) return saved;
  // За замовчуванням — людина з найбільшою кількістю відомих предків.
  const parents = new Set(people.flatMap(parentsOf));
  let best = null, count = 0;
  for (const p of people) {
    if (parents.has(p.id)) continue;
    const n = ancestorsOf(p.id).size;
    if (n > count) { best = p.id; count = n; }
  }
  return best;
}

function pinLine(id) {
  clearRelation(false);
  selectedId = null;
  $('#panel').hidden = true;
  lineRoot = id;
  storage.set(lineKey, id || '');
  render();
  if (id) {
    fitNodes([id, ...ancestorsOf(id)]);
    if (view.s < 0.35) centerOn(id);
  }
  else fit();
}

$('#lineClear').onclick = () => pinLine(null);
$('#lineHome').onclick = () => {
  closePanel();
  centerOn(lineRoot);
};

/* ---------------- render ---------------- */
function render() {
  if (!focus) return renderTree(null);
  // Кількість прихованих родичів рахуємо на повних даних, а малюємо лише видимих.
  const hidden = new Map([...focus.visible].filter((id) => byId.has(id)).map((id) => [id, hiddenRelatives(id).length]));
  const P = people, B = byId;
  people = P.filter((p) => focus.visible.has(p.id));
  byId = new Map(people.map((p) => [p.id, p]));
  try { renderTree(hidden); } finally { people = P; byId = B; }
}

function renderTree(hidden) {
  $('#empty').hidden = people.length > 0;
  const root = focus?.root || lineRoot;
  const direct = root && byId.has(root) ? ancestorsOf(root, new Set([root])) : new Set();
  const key = 'line-v2:' + JSON.stringify(root) + JSON.stringify(people.map((p) => [p.id, p.fatherId, p.motherId, p.spouseIds, p.gender, p.birthDate, p.firstName, p.lastName, p.patronymic]));
  if (key !== layoutKey) { setBaseLayout(cachedLayout(key) || computeLayout(direct)); layoutKey = key; requestDeepLayout(key, direct); }
  else if (shownFlip !== flipped) setBaseLayout(baseLayout);
  linksEl.setAttribute('width', layout.width);
  linksEl.setAttribute('height', layout.height);
  if (relation && (!byId.has(relation.a) || (relation.b && !byId.has(relation.b)))) clearRelation(false);
  const relNodes = relation ? new Set(relation.nodes) : null;
  const accent = direct.size && !relation && !pickFrom && !compare;
  $('#lineBar').hidden = !accent || !!focus;
  if (accent) $('#lineHome').textContent = 'Пряма лінія · ' + shortName(byId.get(root));
  // Шлюб не є доказом споріднення. Підсвічуємо тільки спільних батьків прямої дитини.
  const pairs = new Set();
  for (const id of direct) {
    const ps = parentsOf(byId.get(id));
    if (ps.length === 2) pairs.add(JSON.stringify(ps.sort()));
  }
  const onLine = (p) => p.cls ? pairs.has(JSON.stringify([...p.ids].sort()))
    : p.children ? p.children.some((id) => direct.has(id)) : direct.has(p.child);
  const tagged = layout.paths.map((p) => ({ p, rel: !!relation && isRelationPath(p), main: !!accent && onLine(p) }));
  tagged.sort((x, y) => x.rel - y.rel || x.main - y.main); // підсвічені лінії — поверх інших
  document.documentElement.classList.toggle('relating', !!relation);
  linksEl.innerHTML = tagged
    .map(({ p, rel, main }) => `<path d="${p.d}" class="${p.cls || ''}${rel ? ' rel' : main ? ' direct' : selectedId && !relation && p.ids.includes(selectedId) ? ' hl' : ''}"/>`)
    .join('') + layout.labels.map((l) => `<text x="${l.x}" y="${l.y}">${esc(l.text)}</text>`).join('');
  cardsEl.innerHTML = people.map((p) => {
    const { x, y } = layout.pos.get(p.id);
    const cls = ['card', p.gender, p.deathDate ? 'deceased' : '', p.id === selectedId ? 'selected' : '', p._diff ? 'diff-' + p._diff : '',
      accent ? (p.id === root ? 'direct origin' : direct.has(p.id) ? 'direct' : 'collateral') : '',
      relNodes && relNodes.has(p.id) ? 'on-path' : '', relation && (p.id === relation.a || p.id === relation.b) ? 'rel-end' : ''].join(' ');
    return `<div class="${cls}" data-id="${p.id}" style="left:${x}px;top:${y}px">
      ${avatar(p)}
      <div class="name">${esc(p.firstName || 'Без імені')}</div>
      ${p.patronymic ? `<div class="patronymic">${esc(p.patronymic)}</div>` : ''}
      <div class="surname">${esc(p.lastName)}</div>
      <div class="years">${esc(years(p))}</div>
      ${hidden && hidden.get(p.id) ? `<button class="expand" data-expand="${p.id}" title="Показати родичів">+${hidden.get(p.id)}</button>` : ''}
    </div>`;
  }).join('');
}

// Режим друку в PDF: усе дерево на одній сторінці точно свого розміру.
function preparePrint() {
  if (!baseLayout.deep) { window.__layoutBudget = DEEP_BUDGET; setBaseLayout(computeLayout()); window.__layoutBudget = 0; render(); }
  document.documentElement.classList.add('print');
  const k = Math.min(1, 18000 / layout.width, 18000 / layout.height);
  const w = Math.ceil(layout.width * k), h = Math.ceil(layout.height * k);
  canvas.style.transform = k < 1 ? `scale(${k})` : 'none';
  viewport.style.width = w + 'px';
  viewport.style.height = h + 'px';
  const title = document.createElement('div');
  title.className = 'print-title';
  title.textContent = `Родовід · ${STATIC.exportedAt || ''}`;
  viewport.appendChild(title);
  const st = document.createElement('style');
  st.textContent = `@page { size: ${w}px ${h}px; margin: 0; }`;
  document.head.appendChild(st);
  document.title = 'ready';
  if (STATIC.autoPrint) setTimeout(() => window.print(), 500);
}

function applyView(animate) {
  if (PRINT) return;
  // На загальному плані тонкі зв’язки не мають зникати або зливатися.
  linksEl.style.setProperty('--branch-width', Math.max(2, 0.75 / view.s) + 'px');
  linksEl.style.setProperty('--direct-width', Math.max(4, 2 / view.s) + 'px');
  canvas.style.transition = animate ? 'transform .35s ease' : '';
  canvas.style.transform = `translate(${view.x}px,${view.y}px) scale(${view.s})`;
}

function availableWidth() {
  const w = viewport.clientWidth;
  return !$('#panel').hidden && w > 700 ? w - 400 : w;
}

function minZoom() {
  if (!layout) return 0.15;
  return Math.min(0.15, availableWidth() / layout.width, viewport.clientHeight / layout.height);
}

function fit(animate = true) {
  if (!layout || !people.length) return;
  const vw = availableWidth(), vh = viewport.clientHeight;
  view.s = Math.max(minZoom(), Math.min(1, vw / layout.width, vh / layout.height));
  view.x = (vw - layout.width * view.s) / 2;
  view.y = Math.max(0, (vh - layout.height * view.s) / 2);
  applyView(animate);
}

function centerOn(id) {
  const p = layout && layout.pos.get(id);
  if (!p) return;
  const vw = availableWidth(), vh = viewport.clientHeight;
  view.s = Math.max(view.s, 0.7);
  view.x = vw / 2 - (p.x + CW / 2) * view.s;
  view.y = vh / 2 - (p.y + CH / 2) * view.s;
  applyView(true);
}

function zoomAt(factor, px, py) {
  const s = Math.max(minZoom(), Math.min(2.5, view.s * factor));
  view.x = px - ((px - view.x) / view.s) * s;
  view.y = py - ((py - view.y) / view.s) * s;
  view.s = s;
  applyView();
}

async function load() {
  try {
    const d = STATIC || (compare ? { people: compare.people } : await api('GET', '/api/people'));
    people = d.people;
    byId = new Map(people.map((p) => [p.id, p]));
    lineRoot = chooseRoot();
    if (selectedId && !byId.has(selectedId)) closePanel();
    render();
    if (selectedId) renderPanel();
    if (firstLoad) {
      firstLoad = false;
      if (PRINT) preparePrint();
      else {
        fit(false);
        if (lineRoot && view.s < 0.35) centerOn(lineRoot);
      }
    }
  } catch (e) {
    toast(e.message, true);
  }
}

/* ---------------- gestures ---------------- */
const pointers = new Map();
let gesture = null;

function startGesture() {
  gesture = { view: { ...view }, pts: new Map([...pointers].map(([k, v]) => [k, { ...v }])), moved: gesture ? gesture.moved : false, card: gesture && gesture.card };
}
function local(e) { const r = viewport.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; }

viewport.addEventListener('pointerdown', (e) => {
  if (e.target.closest('.zoom, .empty')) return;
  viewport.setPointerCapture(e.pointerId);
  pointers.set(e.pointerId, local(e));
  if (pointers.size === 1) gesture = null;
  startGesture();
  if (pointers.size === 1) {
    const c = e.target.closest('.card'), x = e.target.closest('[data-expand]');
    gesture.card = c && c.dataset.id; gesture.expand = x && x.dataset.expand; gesture.moved = false;
  }
  canvas.style.transition = '';
});

viewport.addEventListener('pointermove', (e) => {
  if (!pointers.has(e.pointerId) || !gesture) return;
  pointers.set(e.pointerId, local(e));
  const ids = [...pointers.keys()];
  if (ids.length === 1) {
    const a0 = gesture.pts.get(ids[0]), a1 = pointers.get(ids[0]);
    if (!a0) return;
    const dx = a1.x - a0.x, dy = a1.y - a0.y;
    if (Math.hypot(dx, dy) > 6) { gesture.moved = true; viewport.classList.add('dragging'); }
    if (!gesture.moved) return;
    view.x = gesture.view.x + dx;
    view.y = gesture.view.y + dy;
    view.s = gesture.view.s;
    applyView();
  } else if (ids.length >= 2) {
    const [i, j] = ids;
    const a0 = gesture.pts.get(i), b0 = gesture.pts.get(j), a1 = pointers.get(i), b1 = pointers.get(j);
    if (!a0 || !b0) return;
    gesture.moved = true;
    const d0 = Math.hypot(a0.x - b0.x, a0.y - b0.y) || 1, d1 = Math.hypot(a1.x - b1.x, a1.y - b1.y);
    const m0 = { x: (a0.x + b0.x) / 2, y: (a0.y + b0.y) / 2 }, m1 = { x: (a1.x + b1.x) / 2, y: (a1.y + b1.y) / 2 };
    const s = Math.max(minZoom(), Math.min(2.5, gesture.view.s * (d1 / d0)));
    const wx = (m0.x - gesture.view.x) / gesture.view.s, wy = (m0.y - gesture.view.y) / gesture.view.s;
    view.s = s; view.x = m1.x - wx * s; view.y = m1.y - wy * s;
    applyView();
  }
});

function endPointer(e) {
  if (!pointers.has(e.pointerId)) return;
  const tap = gesture && !gesture.moved && pointers.size === 1;
  pointers.delete(e.pointerId);
  if (tap) {
    if (gesture.expand) expandFocus(gesture.expand); else if (gesture.card) select(gesture.card); else closePanel();
  }
  if (pointers.size) startGesture(); else { gesture = null; viewport.classList.remove('dragging'); }
}
viewport.addEventListener('pointerup', endPointer);
viewport.addEventListener('pointercancel', endPointer);

viewport.addEventListener('wheel', (e) => {
  e.preventDefault();
  if (e.ctrlKey || e.metaKey) { const p = local(e); zoomAt(Math.exp(-e.deltaY * 0.01), p.x, p.y); }
  else { view.x -= e.deltaX; view.y -= e.deltaY; applyView(); }
}, { passive: false });
document.addEventListener('gesturestart', (e) => e.preventDefault());

$('#zoomIn').onclick = () => zoomAt(1.25, viewport.clientWidth / 2, viewport.clientHeight / 2);
$('#zoomOut').onclick = () => zoomAt(0.8, viewport.clientWidth / 2, viewport.clientHeight / 2);
$('#fitBtn').onclick = () => fit();
const flipBtn = $('#flipBtn');
const syncFlipBtn = () => {
  flipBtn.classList.toggle('active', flipped);
  flipBtn.title = flipped ? 'Предки зверху' : 'Молодші зверху';
};
syncFlipBtn();
flipBtn.onclick = () => {
  flipped = !flipped;
  storage.set('rodovid.flipped', flipped ? '1' : '0');
  syncFlipBtn();
  render();
  fit();
};

/* ---------------- details panel ---------------- */
function select(id) {
  if (focus && !focus.visible.has(id)) revealInFocus(id);
  if (pickFrom) { const a = pickFrom; finishPick(); if (a !== id) return showRelation(a, id); }
  selectedId = id;
  render();
  renderPanel();
}

function closePanel() {
  if (!selectedId && $('#panel').hidden) return;
  selectedId = null;
  $('#panel').hidden = true;
  render();
}

function relChips(ids) {
  return `<div class="rel-list">${ids.map((id) => {
    const q = byId.get(id);
    return `<button class="rel-chip" data-goto="${id}">${avatar(q, 'sm')}${esc(shortName(q))}</button>`;
  }).join('')}</div>`;
}

function renderPanel() {
  const p = byId.get(selectedId);
  if (!p) return closePanel();
  const panel = $('#panel');
  const fact = (label, ...vals) => {
    const v = vals.filter(Boolean).join(', ');
    return v ? `<dt>${label}</dt><dd>${esc(v)}</dd>` : '';
  };
  const parents = parentsOf(p), spouses = spousesOf(p), children = childrenOf(p.id), sibs = siblingsOf(p);
  const section = (title, ids) => (ids.length ? `<h4>${title}</h4>${relChips(ids)}` : '');
  const spouseWord = p.gender === 'M' ? 'Дружина' : p.gender === 'F' ? 'Чоловік' : 'Подружжя';

  $('#panelBody').innerHTML = `
    <div class="p-head">
      ${avatar(p, 'xl')}
      <h2>${esc(fullName(p))}</h2>
      <div class="sub">${p.maidenName ? `дів. ${esc(p.maidenName)} · ` : ''}${esc(years(p))}</div>
      ${p.summary ? `<div class="summary">${esc(p.summary)}</div>` : ''}
    </div>
    <div class="view-actions">
      ${!focus && !compare ? `<button class="btn wide" data-act="pin">${lineRoot === p.id ? 'Прибрати акцент' : 'Пряма лінія від цієї людини'}</button>` : ''}
      <button class="btn" data-act="focus">🌳 Дерево предків</button>
      <button class="btn" data-act="lineage">⬆ Виділити предків</button>
      <button class="btn" data-act="relate">🔗 Зв'язок з…</button>
    </div>
    ${compareDetails(p)}
    ${readOnly() ? '' : `<div class="p-actions">
      <button class="btn primary wide" data-act="edit">Редагувати</button>
      ${p.fatherId && byId.has(p.fatherId) ? '' : '<button class="btn" data-act="father">＋ Батько</button>'}
      ${p.motherId && byId.has(p.motherId) ? '' : '<button class="btn" data-act="mother">＋ Мати</button>'}
      <button class="btn" data-act="spouse">＋ ${spouseWord}</button>
      <button class="btn" data-act="child">＋ Дитина</button>
    </div>`}
    <dl class="facts">
      ${fact('Народження', p.birthDate, p.birthPlace)}
      ${fact('Смерть', p.deathDate, p.deathPlace)}
      ${fact('Рід занять', p.occupation)}
      ${fact('Контакти', p.contacts)}
    </dl>
    ${p.biography ? `<div class="bio">${esc(p.biography)}</div>` : ''}
    <div class="rel">
      ${section('Батьки', parents)}
      ${section('Подружжя', spouses)}
      ${section('Діти', children)}
      ${section('Брати й сестри', sibs)}
    </div>
    ${readOnly() ? '' : '<div class="p-delete"><button class="link danger" data-act="delete">Видалити людину</button></div>'}`;
  panel.hidden = false;
}

$('#panelBody').addEventListener('click', async (e) => {
  const go = e.target.closest('[data-goto]');
  if (go) { select(go.dataset.goto); centerOn(go.dataset.goto); return; }
  const act = e.target.closest('[data-act]');
  if (!act) return;
  const p = byId.get(selectedId);
  const a = act.dataset.act;
  if (a === 'relate') return startPick(p.id);
  if (a === 'pin') return pinLine(lineRoot === p.id ? null : p.id);
  if (a === 'focus') return startFocus(p.id);
  if (a === 'lineage') return showLineage(p.id);
  if (a === 'edit') openEditor(p);
  if (a === 'father' || a === 'mother') {
    const isF = a === 'mother';
    const other = byId.get(isF ? p.fatherId : p.motherId);
    openEditor(null, {
      gender: isF ? 'F' : 'M',
      childOf: p.id,
      lastName: !isF ? p.lastName : '',
      spouseIds: other ? [other.id] : [],
    }, `${isF ? 'Мати' : 'Батько'} для ${shortName(p)}`);
  }
  if (a === 'spouse') {
    openEditor(null, { gender: p.gender === 'M' ? 'F' : p.gender === 'F' ? 'M' : '', spouseIds: [p.id], lastName: p.gender === 'M' ? p.lastName : '' }, `Подружжя для ${shortName(p)}`);
  }
  if (a === 'child') {
    const preset = {};
    if (p.gender === 'F') preset.motherId = p.id; else preset.fatherId = p.id;
    const sps = spousesOf(p);
    if (sps.length === 1) {
      const s = byId.get(sps[0]);
      if (preset.motherId && s.gender !== 'F') preset.fatherId = s.id;
      else if (preset.fatherId && s.gender !== 'M') preset.motherId = s.id;
    }
    const father = byId.get(preset.fatherId);
    preset.lastName = father ? father.lastName : p.lastName;
    openEditor(null, preset, `Дитина для ${shortName(p)}`);
  }
  if (a === 'delete') {
    if (!confirm(`Видалити «${fullName(p)}»? Зв'язки з іншими людьми буде прибрано.`)) return;
    try {
      await api('DELETE', `/api/people/${encodeURIComponent(p.id)}`);
      closePanel();
      toast('Видалено');
      await load();
    } catch (err) { toast(err.message, true); }
  }
});

document.addEventListener('click', (e) => {
  const c = e.target.closest('[data-close]');
  if (!c) return;
  if (c.dataset.close === 'panel') closePanel(); else $('#' + c.dataset.close).hidden = true;
});
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  if (pickFrom) return finishPick();
  if (focus && $('#panel').hidden && $('#editor').hidden && $('#settings').hidden && $('#versions').hidden) return exitFocus();
  if (relation && $('#editor').hidden && $('#settings').hidden && $('#versions').hidden) return clearRelation();
  if (!$('#editor').hidden) $('#editor').hidden = true;
  else if (!$('#settings').hidden) $('#settings').hidden = true;
  else if (!$('#versions').hidden) $('#versions').hidden = true;
  else closePanel();
});

/* ---------------- editor ---------------- */
const form = $('#editorForm');
let editing = null, editorPhoto = '', editorSpouses = [], editorChildOf = '';

function personOptions(filter, selfId, current) {
  const list = people.filter((q) => q.id !== selfId && (filter(q) || q.id === current))
    .sort((a, b) => fullName(a).localeCompare(fullName(b), 'uk'));
  return '<option value="">— не вказано —</option>' + list.map((q) =>
    `<option value="${q.id}" ${q.id === current ? 'selected' : ''}>${esc(fullName(q))}${year(q.birthDate) ? ' (' + year(q.birthDate) + ')' : ''}</option>`).join('');
}

function setGender(g) {
  form.gender.value = g;
  $('#genderSeg').querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.dataset.v === g));
  $('#maidenField').hidden = g !== 'F' && !form.maidenName.value;
}
$('#genderSeg').addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) setGender(b.dataset.v); });

function setPhoto(data) {
  editorPhoto = data || '';
  $('#photoPreview').hidden = !editorPhoto;
  if (editorPhoto) $('#photoPreview').src = editorPhoto;
  $('#photoPlaceholder').hidden = !!editorPhoto;
  $('#photoRemove').hidden = !editorPhoto;
}

function renderSpouses() {
  const selfId = editing && editing.id;
  $('#spouseChips').innerHTML = editorSpouses.filter((id) => byId.has(id)).map((id) =>
    `<span class="chip">${esc(fullName(byId.get(id)))}<button type="button" data-rm="${id}">✕</button></span>`).join('');
  const options = people.filter((q) => q.id !== selfId && !editorSpouses.includes(q.id))
    .sort((a, b) => fullName(a).localeCompare(fullName(b), 'uk'));
  $('#spouseAdd').innerHTML = `<option value="">＋ Додати чоловіка / дружину…</option>` +
    options.map((q) => `<option value="${q.id}">${esc(fullName(q))}</option>`).join('');
  $('#spouseAdd').hidden = !options.length;
}
$('#spouseChips').addEventListener('click', (e) => {
  const b = e.target.closest('[data-rm]');
  if (b) { editorSpouses = editorSpouses.filter((id) => id !== b.dataset.rm); renderSpouses(); }
});
$('#spouseAdd').addEventListener('change', (e) => {
  if (e.target.value) { editorSpouses.push(e.target.value); renderSpouses(); }
});

function openEditor(p, preset = {}, title) {
  if (readOnly()) return;
  editing = p || null;
  const src = p || preset;
  form.reset();
  for (const name of ['lastName', 'firstName', 'patronymic', 'maidenName', 'birthDate', 'birthPlace', 'deathDate', 'deathPlace', 'occupation', 'contacts', 'summary', 'biography']) {
    form[name].value = src[name] || '';
  }
  const selfId = p && p.id;
  form.fatherId.innerHTML = personOptions((q) => q.gender !== 'F', selfId, src.fatherId || '');
  form.motherId.innerHTML = personOptions((q) => q.gender !== 'M', selfId, src.motherId || '');
  editorSpouses = [...(src.spouseIds || [])];
  editorChildOf = preset.childOf || '';
  renderSpouses();
  setGender(src.gender || '');
  setPhoto(src.photo || '');
  $('#editorTitle').textContent = title || (p ? 'Редагування' : 'Нова людина');
  $('#editor').hidden = false;
  $('#editor .sheet-body').scrollTop = 0;
  if (!p) setTimeout(() => form.firstName.focus(), 50);
}

async function processImage(file) {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise((res, rej) => {
      const i = new Image();
      i.onload = () => res(i);
      i.onerror = () => rej(new Error('Не вдалося відкрити зображення'));
      i.src = url;
    });
    const side = Math.min(img.naturalWidth, img.naturalHeight);
    let size = Math.min(360, side), q = 0.82, data = '';
    // Google Sheets дозволяє до 50 000 символів у клітинці — стискаємо, поки не вміститься.
    for (let t = 0; t < 12; t++) {
      const c = document.createElement('canvas');
      c.width = c.height = size;
      c.getContext('2d').drawImage(img, (img.naturalWidth - side) / 2, (img.naturalHeight - side) / 2, side, side, 0, 0, size, size);
      data = c.toDataURL('image/jpeg', q);
      if (data.length < 45000) return data;
      if (q > 0.55) q -= 0.1; else size = Math.round(size * 0.8);
    }
    return data;
  } finally {
    URL.revokeObjectURL(url);
  }
}

$('#photoInput').addEventListener('change', async (e) => {
  const f = e.target.files[0];
  e.target.value = '';
  if (!f) return;
  try { setPhoto(await processImage(f)); } catch (err) { toast(err.message, true); }
});
$('#photoRemove').onclick = () => setPhoto('');

form.addEventListener('submit', async (e) => {
  e.preventDefault();
  const data = Object.fromEntries(new FormData(form).entries());
  data.spouseIds = editorSpouses;
  data.photo = editorPhoto;
  if (!editing && editorChildOf) data.childOf = editorChildOf;
  const sheet = form;
  sheet.classList.add('busy');
  $('#saveBtn').textContent = 'Збереження…';
  try {
    const saved = editing
      ? await api('PUT', `/api/people/${encodeURIComponent(editing.id)}`, data)
      : await api('POST', '/api/people', data);
    $('#editor').hidden = true;
    selectedId = saved.id;
    await load();
    centerOn(saved.id);
    toast('Збережено');
  } catch (err) {
    toast(err.message, true);
  } finally {
    sheet.classList.remove('busy');
    $('#saveBtn').textContent = 'Зберегти';
  }
});

$('#addPerson').onclick = () => openEditor(null);
$('#emptyAdd').onclick = () => openEditor(null);

/* ---------------- search ---------------- */
const searchInput = $('#search'), searchResults = $('#searchResults');
const norm = (s) => s.toLowerCase().replace(/[’'`ʼ]/g, "'");
searchInput.addEventListener('input', () => {
  const q = norm(searchInput.value.trim());
  if (!q) { searchResults.hidden = true; return; }
  const found = people.filter((p) => norm([fullName(p), p.maidenName, p.birthPlace].join(' ')).includes(q)).slice(0, 20);
  searchResults.innerHTML = found.length
    ? found.map((p) => `<button data-goto="${p.id}">${avatar(p, 'sm')}<span>${esc(fullName(p))}<br><small style="color:var(--muted)">${esc(years(p))}</small></span></button>`).join('')
    : '<div class="none">Нікого не знайдено</div>';
  searchResults.hidden = false;
});
searchResults.addEventListener('pointerdown', (e) => {
  const b = e.target.closest('[data-goto]');
  if (!b) return;
  e.preventDefault();
  searchInput.value = '';
  searchResults.hidden = true;
  searchInput.blur();
  select(b.dataset.goto);
  centerOn(b.dataset.goto);
});
searchInput.addEventListener('blur', () => setTimeout(() => (searchResults.hidden = true), 150));

/* ---------------- settings ---------------- */
const sform = $('#settingsForm');

function setAuthType(t) {
  sform.authType.value = t;
  $('#authSeg').querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.dataset.v === t));
  sform.querySelectorAll('[data-auth]').forEach((el) => (el.hidden = el.dataset.auth !== t));
  $('#connectBtn').textContent = t === 'oauth' ? 'Увійти через Google' : 'Підключити й зберегти';
}
$('#authSeg').addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) setAuthType(b.dataset.v); });

async function openSettings() {
  $('#settings').hidden = false;
  $('#settings .sheet-body').scrollTop = 0;
  try {
    const s = await api('GET', '/api/settings');
    $('#dbSection').hidden = !!s.cloud;
    $('#cloudSection').hidden = !s.cloud;
    if (s.cloud) {
      const st = $('#settingsStatus');
      st.className = 'status ok';
      st.innerHTML = `✓ Ви увійшли як <b>${esc(s.account)}</b>.<br>Дані — у <a href="${esc(s.spreadsheetUrl)}" target="_blank"><b>Google-таблиці</b></a>.`;
      return;
    }
    sform.spreadsheetId.value = s.spreadsheetId;
    sform.sheetName.value = s.sheetName;
    sform.serviceAccountJson.value = '';
    sform.serviceAccountJson.placeholder = s.hasKey
      ? `Ключ збережено (${s.clientEmail}). Залиште порожнім, щоб не змінювати.`
      : '{ "type": "service_account", ... }';
    sform.clientId.value = '';
    sform.clientSecret.value = '';
    sform.clientId.placeholder = s.hasOAuthClient ? `Збережено: ${s.oauthClientId}. Залиште порожнім, щоб не змінювати.` : '1234…apps.googleusercontent.com';
    sform.clientSecret.placeholder = s.hasOAuthClient ? '••••••••' : 'GOCSPX-…';
    setAuthType(s.authType || 'oauth');
    const st = $('#settingsStatus');
    st.className = 'status' + (s.backend === 'sheets' ? ' ok' : '');
    st.innerHTML = s.backend === 'sheets'
      ? `✓ Дані зберігаються в <a href="${esc(s.spreadsheetUrl)}" target="_blank"><b>Google Sheets</b></a>, аркуш «${esc(s.sheetName)}».<br>Акаунт: <b>${esc(s.account)}</b>`
      : 'Зараз дані зберігаються локально на сервері (<code>data/people.json</code>). Підключіть Google Sheets нижче.';
    $('#disconnectBtn').hidden = s.backend !== 'sheets';
  } catch (e) { toast(e.message, true); }
}

$('#settingsBtn').onclick = openSettings;
$('#signOutBtn').onclick = () => { if (confirm('Вийти з Google-акаунта на цьому пристрої?')) window.RodovidCloud.signOut(); };
$('#pdfLink').onclick = (e) => {
  e.currentTarget.href = '/api/export/pdf' + (flipped ? '?flipped=1' : '');
  toast('Готуємо PDF… це займе кілька секунд');
};

sform.addEventListener('submit', async (e) => {
  e.preventDefault();
  sform.classList.add('busy');
  const common = { spreadsheetId: sform.spreadsheetId.value, sheetName: sform.sheetName.value, importLocal: sform.importLocal.checked };
  try {
    if (sform.authType.value === 'oauth') {
      const r = await api('POST', '/api/settings/oauth', { ...common, clientId: sform.clientId.value, clientSecret: sform.clientSecret.value });
      location.href = r.url;
      return;
    }
    const r = await api('POST', '/api/settings', { ...common, serviceAccountJson: sform.serviceAccountJson.value });
    toast(`Підключено до Google Sheets. Людей у таблиці: ${r.count}` + (r.imported ? ` (перенесено ${r.imported})` : ''));
    await openSettings();
    firstLoad = true;
    await load();
  } catch (err) {
    toast(err.message, true);
  } finally {
    sform.classList.remove('busy');
  }
});

$('#disconnectBtn').onclick = async () => {
  if (!confirm('Відключити Google Sheets і повернутися до локального сховища? Дані в таблиці залишаться.')) return;
  await api('POST', '/api/settings/disconnect');
  await openSettings();
  firstLoad = true;
  await load();
};

/* ---------------- версії та порівняння ---------------- */
let versions = [];
const vName = (id) => (versions.find((v) => v.id === id) || {}).name || id;
const fmtCount = (n) => `${n} ${n % 10 === 1 && n % 100 !== 11 ? 'людина' : [2, 3, 4].includes(n % 10) && ![12, 13, 14].includes(n % 100) ? 'людини' : 'людей'}`;

async function loadVersions() {
  if (STATIC) return;
  try {
    const d = await api('GET', '/api/versions');
    versions = d.versions;
    $('#versionName').textContent = vName(d.active);
    if (!$('#versions').hidden) renderVersions();
  } catch (e) { toast(e.message, true); }
}

function renderVersions() {
  const q = (id) => encodeURIComponent(id);
  $('#versionList').innerHTML = versions.map((v) => `
    <div class="version-item${v.active ? ' active' : ''}">
      <div class="v-info">
        <div class="v-name">${esc(v.name)}${v.active ? ' <span class="badge">активна</span>' : ''}</div>
        <div class="v-meta">${fmtCount(v.count)}${v.sheet ? ` · аркуш «${esc(v.sheet)}»` : ''}</div>
      </div>
      <div class="v-actions">
        ${v.active ? '' : `<button class="btn primary" data-vact="open" data-id="${esc(v.id)}">Відкрити</button>`}
        ${v.active ? '' : `<button class="btn" data-vact="compare" data-id="${esc(v.id)}">Порівняти</button>`}
        <details class="v-more">
          <summary class="btn">⋯</summary>
          <div class="v-menu">
            <a href="/api/export/pdf?version=${q(v.id)}" data-vact="dl">PDF</a>
            <a href="/api/export/html?version=${q(v.id)}" data-vact="dl">HTML</a>
            <a href="/api/export?version=${q(v.id)}" data-vact="dl">JSON</a>
            ${v.main ? '' : `<button class="link" data-vact="rename" data-id="${esc(v.id)}">Перейменувати</button>`}
            ${v.main || v.active ? '' : `<button class="link danger" data-vact="delete" data-id="${esc(v.id)}">Видалити</button>`}
          </div>
        </details>
      </div>
    </div>`).join('');
  const opts = versions.map((v) => `<option value="${esc(v.id)}">${esc(v.name)}${v.active ? ' (активна)' : ''}</option>`).join('');
  const a = $('#cmpA').value, b = $('#cmpB').value;
  $('#cmpA').innerHTML = opts; $('#cmpB').innerHTML = opts;
  const act = (versions.find((v) => v.active) || versions[0] || {}).id;
  $('#cmpB').value = versions.some((v) => v.id === b) ? b : act;
  $('#cmpA').value = versions.some((v) => v.id === a) ? a : (versions.find((v) => v.id !== act) || {}).id || act;
}

async function openVersions() {
  $('#versions').hidden = false;
  renderVersions();
  await loadVersions();
}

async function switchTo(id) {
  try {
    await api('POST', '/api/versions/switch', { id });
    exitCompare(false);
    closePanel();
    $('#versions').hidden = true;
    firstLoad = true;
    await load();
    await loadVersions();
    toast(`Відкрито версію «${vName(id)}»`);
  } catch (e) { toast(e.message, true); }
}

async function createVersion(body, label) {
  try {
    await api('POST', '/api/versions', body);
    $('#newVersionName').value = '';
    await loadVersions();
    toast(`Версію «${body.name}» ${label}`);
    return true;
  } catch (e) { toast(e.message, true); return false; }
}

const versionNameInput = () => {
  const n = $('#newVersionName').value.trim();
  if (!n) { toast('Вкажіть назву версії', true); $('#newVersionName').focus(); }
  return n;
};

$('#versionBtn').onclick = openVersions;
$('#saveVersionBtn').onclick = () => { const name = versionNameInput(); if (name) createVersion({ name, from: 'current' }, 'збережено'); };
$('#emptyVersionBtn').onclick = () => { const name = versionNameInput(); if (name) createVersion({ name, from: 'empty' }, 'створено'); };
$('#importVersion').onchange = async (e) => {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file) return;
  try {
    const data = JSON.parse(await file.text());
    const list = Array.isArray(data) ? data : data.people;
    if (!Array.isArray(list)) throw new Error('У файлі немає списку людей.');
    const name = $('#newVersionName').value.trim() || file.name.replace(/\.json$/i, '');
    await createVersion({ name, people: list }, `завантажено (${fmtCount(list.length)})`);
  } catch (err) { toast('Не вдалося прочитати файл: ' + err.message, true); }
};
$('#versionList').addEventListener('click', async (e) => {
  const b = e.target.closest('[data-vact]');
  if (!b) return;
  const id = b.dataset.id, act = b.dataset.vact;
  if (act === 'dl') { if (b.href.includes('/pdf')) toast('Готуємо PDF… це займе кілька секунд'); return; }
  if (act === 'open') return switchTo(id);
  if (act === 'compare') return startCompare(id, (versions.find((v) => v.active) || {}).id);
  if (act === 'rename') {
    const name = prompt('Нова назва версії', vName(id));
    if (!name || name === vName(id)) return;
    try { await api('PUT', '/api/versions/' + encodeURIComponent(id), { name }); await loadVersions(); } catch (err) { toast(err.message, true); }
  }
  if (act === 'delete') {
    if (!confirm(`Видалити версію «${vName(id)}»? Це не можна скасувати.`)) return;
    try { await api('DELETE', '/api/versions/' + encodeURIComponent(id)); await loadVersions(); toast('Версію видалено'); } catch (err) { toast(err.message, true); }
  }
});
$('#compareBtn').onclick = () => {
  const a = $('#cmpA').value, b = $('#cmpB').value;
  if (a === b) return toast('Оберіть дві різні версії', true);
  startCompare(a, b);
};

const DIFF_FIELDS = [
  ['lastName', 'Прізвище'], ['firstName', "Ім'я"], ['patronymic', 'По батькові'], ['maidenName', 'Дівоче прізвище'],
  ['gender', 'Стать'], ['birthDate', 'Дата народження'], ['birthPlace', 'Місце народження'],
  ['deathDate', 'Дата смерті'], ['deathPlace', 'Місце смерті / поховання'], ['occupation', 'Рід занять'],
  ['contacts', 'Контакти'], ['summary', 'Короткий опис'], ['biography', 'Історія'], ['photo', 'Фото'],
];
const GENDER = { M: 'чоловік', F: 'жінка' };

// Зіставляє людей двох версій (за id, інакше за ПІБ і роком народження) і будує об'єднаний вигляд для дерева.
function diffTrees(A, B) {
  const aById = new Map(A.map((p) => [p.id, p])), bById = new Map(B.map((p) => [p.id, p]));
  const key = (p) => [p.lastName, p.firstName, p.patronymic, year(p.birthDate)].map((s) => String(s || '').trim().toLowerCase()).join('|');
  const bByKey = new Map();
  for (const p of B) if (!bByKey.has(key(p))) bByKey.set(key(p), p);
  const map = new Map(), used = new Set();
  for (const a of A) if (bById.has(a.id)) { map.set(a.id, a.id); used.add(a.id); }
  for (const a of A) {
    if (map.has(a.id)) continue;
    const b = bByKey.get(key(a));
    if (b && !used.has(b.id) && !aById.has(b.id)) { map.set(a.id, b.id); used.add(b.id); }
  }
  const aOf = new Map([...map].map(([a, b]) => [b, a]));
  const nameIn = (byMap, id) => (byMap.has(id) ? fullName(byMap.get(id)) : '');
  const show = (f, v) => (f === 'gender' ? GENDER[v] || '' : f === 'photo' ? (v ? 'є' : '') : v);
  const view = [], info = new Map();
  let added = 0, removed = 0, changed = 0;
  for (const b of B) {
    const aid = aOf.get(b.id);
    if (!aid) { view.push({ ...b, _diff: 'added' }); added++; continue; }
    const a = aById.get(aid), changes = [];
    for (const [f, label] of DIFF_FIELDS) {
      const x = String(a[f] || '').trim(), y = String(b[f] || '').trim();
      if (x !== y) changes.push({ label, from: show(f, x), to: show(f, y), long: f === 'biography' || f === 'summary' });
    }
    for (const [f, label] of [['fatherId', 'Батько'], ['motherId', 'Мати']]) {
      if ((map.get(a[f]) || a[f] || '') !== (b[f] || '')) changes.push({ label, from: nameIn(aById, a[f]), to: nameIn(bById, b[f]) });
    }
    const sa = (a.spouseIds || []).map((s) => map.get(s) || 'A:' + s).sort().join(), sb = [...(b.spouseIds || [])].sort().join();
    if (sa !== sb) {
      changes.push({
        label: 'Подружжя',
        from: (a.spouseIds || []).map((s) => nameIn(aById, s)).filter(Boolean).join(', '),
        to: (b.spouseIds || []).map((s) => nameIn(bById, s)).filter(Boolean).join(', '),
      });
    }
    if (changes.length) { changed++; info.set(b.id, changes); view.push({ ...b, _diff: 'changed' }); } else view.push({ ...b });
  }
  for (const a of A) {
    if (map.has(a.id)) continue;
    const re = (id) => (id ? map.get(id) || id : '');
    view.push({ ...a, _diff: 'removed', fatherId: re(a.fatherId), motherId: re(a.motherId), spouseIds: (a.spouseIds || []).map(re) });
    removed++;
  }
  return { people: view, info, added, removed, changed };
}

async function startCompare(a, b) {
  try {
    toast('Порівнюємо…');
    const [A, B] = await Promise.all([a, b].map((id) => api('GET', `/api/versions/${encodeURIComponent(id)}/people`)));
    compare = { a, b, aName: vName(a), bName: vName(b), ...diffTrees(A.people, B.people) };
    document.documentElement.classList.add('comparing');
    $('#versions').hidden = true;
    $('#compareText').innerHTML = `<b>${esc(compare.aName)}</b> → <b>${esc(compare.bName)}</b>
      <span class="cmp-n added">+${compare.added}</span><span class="cmp-n removed">−${compare.removed}</span><span class="cmp-n changed">~${compare.changed}</span>`;
    $('#compareBar').hidden = false;
    firstLoad = true;
    selectedId = null;
    await load();
    showCompareSummary();
  } catch (e) { toast(e.message, true); }
}

function exitCompare(reload = true) {
  if (!compare) return;
  compare = null;
  document.documentElement.classList.remove('comparing');
  $('#compareBar').hidden = true;
  closePanel();
  if (reload) { firstLoad = true; load(); }
}

function showCompareSummary() {
  if (!compare) return;
  selectedId = null;
  render();
  const group = (title, kind) => {
    const list = compare.people.filter((p) => p._diff === kind).sort((x, y) => fullName(x).localeCompare(fullName(y), 'uk'));
    if (!list.length) return '';
    return `<h4>${title} · ${list.length}</h4><div class="cmp-list">${list.map((p) => `
      <button class="cmp-item ${kind}" data-goto="${p.id}">${avatar(p, 'sm')}<span><b>${esc(fullName(p))}</b>
      ${kind === 'changed' ? `<small>${esc(compare.info.get(p.id).map((c) => c.label).join(', '))}</small>` : `<small>${esc(years(p))}</small>`}</span></button>`).join('')}</div>`;
  };
  const none = !compare.added && !compare.removed && !compare.changed;
  $('#panelBody').innerHTML = `
    <div class="p-head"><h2>Порівняння версій</h2>
      <div class="sub">«${esc(compare.aName)}» → «${esc(compare.bName)}»</div></div>
    ${none ? '<p class="cmp-none">Версії однакові — змін немає.</p>' : ''}
    <div class="rel">${group('Додано', 'added')}${group('Видалено', 'removed')}${group('Змінено', 'changed')}</div>`;
  $('#panel').hidden = false;
}

function compareDetails(p) {
  if (!compare) return '';
  const back = '<button class="link cmp-back" data-cmp="summary">← Усі зміни</button>';
  if (p._diff === 'added') return `${back}<div class="cmp-note added">Є лише у «${esc(compare.bName)}»</div>`;
  if (p._diff === 'removed') return `${back}<div class="cmp-note removed">Є лише у «${esc(compare.aName)}»</div>`;
  const ch = compare.info.get(p.id);
  if (!ch) return `${back}<div class="cmp-note">Без змін</div>`;
  const cut = (s, long) => (long && s.length > 160 ? s.slice(0, 160) + '…' : s);
  return `${back}<div class="cmp-note changed">Що змінилось</div><dl class="cmp-changes">${ch.map((c) => `
    <dt>${esc(c.label)}</dt><dd><span class="from">${esc(cut(c.from, c.long)) || '—'}</span> → <span class="to">${esc(cut(c.to, c.long)) || '—'}</span></dd>`).join('')}</dl>`;
}

$('#panelBody').addEventListener('click', (e) => { if (e.target.closest('[data-cmp="summary"]')) showCompareSummary(); });
$('#compareList').onclick = showCompareSummary;
$('#compareExit').onclick = () => exitCompare();

/* ---------------- зв'язок між двома людьми ---------------- */
function startPick(id) {
  pickFrom = id;
  relation = null;
  $('#panel').hidden = true;
  selectedId = id;
  render();
  $('#relationText').innerHTML = `Оберіть другу людину для <b>${esc(shortName(byId.get(id)))}</b> — торкніться картки або знайдіть у пошуку`;
  $('#relationDetails').hidden = true;
  $('#relationBar').hidden = false;
}

function finishPick() {
  pickFrom = null;
  if (!relation) $('#relationBar').hidden = true;
}

function clearRelation(rerender = true) {
  relation = null;
  pickFrom = null;
  $('#relationBar').hidden = true;
  document.documentElement.classList.remove('relating');
  if (rerender) { closePanel(); render(); }
}

// Найкоротший шлях родинними зв'язками; шлюбні кроки трохи «дорожчі», щоб перевага була кровному спорідненню.
function findRelationPath(a, b) {
  const coparents = new Map();
  for (const p of people) {
    const ps = parentsOf(p);
    if (ps.length === 2) ps.forEach((x, i) => { if (!coparents.has(x)) coparents.set(x, new Set()); coparents.get(x).add(ps[1 - i]); });
  }
  const kidsOf = new Map();
  for (const p of people) for (const q of parentsOf(p)) { if (!kidsOf.has(q)) kidsOf.set(q, []); kidsOf.get(q).push(p.id); }
  const next = (id) => {
    const p = byId.get(id);
    return [
      ...parentsOf(p).map((q) => [q, 'U', 1]),
      ...(kidsOf.get(id) || []).map((q) => [q, 'D', 1]),
      ...[...new Set([...spousesOf(p), ...(coparents.get(id) || [])])].map((q) => [q, 'S', 1.3]),
    ];
  };
  const dist = new Map([[a, 0]]), prev = new Map(), done = new Set();
  while (true) {
    let cur = null, best = Infinity;
    for (const [id, d] of dist) if (!done.has(id) && d < best) { best = d; cur = id; }
    if (cur === null) return null;
    if (cur === b) break;
    done.add(cur);
    for (const [n, type, w] of next(cur)) {
      if (done.has(n)) continue;
      const nd = best + w;
      if (nd < (dist.get(n) ?? Infinity)) { dist.set(n, nd); prev.set(n, { from: cur, type }); }
    }
  }
  const steps = [];
  for (let id = b; id !== a; id = prev.get(id).from) steps.unshift({ from: prev.get(id).from, to: id, type: prev.get(id).type });
  return steps;
}

// Назва того, ким людина B є для людини A (за послідовністю кроків від A до B).
function kinshipTerm(steps, a, b) {
  const g = byId.get(b).gender, ga = byId.get(a).gender;
  const t = (m, f, n) => (g === 'M' ? m : g === 'F' ? f : n || `${m} / ${f}`);
  const pra = (n) => 'пра'.repeat(Math.max(0, n));
  const pat = steps.map((s) => s.type).join('');
  if (/^U*D*$/.test(pat)) {
    const u = pat.split('U').length - 1, d = pat.split('D').length - 1;
    const deg = ['', '', 'двоюрідн', 'троюрідн', 'четвероюрідн', "п'ятиюрідн"];
    const adj = (k) => (deg[k] ? t(deg[k] + 'ий', deg[k] + 'а', deg[k] + 'ий/а') + ' ' : '');
    if (d === 0) return u === 1 ? t('батько', 'мати') : t(pra(u - 2) + 'дідусь', pra(u - 2) + 'бабуся');
    if (u === 0) return d === 1 ? t('син', 'донька') : t(pra(d - 2) + 'онук', pra(d - 2) + 'онука');
    if (u === 1 && d === 1) {
      const pa = parentsOf(byId.get(a)), pb = parentsOf(byId.get(b));
      const half = pa.length === 2 && pb.length === 2 && pa.filter((x) => pb.includes(x)).length === 1;
      return (half ? t('зведений ', 'зведена ', 'зведений/а ') : '') + t('брат', 'сестра');
    }
    if (u === d && deg[u]) return adj(u) + t('брат', 'сестра');
    if (d === 1) return u === 2 ? t('дядько', 'тітка') : adj(2) + t(pra(u - 3) + 'дідусь', pra(u - 3) + 'бабуся');
    if (u === 1) return d === 2 ? t('племінник', 'племінниця') : t('внучатий', 'внучата') + ' ' + t('племінник', 'племінниця') + (d > 3 ? ` (${d - 1}-е покоління)` : '');
    if (u === d + 1 && deg[d]) return adj(d) + t('дядько', 'тітка');
    if (d === u + 1 && deg[u]) return adj(u) + t('племінник', 'племінниця');
    return `кровний родич (${u} покол. вгору, ${d} вниз)`;
  }
  const byA = (m, f, n) => (ga === 'F' ? f : ga === 'M' ? m : n);
  switch (pat) {
    case 'S': return t('чоловік', 'дружина', 'чоловік / дружина');
    case 'SU': return byA(t('тесть', 'теща'), t('свекор', 'свекруха'), t('свекор / тесть', 'свекруха / теща'));
    case 'DS': return t('зять', 'невістка');
    case 'US': return t('вітчим', 'мачуха');
    case 'SD': return t('пасинок', 'падчерка');
    case 'UDS': return t('зять (чоловік сестри)', 'невістка (дружина брата)');
    case 'SUD': return byA(t('шурин', 'своячка'), t('дівер', 'зовиця'), t('брат чоловіка / дружини', 'сестра чоловіка / дружини'));
    case 'DSU': return t('сват', 'сваха');
    case 'SUU': return t('дідусь', 'бабуся') + ' ' + byA('дружини', 'чоловіка', 'подружжя');
    case 'DDS': return t('чоловік онуки', 'дружина онука');
    default: return 'родич через шлюб';
  }
}

const stepWord = (type, id) => {
  const p = byId.get(id);
  const t = (m, f, n) => (p.gender === 'M' ? m : p.gender === 'F' ? f : n);
  return type === 'U' ? t('батько', 'мати', 'батько / мати') : type === 'D' ? t('син', 'донька', 'дитина') : t('чоловік', 'дружина', 'подружжя');
};

function showRelation(a, b) {
  const steps = findRelationPath(a, b);
  const A = byId.get(a), B = byId.get(b);
  if (!steps) {
    relation = null;
    $('#relationText').innerHTML = `<b>${esc(shortName(A))}</b> і <b>${esc(shortName(B))}</b> — зв'язок у дереві не знайдено`;
    $('#relationDetails').hidden = true;
    $('#relationBar').hidden = false;
    selectedId = null;
    render();
    return;
  }
  relation = { a, b, steps, nodes: [a, ...steps.map((s) => s.to)], term: kinshipTerm(steps, a, b) };
  if (focus) { relation.nodes.forEach((id) => focus.visible.add(id)); updateFocusBar(); }
  selectedId = null;
  $('#relationText').innerHTML = `<b>${esc(shortName(B))}</b> — ${esc(relation.term)} для <b>${esc(shortName(A))}</b>`;
  $('#relationDetails').textContent = 'Ланцюжок';
  $('#relationDetails').hidden = false;
  $('#relationBar').hidden = false;
  render();
  showRelationPanel();
  fitNodes(relation.nodes);
}

function showRelationPanel() {
  if (!relation) return;
  if (relation.lineage) {
    const chip = (id) => { const q = byId.get(id); return `<button class="rel-chip" data-goto="${id}">${avatar(q, 'sm')}${esc(shortName(q))}</button>`; };
    $('#panelBody').innerHTML = `
      <div class="p-head"><h2>Прямі предки</h2><div class="sub">${esc(shortName(byId.get(relation.a)))} · ${relation.nodes.length - 1} осіб, ${relation.gens.length} покол.</div></div>
      <div class="rel">${relation.gens.map((g, i) => `<h4>${esc(genTitle(i))} · ${g.length}</h4><div class="rel-list">${g.sort(byBirth).map(chip).join('')}</div>`).join('')}</div>
      <button class="btn wide" data-relclear>Прибрати виділення</button>`;
    $('#panel').hidden = false;
    return;
  }
  const { a, b, steps, term } = relation;
  const chip = (id) => { const q = byId.get(id); return `<button class="rel-chip" data-goto="${id}">${avatar(q, 'sm')}${esc(shortName(q))}</button>`; };
  $('#panelBody').innerHTML = `
    <div class="p-head"><h2>${esc(term[0].toUpperCase() + term.slice(1))}</h2>
      <div class="sub">${esc(shortName(byId.get(b)))} для ${esc(shortName(byId.get(a)))}</div></div>
    <div class="rel-chain">
      ${chip(a)}
      ${steps.map((s) => `<div class="rel-step">↓ ${esc(stepWord(s.type, s.to))}</div>${chip(s.to)}`).join('')}
    </div>
    <p class="hint">${steps.length} ${steps.length === 1 ? 'крок' : steps.length < 5 ? 'кроки' : 'кроків'} у дереві. Шлях виділено на дереві жирною лінією.</p>
    <button class="btn wide" data-relclear>Прибрати виділення</button>`;
  $('#panel').hidden = false;
}

// Масштабує вигляд так, щоб усі вказані картки були на екрані.
function fitNodes(ids) {
  const ps = ids.map((id) => layout.pos.get(id)).filter(Boolean);
  if (!ps.length) return;
  const x0 = Math.min(...ps.map((p) => p.x)) - 40, x1 = Math.max(...ps.map((p) => p.x + CW)) + 40;
  const y0 = Math.min(...ps.map((p) => p.y)) - 40, y1 = Math.max(...ps.map((p) => p.y + CH)) + 110;
  const vw = availableWidth(), vh = viewport.clientHeight;
  view.s = Math.max(minZoom(), Math.min(1, vw / (x1 - x0), vh / (y1 - y0)));
  view.x = (vw - (x1 - x0) * view.s) / 2 - x0 * view.s;
  view.y = (vh - (y1 - y0) * view.s) / 2 - y0 * view.s;
  applyView(true);
}

function isRelationPath(p) {
  return relation.steps.some(({ from, to, type }) => {
    if (type === 'S') return !!p.cls && p.ids.includes(from) && p.ids.includes(to);
    if (p.cls) return false;
    const parent = type === 'U' ? to : from, child = type === 'U' ? from : to;
    if (p.ids[p.ids.length - 1] === child) return p.ids.includes(parent);
    const ps = parentsOf(byId.get(child));
    return !p.ids.includes(child) && p.ids.length === ps.length && ps.every((x) => p.ids.includes(x)) && (!p.via || p.via === parent);
  });
}

// Виділити всі лінії від людини до її прямих предків (дерево не змінюється).
function showLineage(id) {
  const steps = [], gens = [];
  let level = [id];
  const seen = new Set([id]);
  while (level.length) {
    const next = [];
    for (const c of level) for (const q of parentsOf(byId.get(c))) {
      steps.push({ from: c, to: q, type: 'U' });
      if (!seen.has(q)) { seen.add(q); next.push(q); }
    }
    if (next.length) gens.push(next);
    level = next;
  }
  const P = byId.get(id);
  if (!steps.length) { toast(`У ${shortName(P)} немає предків у дереві`); return; }
  if (focus) { seen.forEach((x) => focus.visible.add(x)); updateFocusBar(); }
  relation = { a: id, b: null, steps, nodes: [...seen], gens, lineage: true };
  pickFrom = null;
  selectedId = null;
  $('#relationText').innerHTML = `Прямі предки <b>${esc(shortName(P))}</b> · ${seen.size - 1}`;
  $('#relationDetails').textContent = 'Список';
  $('#relationDetails').hidden = false;
  $('#relationBar').hidden = false;
  render();
  showRelationPanel();
  fitNodes(relation.nodes);
}

const GEN_TITLES = ['Батьки', 'Дідусі й бабусі', 'Прадідусі й прабабусі', 'Прапрадідусі й прапрабабусі'];
const genTitle = (i) => GEN_TITLES[i] || `${i + 1}-е покоління`;

$('#relationClose').onclick = () => clearRelation();
$('#relationDetails').onclick = showRelationPanel;
$('#panelBody').addEventListener('click', (e) => { if (e.target.closest('[data-relclear]')) clearRelation(); });

/* ---------------- дерево предків ---------------- */
function ancestorsOf(id, acc = new Set()) {
  for (const q of parentsOf(byId.get(id))) if (!acc.has(q)) { acc.add(q); ancestorsOf(q, acc); }
  return acc;
}

function hiddenRelatives(id) {
  const p = byId.get(id);
  return [...new Set([...parentsOf(p), ...spousesOf(p), ...childrenOf(id)])].filter((x) => !focus.visible.has(x));
}

function updateFocusBar() {
  if (!focus) return;
  const shown = [...focus.visible].filter((id) => byId.has(id)).length;
  $('#focusText').innerHTML = `Дерево предків: <b>${esc(shortName(byId.get(focus.root)))}</b> · ${shown} із ${people.length}`;
}

function startFocus(id) {
  focus = { root: id, visible: new Set([id, ...ancestorsOf(id)]) };
  document.documentElement.classList.add('focusing');
  $('#focusBar').hidden = false;
  selectedId = id;
  render();
  renderPanel();
  updateFocusBar();
  fit();
}

function exitFocus() {
  if (!focus) return;
  const keep = selectedId;
  focus = null;
  document.documentElement.classList.remove('focusing');
  $('#focusBar').hidden = true;
  render();
  if (keep && byId.has(keep)) centerOn(keep); else fit();
}

function collapseFocus() {
  if (!focus) return;
  startFocus(focus.root);
}

// «+» на картці: показати приховані батьків, подружжя й дітей цієї людини.
function expandFocus(id) {
  if (!focus || !byId.has(id)) return;
  hiddenRelatives(id).forEach((x) => focus.visible.add(x));
  render();
  updateFocusBar();
  centerOn(id);
}

// Людину знайшли пошуком або через зв'язок, а вона прихована — показуємо разом із ланцюжком до кореня.
function revealInFocus(id) {
  const steps = findRelationPath(focus.root, id);
  focus.visible.add(id);
  if (steps) steps.forEach((s) => { focus.visible.add(s.from); focus.visible.add(s.to); });
  updateFocusBar();
}

$('#focusCollapse').onclick = collapseFocus;
$('#focusExit').onclick = exitFocus;

/* ---------------- start ---------------- */
document.addEventListener('visibilitychange', () => {
  if (!STATIC && document.visibilityState === 'visible') loadVersions();
  if (!STATIC && !compare && document.visibilityState === 'visible' && $('#editor').hidden) load();
});
load();
loadVersions();

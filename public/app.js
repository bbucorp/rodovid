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
let pickFiltered = false; // лише ланцюжок після вибору другої людини
// Дерево предків: { root, visible: Set } — показуємо лише видимих, решту розкриваємо кнопкою «+».
let focus = null;
let pendingRestoredFocus = null;
const readOnly = () => !!STATIC || !!compare;
const storage = { get: (k) => { try { return localStorage.getItem(k); } catch { return null; } }, set: (k, v) => { try { localStorage.setItem(k, v); } catch {} } };
let flipped = STATIC && 'flipped' in STATIC ? !!STATIC.flipped : storage.get('rodovid.flipped') === '1';
let parentAligned = !STATIC && storage.get('rodovid.parentAligned') === '1';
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
function computeLayout(direct = new Set(), aligned = false) {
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
  const isSpouse = (a, b) => spousesOf(byId.get(a)).includes(b) || spousesOf(byId.get(b)).includes(a);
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
  let alignedCenters = null;
  const cx = (id) => alignedCenters ? alignedCenters.get(id) : unitOf.get(id).x + offset(id);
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
    // dir — відрізок належить прямій лінії: перетин із ним штрафується найсильніше.
    const hs = (y, x1, x2, g, dir = false) => { if (Math.abs(x2 - x1) > 0.5) H.push({ y, a: Math.min(x1, x2), b: Math.max(x1, x2), g, dir }); };
    const vs = (x, y1, y2, g, dir = false) => V.push({ x, a: Math.min(y1, y2), b: Math.max(y1, y2), g, dir });
    let gi = 0;
    for (const u of units) {
      let detours = 0;
      for (let i = 0; i < u.members.length; i++) for (let j = i + 1; j < u.members.length; j++) {
        const a = u.members[i], b = u.members[j];
        const spouse = isSpouse(a, b);
        if (!spouse && !(coparents.get(a) || new Set()).has(b)) continue;
        const cls = spouse ? 'spouse' : 'partner';
        if (j === i + 1) {
          const y = py(a) + CH / 2, x1 = px(a) + CW / 2, x2 = px(b) - CW / 2;
          hs(y, x1, x2, 's' + gi++);
          paths.push({ d: `M${x1} ${y}H${x2}`, cls, ids: [a, b] });
        } else {
          // Між цими партнерами стоїть інша картка — дужка під рядом, зміщена від спусків до дітей.
          const y0 = py(a) + CH, yb = y0 + 10 + 6 * detours++;
          const x1 = px(a) + CW / 4, x2 = px(b) - CW / 4;
          paths.push({ d: `M${x1} ${y0}V${yb}H${x2}V${y0}`, cls, ids: [a, b], heart: [(x1 + x2) / 2, yb] });
        }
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
      const dir = children.some((c) => direct.has(c));
      let trunk;
      if (g.sameUnit) {
        const y0 = py(parents[0]) + CH / 2;
        trunk = `M${ox} ${y0}V${busY}`;
        vs(ox, y0, busY, key, dir);
      } else {
        parents.forEach((id) => { vs(px(id), py(id) + CH, busY, key, dir); hs(busY, px(id), ox, key, dir); });
      }
      if (g.sameUnit) paths.push({ d: trunk, ids: parents, children });
      // Окремий відрізок від кожного з батьків — щоб можна було підсвітити лише одного.
      else parents.forEach((id) => paths.push({ d: `M${px(id)} ${py(id) + CH}V${busY}H${ox}`, ids: parents, children, via: id }));
      for (const c of children) {
        paths.push({ d: `M${ox} ${busY}H${px(c)}V${py(c)}`, ids: [...parents, c], child: c });
        hs(busY, ox, px(c), key, direct.has(c));
        vs(px(c), busY, py(c), key, direct.has(c));
      }
    }
    return { paths, H, V };
  }

  // Оцінка: перетини ліній (головне) + накладання шин + загальна довжина.
  // Лінії групуються за смугами висоти, тож порівнюються лише ті, що можуть перетнутись.
  const rowY = (id) => gen.get(id) * (CH + ROW_GAP);
  const BAND = (CH + ROW_GAP) / 2;
  let lastCross = 0, lastDirectCross = 0;
  const DIRECT_CROSS = 8; // перетин прямої лінії «коштує» як 8 звичайних
  function score() {
    const { H, V } = buildEdges(cx, rowY);
    const hb = new Map();
    let cross = 0, dcross = 0, len = 0;
    for (const h of H) {
      len += h.b - h.a;
      const k = Math.floor(h.y / BAND);
      if (!hb.has(k)) hb.set(k, []);
      hb.get(k).push(h);
    }
    for (const v of V) {
      for (let k = Math.floor(v.a / BAND); k <= Math.floor(v.b / BAND); k++) {
        const list = hb.get(k);
        if (list) for (const h of list) if (h.g !== v.g && v.x > h.a + 1 && v.x < h.b - 1 && h.y > v.a + 1 && h.y < v.b - 1) { cross++; if (h.dir || v.dir) dcross++; }
      }
    }
    for (const list of hb.values()) for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) {
      const p = list[i], q = list[j];
      if (p.g !== q.g && Math.abs(p.y - q.y) < 2 && Math.min(p.b, q.b) - Math.max(p.a, q.a) > 1) { cross++; if (p.dir || q.dir) dcross++; }
    }
    lastCross = cross;
    lastDirectCross = dcross;
    let mainSpan = 0;
    for (const id of direct) {
      if (!unitOf.has(id)) continue;
      const x = parentX(id);
      if (x !== null) mainSpan += Math.abs(cx(id) - x);
    }
    return (cross + dcross * (DIRECT_CROSS - 1)) * 100000 + len + mainSpan * 2 + inversions() * 3000;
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
    const arr = [];
    for (const [ps, c] of es) {
      let pa = 0;
      for (const q of ps) pa += slot.get(q);
      pa /= ps.length;
      const y = slot.get(c);
      spread += Math.abs(pa - y) * (direct.has(c) ? 3 : 1);
      // Ребро прямої лінії входить кілька разів: кожен його перетин рахується як DIRECT_CROSS звичайних.
      for (let k = direct.has(c) ? DIRECT_CROSS : 1; k > 0; k--) arr.push([pa, y]);
    }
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

  // У вертикальному режимі шлюб не є жорстким блоком фіксованої ширини:
  // кожна картка має власну координату, а подружжя може розходитись, щоб
  // звільнити місце для обох гілок предків.
  let alignmentError = null;
  if (aligned) {
    // Для дерева предків без повторного входження однієї людини в різні гілки
    // будуємо точну геометрію знизу вгору. Кожна батьківська гілка має власну
    // смугу; дитина стоїть точно посередині батьків (або під єдиним батьком).
    const simple = tree.every(p => (kids.get(p.id)||[]).length <= 1 &&
      partners(p.id).every(id => coparents.get(p.id)?.has(id)));
    const exact = new Map(), seen = new Set();
    let valid = simple;
    function ancestorBranch(id) {
      if (seen.has(id)) { valid=false; return {width:CW, center:CW/2, points:new Map()}; }
      seen.add(id);
      const ps = parentsOf(byId.get(id)).sort((a,b)=>cx(a)-cx(b));
      const branches = ps.map(ancestorBranch);
      const points = new Map();
      let width=0, centers=[];
      for (const branch of branches) {
        centers.push(width+branch.center);
        for (const [p,x] of branch.points) points.set(p,width+x);
        width+=branch.width+UNIT_GAP;
      }
      width=branches.length ? width-UNIT_GAP : CW;
      const center=centers.length ? mean(centers) : CW/2;
      points.set(id,center);
      return {width,center,points};
    }
    if (simple) {
      let left=0;
      const roots=tree.filter(p=>!kids.get(p.id)?.length).sort((a,b)=>cx(a.id)-cx(b.id));
      for (const root of roots) {
        const branch=ancestorBranch(root.id);
        for (const [id,x] of branch.points) exact.set(id,left+x);
        left+=branch.width+UNIT_GAP;
      }
      if (valid && exact.size===tree.length) alignedCenters=exact;
    }

    if (!alignedCenters) {
      // Для загального графа — незалежні X для всіх карток. На відміну від
      // фіксованих пар, відстань між чоловіком та дружиною не обмежена зверху.
      const ids=tree.map(p=>p.id), index=new Map(ids.map((id,i)=>[id,i]));
      const equations=[];
      for (const {parents,children} of groups.values()) {
        const ordered=[...children].sort((a,b)=>cx(a)-cx(b));
        const coeff=new Map();
        const add=(id,w)=>{const i=index.get(id);coeff.set(i,(coeff.get(i)||0)+w);};
        parents.forEach(id=>add(id,1/parents.length));
        add(ordered[0],-0.5);add(ordered[ordered.length-1],-0.5);
        equations.push({terms:[...coeff].filter(([,a])=>Math.abs(a)>1e-9),
          weight:children.some(id=>direct.has(id))?4:1});
      }
      const constraints=rows.filter(Boolean).map(row=>{
        const members=row.flatMap(u=>u.members), shifts=[0];
        for(let i=1;i<members.length;i++){
          const a=unitOf.get(members[i-1]),b=unitOf.get(members[i]);
          shifts[i]=shifts[i-1]+CW+(a===b?COUPLE_GAP:a.sib===b.sib?SIB_GAP:UNIT_GAP);
        }
        return {ids:members.map(id=>index.get(id)),shifts};
      });
      function project(values) {
        for(const {ids,shifts} of constraints){
          const blocks=[];
          for(let i=0;i<ids.length;i++){
            blocks.push({from:i,to:i,sum:values[ids[i]]-shifts[i],n:1});
            while(blocks.length>1){
              const b=blocks[blocks.length-1],a=blocks[blocks.length-2];
              if(a.sum/a.n<=b.sum/b.n)break;
              blocks.pop();a.to=b.to;a.sum+=b.sum;a.n+=b.n;
            }
          }
          for(const b of blocks)for(let i=b.from;i<=b.to;i++)values[ids[i]]=b.sum/b.n+shifts[i];
        }
        return values;
      }
      const residual=(values,terms)=>terms.reduce((v,[i,a])=>v+a*values[i],0);
      const loss=values=>equations.reduce((sum,{terms,weight})=>sum+weight*residual(values,terms)**2,0);
      const rowSums=ids.map(()=>0);
      for(const {terms,weight} of equations){
        const sum=terms.reduce((v,[,a])=>v+Math.abs(a),0);
        for(const [i,a] of terms)rowSums[i]+=weight*Math.abs(a)*sum;
      }
      const step=1/Math.max(1,...rowSums);
      let x=project(ids.map(cx)),z=[...x],t=1,best=[...x],bestLoss=loss(x);
      const limit=Math.min(1800,Math.max(600,Math.floor(400000/Math.max(1,ids.length))));
      for(let k=0;k<limit&&bestLoss>1e-8;k++){
        const gradient=ids.map(()=>0);
        for(const {terms,weight} of equations){
          const r=residual(z,terms);
          for(const [i,a] of terms)gradient[i]+=weight*a*r;
        }
        const next=project(z.map((v,i)=>v-step*gradient[i])),e=loss(next);
        if(e<bestLoss){bestLoss=e;best=[...next];}
        const nextT=(1+Math.sqrt(1+4*t*t))/2;
        z=next.map((v,i)=>v+(t-1)/nextT*(v-x[i]));
        x=next;t=nextT;
      }
      alignedCenters=new Map(ids.map((id,i)=>[id,best[i]]));
    }
    // Порядок подружжя має збігатися з фактичними координатами кінців лінії.
    for(const u of units)u.members.sort((a,b)=>cx(a)-cx(b));
    alignmentError=Math.sqrt([...groups.values()].reduce((sum,{parents,children})=>{
      const xs=children.map(cx);
      return sum+(mean(parents.map(cx))-(Math.min(...xs)+Math.max(...xs))/2)**2;
    },0)/Math.max(1,groups.size));
  }

  const pos = new Map();
  const minX = tree.length ? Math.min(...tree.map(p=>cx(p.id)-CW/2)) : 0;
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
  return { pos, paths, labels, width: maxX + PAD, height: maxY + PAD, cost, crossings: lastCross, directCrossings: lastDirectCross, mirrorH, isolated: isolated.map((p) => p.id), aligned, alignmentError };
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
      '  self.__layoutBudget = d.budget; postMessage({ key: d.key, layout: computeLayout(new Set(d.direct), d.aligned) }); };',
    ].join('\n');
    layoutWorker = new Worker(URL.createObjectURL(new Blob([src], { type: 'text/javascript' })));
    layoutWorker.onmessage = (e) => {
      layoutWorker.busy = false;
      const { key, layout: L } = e.data;
      if (key !== layoutKey || !baseLayout) return;
      L.deep = true;
      L.pos = new Map(L.pos);
      // Перетини прямої лінії важать більше (як і в оцінці всередині computeLayout).
      const weighted = (x) => x.crossings + (x.directCrossings || 0) * 7;
      const fewerCrossings = weighted(L) < weighted(baseLayout) ||
        (weighted(L) === weighted(baseLayout) && L.cost < baseLayout.cost - 1);
      const better = L.aligned
        ? L.alignmentError < baseLayout.alignmentError - 0.05 ||
          (Math.abs(L.alignmentError - baseLayout.alignmentError) <= 0.05 && fewerCrossings)
        : fewerCrossings;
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

function requestDeepLayout(key, direct, aligned = false) {
  if (PRINT || (baseLayout && baseLayout.deep)) return;
  // Попередній розрахунок застарів — зупиняємо його, щоб не стояти в черзі.
  if (layoutWorker && layoutWorker.busy) { layoutWorker.terminate(); layoutWorker = null; }
  const w = getLayoutWorker();
  if (!w) return;
  const lite = people.map(({ id, fatherId, motherId, spouseIds, gender, birthDate, firstName, lastName, patronymic }) =>
    ({ id, fatherId, motherId, spouseIds, gender, birthDate, firstName, lastName, patronymic }));
  w.busy = true;
  w.postMessage({ key, people: lite, direct: [...direct], budget: DEEP_BUDGET, aligned });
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
    ...(p.heart ? { heart: [p.heart[0], fy(p.heart[1])] } : {}),
  }));
  return { ...L, pos, paths };
}
let baseLayout = null, shownFlip = null;
function setBaseLayout(L) { baseLayout = L; layout = flipped ? mirrorLayout(L) : L; shownFlip = flipped; }

// Вибір зберігається лише в цьому браузері. Порожній рядок вимикає акцент.
const lineKey = 'rodovid.lineRoot';
let lineRoot = null;
// На сайті за замовчуванням — кровні родичі та їхні партнери, без родичів партнерів.
// Експортовані HTML/PDF відкриваються повністю, як і раніше.
let familyMode = STATIC ? 'all' : 'blood-spouses';
let familyRoot = null;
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
  if (id) { familyRoot = id; storage.set('rodovid.familyRoot', id); }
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

/* ---------------- перевірка інформації ---------------- */
const Review = window.RodovidReview;
let reviewIndex = new Map(), reviewStates = new Map(), reviewVersion = null;
function reviewFor(p) {
  if (!reviewStates.has(p.id)) reviewStates.set(p.id, Review.state(p,reviewIndex));
  return reviewStates.get(p.id);
}
const reviewerName = r => r?.name || r?.email || 'Користувач Google';
const reviewDate = r => r?.at ? new Date(r.at).toLocaleString('uk-UA',{dateStyle:'medium',timeStyle:'short'}) : '';
function reviewBadge(p) {
  if(compare) return '';
  const state=reviewFor(p), r=state.record;
  const label=state.confirmed?'Підтверджено':'Потребує перевірки';
  const title=state.confirmed?label+' · '+reviewerName(r)+' · '+reviewDate(r):label;
  return `<div class="card-review ${state.confirmed?'verified':'pending'}" title="${esc(title)}"><span>${state.confirmed?'✓':'•'} ${label}</span>${state.confirmed?`<small>${esc(reviewerName(r))}</small>`:''}</div>`;
}
function reviewPanel(p) {
  if(compare) return '';
  const state=reviewFor(p), r=state.record;
  let detail='';
  if(state.confirmed) detail=`<div class="review-author">Підтвердив(-ла) <b>${esc(reviewerName(r))}</b> · ${esc(reviewDate(r))}</div>${r.email && r.email!==r.name?`<div class="review-email">${esc(r.email)}</div>`:''}`;
  else if(state.stale) detail=`<div class="review-author">Після перевірки змінено інформацію. Попередня перевірка — ${esc(reviewerName(r))}, ${esc(reviewDate(r))}.</div>`;
  else if(r?.status==='review') detail=`<div class="review-author">Позначив(-ла) для повторної перевірки ${esc(reviewerName(r))}, ${esc(reviewDate(r))}.</div>`;
  else detail='<div class="review-author">Ще ніхто не підтвердив цей запис.</div>';
  const actions=readOnly()?'':window.RodovidCloud
    ? state.confirmed?'<button class="btn review-reopen" data-act="reopen-review">Потребує повторної перевірки</button>':'<button class="btn primary review-confirm" data-act="confirm-review">✓ Підтвердити інформацію</button>'
    : '<p class="review-local">Для персональної перевірки відкрий хмарну версію та увійди через Google.</p>';
  return `<div class="review-panel person-check ${state.confirmed?'verified':'pending'}"><div class="review-heading">${state.confirmed?'✓ Підтверджено':'Потребує перевірки'}</div>${detail}${actions}</div>`;
}
async function setPersonReview(p, action, button) {
  if (readOnly() || !window.RodovidCloud || !p) return;
  if(!window.confirm(action==='confirm'?'Підтвердити, що ти перевірив(-ла) поточну інформацію про '+fullName(p)+'? Ім’я з Google та дата будуть записані в картці.':'Позначити інформацію про '+fullName(p)+' для повторної перевірки?')) return;
  button.disabled=true;
  try {
    await api('POST','/api/people/'+encodeURIComponent(p.id)+'/verification',{action,version:reviewVersion,fingerprint:Review.fingerprint(p,reviewIndex)});
    await load();
    const fresh=byId.get(p.id);
    if(action==='confirm' && (!fresh || !reviewFor(fresh).confirmed)) toast('Перевірку записано, але дані вже змінилися. Перевірте ще раз.',true);
    else toast(action==='confirm'?'Інформацію підтверджено':'Позначено для повторної перевірки');
  } catch(e) {
    toast(e.message,true);
    if(e.status===409) await load();
  } finally { button.disabled=false; }
}

/* ---------------- фільтр кровної спорідненості ---------------- */
// За замовчуванням — до троюрідних за канонічним рахунком ступенів: поколінь угору до спільного предка + униз ≤ 6.
// Від прапрадіда видно ще онуків, від прапрапрадіда — дітей, далі — лише самих предків прямої лінії.
const KIN_DEGREE = 6;
// degree — межа ступеня спорідненості (Infinity — усі гілки); open — розкриті гілки: людина з усіма нащадками.
function bloodRelativeIds(rows, root, withSpouses = false, degree = Infinity, open = null) {
  const index = new Map(rows.map(p => [p.id, p]));
  if (!index.has(root)) return new Set(index.keys());
  // Спочатку вгору лише по батьках (з найменшим числом поколінь), потім вниз по нащадках цих предків.
  // Не йдемо вгору від кузенів, їхніх партнерів чи інших нащадків.
  const level = new Map([[root, 0]]), up = [root];
  for (let i = 0; i < up.length; i++) {
    const p = index.get(up[i]);
    for (const q of [p.fatherId, p.motherId]) {
      if (!index.has(q) || level.has(q)) continue;
      level.set(q, level.get(up[i]) + 1);
      up.push(q);
    }
  }
  const children = new Map();
  for (const p of rows) for (const id of [p.fatherId, p.motherId]) {
    if (!index.has(id)) continue;
    if (!children.has(id)) children.set(id, []);
    children.get(id).push(p.id);
  }
  // budget — скільки ще поколінь униз дозволено; людина отримує найбільший бюджет з усіх шляхів.
  const budget = new Map(), queue = [];
  const offer = (id, b) => { if ((budget.get(id) ?? -1) < b) { budget.set(id, b); queue.push(id); } };
  for (const [id, u] of level) offer(id, Math.max(0, degree - u));
  for (let i = 0; i < queue.length; i++) {
    const id = queue[i], b = budget.get(id);
    if (b <= 0) continue;
    for (const c of children.get(id) || []) offer(c, b - 1);
  }
  const blood = new Set(budget.keys());
  // Розкрита гілка додається, лише якщо її батько чи мати вже видимі (інакше вона висіла б окремо).
  for (let changed = !!open; changed;) {
    changed = false;
    for (const id of open) {
      const p = index.get(id);
      if (!p || blood.has(id) || ![p.fatherId, p.motherId].some(q => blood.has(q))) continue;
      const stack = [id];
      while (stack.length) { const x = stack.pop(); if (blood.has(x)) continue; blood.add(x); stack.push(...(children.get(x) || [])); }
      changed = true;
    }
  }
  if (!withSpouses) return blood;
  // Лише один крок до подружжя/спільного з кровним родичем батька чи матері.
  // Додані партнери не стають початком нового обходу.
  const visible = new Set(blood);
  for (const p of rows) {
    for (const id of p.spouseIds || []) {
      if (!index.has(id)) continue;
      if (blood.has(p.id)) visible.add(id);
      if (blood.has(id)) visible.add(p.id);
    }
    if (index.has(p.fatherId) && index.has(p.motherId)) {
      if (blood.has(p.fatherId)) visible.add(p.motherId);
      if (blood.has(p.motherId)) visible.add(p.fatherId);
    }
  }
  return visible;
}

// Скільки кровних нащадків приховано під кожною видимою людиною на межі обмеження.
function collapsedDescendants(rows, root, visible) {
  const full = bloodRelativeIds(rows, root, false), index = new Map(rows.map(p => [p.id, p]));
  const children = new Map();
  for (const p of rows) for (const id of [p.fatherId, p.motherId]) {
    if (!id) continue;
    if (!children.has(id)) children.set(id, []);
    children.get(id).push(p.id);
  }
  const out = new Map();
  for (const id of visible) {
    // Дитина пари, де обоє — кровні (наприклад, обоє предки), рахується один раз — під першим видимим із батьків.
    const hiddenKids = (children.get(id) || []).filter(c => full.has(c) && !visible.has(c)
      && [index.get(c).fatherId, index.get(c).motherId].find(q => visible.has(q) && full.has(q)) === id);
    if (!full.has(id) || !hiddenKids.length) continue;
    const seen = new Set(hiddenKids), stack = [...hiddenKids];
    while (stack.length) for (const c of children.get(stack.pop()) || []) {
      if (seen.has(c) || !full.has(c)) continue;
      seen.add(c);
      stack.push(c);
    }
    const n = [...seen].filter(c => !visible.has(c)).length;
    if (n) out.set(id, n);
  }
  return out;
}

// Розкриті вручну гілки (кнопка «+N») та люди, до яких перейшли з пошуку; скидаються зі зміною кореня.
let branchOpen = new Set(), branchRoot = null;
const limitedFamily = () => familyMode === 'blood' || familyMode === 'blood-spouses';

function activeFamilyRoot() {
  return compare?.root || focus?.root || (byId.has(familyRoot) ? familyRoot : lineRoot) || comparisonRoot(people, null);
}

function familyScope() {
  if (familyMode === 'all' || PRINT) return new Set(people.map(p=>p.id));
  const root = activeFamilyRoot();
  if (branchRoot !== root) { branchRoot = root; branchOpen = new Set(); }
  return bloodRelativeIds(people, root, familyMode !== 'blood', limitedFamily() ? KIN_DEGREE : Infinity, branchOpen);
}

// Розкрити всіх нащадків людини на межі; вигляд лишається прив'язаним до її картки.
function expandBranch(id) {
  const before = layout?.pos.get(id);
  const full = bloodRelativeIds(people, activeFamilyRoot(), false), shown = familyScope();
  for (const c of childrenOf(id)) if (full.has(c) && !shown.has(c)) branchOpen.add(c);
  render();
  const after = layout?.pos.get(id);
  if (before && after) {
    view.x += (before.x - after.x) * view.s;
    view.y += (before.y - after.y) * view.s;
    applyView();
  }
}

// Сфера спорідненості перетинається з фільтром версій і деревом предків.
function baseVisibleIds() {
  const scope = familyScope();
  const base = compare ? comparisonVisibleIds(compare.people, compare.root, compare.filter)
    : focus ? focus.visible : scope;
  return new Set([...base].filter(id => scope.has(id) && byId.has(id)));
}

function syncVisibleStats(visible, chainView) {
  $('#treeCount').textContent = `${visible.size} / ${people.length}`;
  $('#treeCount').setAttribute('aria-label', `Показано ${visible.size} із ${people.length} людей`);
  $('#familyMode').value = familyMode;
  const root = byId.get(activeFamilyRoot());
  $('#familyMode').title = (root ? 'Від: ' + fullName(root) + '. ' : '') + (chainView ? 'Тимчасово показано зв’язок' : 'Фільтр спорідненості');
  if (compare) {
    $('#compareCount').hidden = chainView || compare.filter === 'all';
    $('#compareCount').textContent = `Показано ${visible.size} із ${people.length}`;
  }
}

function setFamilyMode(mode) {
  if (!['all','blood','blood-spouses','blood-spouses-all'].includes(mode)) return;
  familyMode = mode;
  if (relation && !selectedId) $('#panel').hidden = true;
  clearRelation(false);
  if (compare) syncComparisonFilter();
  const visible = baseVisibleIds();
  if (selectedId && !visible.has(selectedId)) {
    selectedId = null;
    $('#panel').hidden = true;
  }
  if (compare && !$('#panel').hidden && !selectedId) showCompareSummary();
  else { render(); if (selectedId) renderPanel(); }
  fit();
}
$('#familyMode').onchange = e => setFamilyMode(e.target.value);

// Явний перехід із пошуку чи списку родичів дозволяє переглянути приховану людину.
function revealInFamily(id) {
  if (familyMode === 'all' || familyScope().has(id) || relation?.nodes.includes(id)) return;
  // Згорнута далека гілка: розкриваємо її від найближчого видимого предка, фільтр не вимикаємо.
  if (limitedFamily() && bloodRelativeIds(people, activeFamilyRoot(), familyMode !== 'blood').has(id)) {
    const scope = familyScope(), seen = new Set(), queue = [id, ...spousesOf(byId.get(id))];
    for (let i = 0; i < queue.length; i++) for (const q of parentsOf(byId.get(queue[i]))) {
      if (seen.has(q)) continue;
      seen.add(q);
      if (scope.has(q)) branchOpen.add(queue[i]); else queue.push(q);
    }
    if (familyScope().has(id)) return;
  }
  familyMode = 'all';
  if (compare) syncComparisonFilter();
  toast('Фільтр спорідненості вимкнено для переходу до прихованої людини');
}

/* ---------------- render ---------------- */
function render() {
  reviewIndex=Review.childrenIndex(people);
  reviewStates=new Map();
  // Перевіряємо на повному дереві: під час завантаження версії хтось міг зникнути.
  if (relation && relation.nodes.some(id => !byId.has(id))) clearRelation(false);
  if (focus && !byId.has(focus.root)) { focus = null; document.documentElement.classList.remove('focusing'); }
  if (pickFrom && !byId.has(pickFrom)) clearRelation(false);
  const chainView = !!(relation?.filtered || (pickFrom && pickFiltered));
  $('#focusBar').hidden = !focus || chainView;
  // Явно запитаний зв’язок має пріоритет над глобальним фільтром.
  const visible = relation?.filtered ? new Set(relation.nodes)
    : pickFrom && pickFiltered ? new Set(people.map(p => p.id)) : baseVisibleIds();
  // Звичайне підсвічування також не повинно обривати шлях через приховану людину.
  if (relation && !relation.filtered) for (const id of relation.nodes) if (byId.has(id)) visible.add(id);
  if (pickFrom && byId.has(pickFrom)) visible.add(pickFrom);
  syncVisibleStats(visible, chainView);
  if (focus && !chainView) $('#focusText').innerHTML = `Дерево предків: <b>${esc(shortName(byId.get(focus.root)))}</b> · ${visible.size} із ${people.length}`;
  if (visible.size === people.length && !focus) return renderTree(null);
  const allowed = focus && !chainView ? familyScope() : null;
  const hidden = allowed ? new Map([...visible].map(id => [id, hiddenRelatives(id).filter(x => allowed.has(x)).length]))
    : !chainView && !compare && limitedFamily() ? collapsedDescendants(people, activeFamilyRoot(), visible) : null;
  const P = people, B = byId;
  people = P.filter(p => visible.has(p.id));
  byId = new Map(people.map(p => [p.id, p]));
  try { return renderTree(hidden); } finally { people = P; byId = B; }
}

function renderTree(hidden) {
  $('#empty').hidden = people.length > 0 || !!compare;
  const root = compare && compare.filter !== 'all' ? compare.root : focus?.root || lineRoot;
  const direct = root && byId.has(root) ? ancestorsOf(root, new Set([root])) : new Set();
  const chain = relation?.filtered ? relation : null;
  syncParentAlignmentButton(!!chain);
  const key = chain ? 'relation-chain-v2:' + JSON.stringify([chain.nodes, chain.steps, people.map(p => [p.id, p.spouseIds])])
    : (parentAligned ? 'line-aligned-v4:' : 'line-v4:') + JSON.stringify(root) + JSON.stringify(people.map((p) => [p.id, p.fatherId, p.motherId, p.spouseIds, p.gender, p.birthDate, p.firstName, p.lastName, p.patronymic]));
  if (key !== layoutKey) {
    setBaseLayout(chain ? computeRelationLayout(chain) : cachedLayout(key) || quickLayout(direct, parentAligned));
    layoutKey = key;
    if (!chain) requestDeepLayout(key, direct, parentAligned);
  }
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
  // Ланцюжок від вибраної людини до початку прямої лінії — щоб одразу бачити, ким вона є.
  const kin = accent && selectedId && root && selectedId !== root && byId.has(selectedId) ? kinPathTo(root, selectedId) : null;
  const kinNodes = kin ? new Set([root, ...kin.map((s) => s.to)]) : null;
  const tagged = layout.paths.map((p) => ({ p, rel: !!chain || (!!relation && isRelationPath(p)), main: !!accent && onLine(p),
    kin: !!kin && pathOnSteps(p, kin) }));
  tagged.sort((x, y) => x.rel - y.rel || x.main - y.main || x.kin - y.kin); // підсвічені лінії — поверх інших
  document.documentElement.classList.toggle('relating', !!relation);
  const bands = generationBands(layout, root && layout.pos.has(root) ? root : chain?.a);
  linksEl.innerHTML = bands.map((b, i) => `<rect class="gen-band${b.level === 0 ? ' own' : i % 2 ? ' odd' : ''}" x="0" y="${b.y - ROW_GAP / 2}" width="${layout.width}" height="${CH + ROW_GAP}"/>`).join('')
    + tagged
    .map(({ p, rel, main, kin: k }) => `<path d="${p.d}" class="${p.cls || ''}${rel ? ' rel' : main ? ' direct' : selectedId && !relation && p.ids.includes(selectedId) ? ' hl' : ''}${k ? ' kin' : ''}"/>`)
    .join('') + tagged.filter(({p})=>p.cls==='spouse').map(({p,rel})=>{
      const [a,b]=p.ids.map(id=>layout.pos.get(id));
      if(!a||!b)return '';
      // Центр проміжку між картками, навіть коли шлюбна лінія розтягнута; для дужки — на самій дужці.
      const [x,y]=p.heart || [(a.x+b.x+CW)/2, (a.y+b.y+CH)/2];
      return `<text class="spouse-heart${rel?' rel':''}${p.heart?' detour':''}" x="${x}" y="${y}" text-anchor="middle" dominant-baseline="central" role="img" aria-label="Подружжя">♥</text>`;
    }).join('') + layout.labels.map((l) => `<text x="${l.x}" y="${l.y}">${esc(l.text)}</text>`).join('');
  cardsEl.innerHTML = people.map((p) => {
    const { x, y } = layout.pos.get(p.id);
    const cls = ['card', p.gender, p.deathDate ? 'deceased' : '', p.id === selectedId ? 'selected' : '', p._diff ? 'diff-' + p._diff : '',
      accent ? (p.id === root ? 'direct origin' : direct.has(p.id) ? 'direct' : 'collateral') : '',
      kinNodes && kinNodes.has(p.id) && p.id !== root && p.id !== selectedId ? 'kin' : '',
      relNodes && relNodes.has(p.id) ? 'on-path' : '', relation && (p.id === relation.a || p.id === relation.b) ? 'rel-end' : ''].join(' ');
    return `<div class="${cls}" data-id="${p.id}" style="left:${x}px;top:${y}px">
      ${avatar(p)}
      <div class="name">${esc(p.firstName || 'Без імені')}</div>
      ${p.patronymic ? `<div class="patronymic">${esc(p.patronymic)}</div>` : ''}
      <div class="surname">${esc(p.lastName)}</div>
      <div class="years">${esc(years(p))}</div>
      ${reviewBadge(p)}
      ${hidden && hidden.get(p.id) ? `<button class="expand" data-expand="${p.id}" title="${focus ? 'Показати родичів' : `Показати ще ${hidden.get(p.id)} нащадків`}" aria-label="${focus ? 'Показати родичів' : `Показати ще ${hidden.get(p.id)} нащадків`}">+${hidden.get(p.id)}</button>` : ''}
    </div>`;
  }).join('');
  navState.bands = bands;
  navState.anchor = root && layout.pos.has(root) ? root : chain?.a || null;
  drawMinimapBase(direct, root, relNodes, kinNodes);
  syncGenRail();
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

/* ---------------- навігація: покоління, мінікарта, рівень деталізації ---------------- */
// Нижче цього масштабу текст карток не читається — малюємо лише кольорові плитки (у рази швидше).
const LOD_FAR = 0.3;
const navState = { bands: [], anchor: null, frame: 0, widths: '', far: null };

// Перший показ без кешу: коротка оптимізація, глибшу робить фоновий Worker і підміняє результат.
function quickLayout(direct, aligned) {
  const old = window.__layoutBudget;
  if (!PRINT && !old && getLayoutWorker()) window.__layoutBudget = 80;
  try { return computeLayout(direct, aligned); } finally { window.__layoutBudget = old; }
}

// Назва ряду відносно опорної людини: додатні — старші покоління, від'ємні — молодші.
function generationLabel(level) {
  const up = ['Моє покоління', 'Батьки', 'Дідусі й бабусі', 'Прадіди', 'Прапрадіди'];
  const down = ['', 'Діти', 'Онуки', 'Правнуки', 'Праправнуки'];
  if (level >= 0) return up[level] || `Предки · ${level}-е покоління`;
  return down[-level] || `Нащадки · ${-level}-е покоління`;
}

// Ряди поколінь розкладки (без блоку незв'язаних людей) із діапазоном років народження.
function generationBands(L, anchor) {
  if (!L) return [];
  const iso = new Set(L.isolated || []);
  const rows = new Map();
  for (const [id, q] of L.pos) {
    if (iso.has(id)) continue;
    if (!rows.has(q.y)) rows.set(q.y, []);
    const p = byId.get(id), y = p && Number(year(p.birthDate));
    if (y) rows.get(q.y).push(y);
  }
  const ay = anchor && L.pos.has(anchor) ? L.pos.get(anchor).y : null;
  return [...rows.keys()].sort((a, b) => a - b).map((y) => {
    const ys = rows.get(y).sort((a, b) => a - b);
    // Крайні 10% відкидаємо: одна помилкова дата не має розтягувати підпис.
    const lo = ys[Math.floor(ys.length * 0.1)], hi = ys[Math.ceil(ys.length * 0.9) - 1];
    const level = ay === null ? null : Math.round((ay - y) / (CH + ROW_GAP)) * (flipped ? -1 : 1);
    return { y, level, years: ys.length ? (lo === hi ? `≈${lo}` : `≈${lo}–${hi}`) : '' };
  });
}

function syncGenRail() {
  const rail = $('#genRail');
  if (!rail || PRINT || !rail.children) return;
  const bands = navState.bands;
  if (rail.children.length !== bands.length || rail.dataset.key !== bands.map((b) => b.y + ':' + b.level).join()) {
    rail.dataset.key = bands.map((b) => b.y + ':' + b.level).join();
    rail.innerHTML = bands.map((b) => `<div class="gen-tag${b.level === 0 ? ' own' : ''}"><b>${esc(b.level === null ? 'Покоління' : generationLabel(b.level))}</b>${b.years ? `<small>${esc(b.years)}</small>` : ''}</div>`).join('');
  }
  const h = viewport.clientHeight;
  // Коли ряди надто тісні, лишаємо кожен k-й підпис (і завжди «моє покоління»).
  const every = Math.max(1, Math.ceil(26 / ((CH + ROW_GAP) * view.s)));
  [...rail.children].forEach((el, i) => {
    const top = view.y + bands[i].y * view.s;
    const lvl = bands[i].level ?? i;
    const show = top > 30 && top < h - 8 && (lvl === 0 || ((lvl % every) + every) % every === 0);
    el.hidden = !show;
    if (show) el.style.transform = `translateY(${Math.round(top) - 4}px) translateY(-100%)`;
  });
}

// Мінікарта: усе дерево в мініатюрі з рамкою видимої області; клік або перетягування — перехід.
const minimap = { el: $('#minimap'), base: null, sx: 1, sy: 1, ox: 0, oy: 0, w: 0, h: 0 };
function drawMinimapBase(direct, root, relNodes, kinNodes, list = people) {
  // Під час рендеру people — лише видимі; зберігаємо їх для перемальовування при зміні розміру.
  minimap.args = [direct, root, relNodes, kinNodes, list];
  const el = minimap.el;
  if (!el || PRINT || !layout || !el.getContext) return;
  const big = layout.width > viewport.clientWidth * 1.6 || layout.height > viewport.clientHeight * 1.6;
  el.hidden = !big || !list.length;
  if (el.hidden) return;
  const dpr = window.devicePixelRatio || 1;
  const w = el.clientWidth || 220, h = el.clientHeight || 64;
  if (el.width !== Math.round(w * dpr)) el.width = Math.round(w * dpr);
  if (el.height !== Math.round(h * dpr)) el.height = Math.round(h * dpr);
  minimap.w = w; minimap.h = h;
  // Невелике вертикальне/горизонтальне розтягування допустиме, але вузький ланцюжок не займає всю мапу.
  const u = Math.min(w / layout.width, h / layout.height);
  minimap.sx = Math.min(w / layout.width, u * 3); minimap.sy = Math.min(h / layout.height, u * 3);
  minimap.ox = (w - layout.width * minimap.sx) / 2; minimap.oy = (h - layout.height * minimap.sy) / 2;
  const base = minimap.base || (minimap.base = document.createElement('canvas'));
  base.width = el.width; base.height = el.height;
  const g = base.getContext('2d');
  if (!g) return;
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.clearRect(0, 0, w, h);
  const css = getComputedStyle(el);
  const color = (n, f) => css.getPropertyValue(n).trim() || f;
  const tones = { other: color('--mm-card', '#c9c3b8'), direct: color('--mm-direct', '#16705c'), mark: color('--mm-mark', '#b57824') };
  const cw = Math.max(1, CW * minimap.sx), ch = Math.max(1.5, CH * minimap.sy);
  const layers = [[], [], []];
  for (const p of list) {
    const q = layout.pos.get(p.id);
    if (!q) continue;
    const end = relation && (p.id === relation.a || p.id === relation.b);
    const k = p.id === selectedId || p.id === root || end || kinNodes?.has(p.id) ? 2 : direct.has(p.id) || relNodes?.has(p.id) ? 1 : 0;
    layers[k].push(q);
  }
  [tones.other, tones.direct, tones.mark].forEach((fill, k) => {
    g.fillStyle = fill;
    for (const q of layers[k]) {
      const grow = k === 2 ? 1.5 : 0;
      g.fillRect(minimap.ox + q.x * minimap.sx - grow, minimap.oy + q.y * minimap.sy - grow, cw + grow * 2, ch + grow * 2);
    }
  });
  drawMinimapView();
}
function drawMinimapView() {
  const el = minimap.el;
  if (!el || el.hidden || !minimap.base || !el.getContext) return;
  const g = el.getContext('2d');
  if (!g) return;
  const dpr = window.devicePixelRatio || 1;
  g.setTransform(1, 0, 0, 1, 0, 0);
  g.clearRect(0, 0, el.width, el.height);
  g.drawImage(minimap.base, 0, 0);
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  const x = minimap.ox - view.x / view.s * minimap.sx, y = minimap.oy - view.y / view.s * minimap.sy;
  const w = availableWidth() / view.s * minimap.sx, h = viewport.clientHeight / view.s * minimap.sy;
  // Рамка не зникає навіть на великому масштабі.
  const rw = Math.max(6, w), rh = Math.max(6, h);
  g.fillStyle = 'rgba(47,93,80,.12)';
  g.strokeStyle = getComputedStyle(el).getPropertyValue('--mm-frame').trim() || '#2f5d50';
  g.lineWidth = 1.5;
  g.fillRect(x + (w - rw) / 2, y + (h - rh) / 2, rw, rh);
  g.strokeRect(x + (w - rw) / 2, y + (h - rh) / 2, rw, rh);
}
function minimapGoTo(e) {
  const r = minimap.el.getBoundingClientRect();
  const wx = (e.clientX - r.left - minimap.ox) / minimap.sx, wy = (e.clientY - r.top - minimap.oy) / minimap.sy;
  view.x = availableWidth() / 2 - wx * view.s;
  view.y = viewport.clientHeight / 2 - wy * view.s;
  scheduleView();
}
if (minimap.el) {
  minimap.el.addEventListener('pointerdown', (e) => {
    e.stopPropagation();
    minimap.el.setPointerCapture?.(e.pointerId);
    minimap.dragging = true;
    canvas.style.transition = '';
    minimapGoTo(e);
  });
  minimap.el.addEventListener('pointermove', (e) => { if (minimap.dragging) minimapGoTo(e); });
  const stop = () => { minimap.dragging = false; };
  minimap.el.addEventListener('pointerup', stop);
  minimap.el.addEventListener('pointercancel', stop);
}

// Шлях від опорної людини до вибраної (кешується, бо рендер викликається часто).
let kinCache = { key: null, steps: null };
function kinPathTo(from, to) {
  const key = from + '>' + to + '#' + people.length;
  if (kinCache.key !== key || kinCache.people !== people) kinCache = { key, people, steps: findRelationPath(from, to) };
  return kinCache.steps && kinCache.steps.length ? kinCache.steps : null;
}

// Пан і жести: не частіше одного разу за кадр.
function scheduleView() {
  if (PRINT || navState.frame) return;
  navState.frame = requestAnimationFrame(() => { navState.frame = 0; applyView(); }) || 0;
}

// Поворот iPad/телефона чи зміна вікна: та сама точка дерева лишається в центрі, мінікарта — чіткою.
if (!PRINT && typeof ResizeObserver !== 'undefined') {
  let last = null;
  new ResizeObserver(() => {
    const w = viewport.clientWidth, h = viewport.clientHeight;
    if (last && layout && (last.w !== w || last.h !== h)) {
      view.x += (w - last.w) / 2;
      view.y += (h - last.h) / 2;
    }
    last = { w, h };
    if (layout && minimap.args) drawMinimapBase(...minimap.args);
    scheduleView();
  }).observe(viewport);
}

function applyView(animate) {
  if (PRINT) return;
  // На загальному плані тонкі зв’язки не мають зникати або зливатися. Змінні чіпаємо лише при зміні значень,
  // бо кожен запис перераховує стилі всіх ліній.
  const widths = Math.max(2, 0.75 / view.s).toFixed(2) + '|' + Math.max(4, 2 / view.s).toFixed(2);
  if (widths !== navState.widths) {
    navState.widths = widths;
    const [branch, direct] = widths.split('|');
    linksEl.style.setProperty('--branch-width', branch + 'px');
    linksEl.style.setProperty('--direct-width', direct + 'px');
  }
  const far = view.s < LOD_FAR;
  if (far !== navState.far) { navState.far = far; viewport.classList.toggle('lod-far', far); }
  canvas.style.transition = animate ? 'transform .35s ease' : '';
  canvas.style.transform = `translate(${view.x}px,${view.y}px) scale(${view.s})`;
  $('#genRail')?.classList.toggle('animating', !!animate);
  syncGenRail();
  drawMinimapView();
}

function availableWidth() {
  const w = viewport.clientWidth;
  return !$('#panel').hidden && w > 700 ? w - Math.min(500, w - 20) : w;
}

function minZoom() {
  if (!layout) return 0.15;
  return Math.min(0.15, availableWidth() / layout.width, viewport.clientHeight / layout.height);
}

function fit(animate = true) {
  if (!layout || !people.length) return;
  const inset = compare ? ($('#compareBar').offsetHeight || 0) + 20 : 0;
  const vw = availableWidth(), vh = Math.max(1, viewport.clientHeight - inset);
  view.s = Math.max(Math.min(minZoom(), vh / layout.height), Math.min(1, vw / layout.width, vh / layout.height));
  view.x = (vw - layout.width * view.s) / 2;
  view.y = inset + Math.max(0, (vh - layout.height * view.s) / 2);
  applyView(animate);
}

function centerOn(id, animate = true) {
  const p = layout && layout.pos.get(id);
  if (!p) return;
  const vw = availableWidth(), vh = viewport.clientHeight;
  view.s = Math.max(view.s, 0.7);
  view.x = vw / 2 - (p.x + CW / 2) * view.s;
  view.y = vh / 2 - (p.y + CH / 2) * view.s;
  applyView(animate);
}

function zoomAt(factor, px, py) {
  const s = Math.max(minZoom(), Math.min(2.5, view.s * factor));
  view.x = px - ((px - view.x) / view.s) * s;
  view.y = py - ((py - view.y) / view.s) * s;
  view.s = s;
  scheduleView();
}

async function load() {
  try {
    const d = STATIC || (compare ? { people: compare.people } : await api('GET', '/api/people'));
    people = d.people;
    reviewVersion = d.version || null;
    byId = new Map(people.map((p) => [p.id, p]));
    lineRoot = chooseRoot();
    if (!compare) familyRoot = lineRoot || comparisonRoot(people, storage.get('rodovid.familyRoot') || familyRoot);
    if (pendingRestoredFocus && !compare) {
      const old = pendingRestoredFocus;
      pendingRestoredFocus = null;
      if (byId.has(old.root)) {
        focus = { root: old.root, visible: new Set([...old.visible].filter(id => byId.has(id))) };
        document.documentElement.classList.add('focusing');
        $('#focusBar').hidden = false;
        updateFocusBar();
      }
    }
    if (selectedId && !byId.has(selectedId)) closePanel();
    render();
    if (selectedId) renderPanel();
    window.RodovidMap?.refresh();
    if (firstLoad) {
      firstLoad = false;
      if (PRINT) preparePrint();
      else {
        fit(false);
        // Перший кадр — одразу на корені, без анімованого переходу від загального плану.
        if (lineRoot && view.s < 0.35) centerOn(lineRoot, false);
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
  if (e.target.closest('.zoom, .empty, #minimap')) return;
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
    scheduleView();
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
    scheduleView();
  }
});

function endPointer(e) {
  if (!pointers.has(e.pointerId)) return;
  const tap = gesture && !gesture.moved && pointers.size === 1;
  pointers.delete(e.pointerId);
  if (tap) {
    if (gesture.expand) (focus ? expandFocus : expandBranch)(gesture.expand); else if (gesture.card) select(gesture.card); else closePanel();
  }
  if (pointers.size) startGesture(); else { gesture = null; viewport.classList.remove('dragging'); }
}
viewport.addEventListener('pointerup', endPointer);
viewport.addEventListener('pointercancel', endPointer);

viewport.addEventListener('wheel', (e) => {
  e.preventDefault();
  if (e.ctrlKey || e.metaKey) { const p = local(e); zoomAt(Math.exp(-e.deltaY * 0.01), p.x, p.y); }
  else { view.x -= e.deltaX; view.y -= e.deltaY; scheduleView(); }
}, { passive: false });
document.addEventListener('gesturestart', (e) => e.preventDefault());

$('#zoomIn').onclick = () => zoomAt(1.25, viewport.clientWidth / 2, viewport.clientHeight / 2);
$('#zoomOut').onclick = () => zoomAt(0.8, viewport.clientWidth / 2, viewport.clientHeight / 2);
$('#fitBtn').onclick = () => relation?.filtered ? fitNodes(relation.nodes) : fit();

// Клавіатура для полотна: стрілки — пан, +/− — масштаб, 0 — усе дерево, Home — до початку прямої лінії.
document.addEventListener('keydown', (e) => {
  if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey) return;
  const t = e.target;
  if (t && (t.closest?.('input, textarea, select, [contenteditable], .modal:not([hidden]), dialog[open]') || t.isContentEditable)) return;
  if (!layout || !people.length) return;
  const step = e.shiftKey ? 320 : 90, cx = availableWidth() / 2, cy = viewport.clientHeight / 2;
  const act = {
    ArrowLeft: () => { view.x += step; scheduleView(); }, ArrowRight: () => { view.x -= step; scheduleView(); },
    ArrowUp: () => { view.y += step; scheduleView(); }, ArrowDown: () => { view.y -= step; scheduleView(); },
    '+': () => zoomAt(1.25, cx, cy), '=': () => zoomAt(1.25, cx, cy), '-': () => zoomAt(0.8, cx, cy),
    '0': () => $('#fitBtn').click(),
    Home: () => { const id = selectedId || focus?.root || lineRoot; if (id) centerOn(id); },
  }[e.key];
  if (!act) return;
  e.preventDefault();
  canvas.style.transition = '';
  act();
});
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
  if (relation?.filtered) fitNodes(relation.nodes); else fit();
};

// Режим зберігається в браузері; ланцюжок зв'язку має власне компонування.
function syncParentAlignmentButton(chain = !!relation?.filtered) {
  const btn = $('#alignParentsBtn');
  btn.disabled = chain;
  btn.classList.toggle('active', parentAligned);
  btn.setAttribute('aria-pressed', String(parentAligned));
  btn.title = chain ? 'Недоступно в режимі лише ланцюжка' : parentAligned
    ? 'Повернути звичайне компонування' : 'Вирівняти батьків над групами їхніх дітей';
}
syncParentAlignmentButton();
$('#alignParentsBtn').onclick = () => {
  if (relation?.filtered) return;
  parentAligned = !parentAligned;
  storage.set('rodovid.parentAligned', parentAligned ? '1' : '0');
  if (parentAligned) {
    flipped = false;
    storage.set('rodovid.flipped', '0');
    syncFlipBtn();
  }
  syncParentAlignmentButton();
  render();
  fit();
};

/* ---------------- details panel ---------------- */
function select(id) {
  if (!byId.has(id)) return false;
  if (pickFrom) {
    const a = pickFrom, filtered = pickFiltered;
    finishPick(false);
    if (a !== id) { showRelation(a, id, filtered); return false; }
  }
  if (relation?.filtered && !relation.nodes.includes(id)) {
    clearRelation(false);
    toast('Фільтр зв’язку знято для переходу до іншої людини');
  }
  // Картки ланцюжка відкриваються без зміни попередніх фільтрів дерева.
  if (!relation?.filtered) {
    revealInFamily(id);
    revealInComparison([id]);
    if (focus && !focus.visible.has(id)) revealInFocus(id);
  }
  selectedId = id;
  render();
  renderPanel();
  return true;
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

// Архівні свідчення й місця належать конкретній людині; у Sheets зберігаються як JSON.
const houseCatalog = [{"id":"130","title":"№130 · Бохонки й Горбалі","period":"1857–1914 · Зона пошуку","lat":49.787072,"lng":23.680424,"radius":55,"description":"У цьому домі народилася Катерина Горбаль 1857 року. Після її шлюбу з Іваном Бохонком у №130 записували дітей, а згодом і онуків. Серед них Катерина Бохонко, майбутня Мельник, у метриці 1914 року.","note":"Зона між підписами 129 і 131. На плані видно перекреслення й накладені цифри. Котра саме споруда відповідала №130, ще не доведено. Однойменний номер у середмісті виключено.","docs":[{"url":"https://archium.tsdial.archives.gov.ua/static/files/104/1043920.jpg","title":"Катерина, 1857 ↗ 1316/1708"},{"url":"https://archium.tsdial.archives.gov.ua/static/files/159/1590599.jpg","title":"Іван, 1878 ↗ 6452/6221"},{"url":"https://archium.tsdial.archives.gov.ua/static/files/159/1590534.jpg","title":"Пелагія, 1896 ↗ 6452/6329"},{"url":"https://archium.tsdial.archives.gov.ua/static/files/158/1582990.jpg","title":"Микола, 1901 ↗ 6456/6775"},{"url":"https://archium.tsdial.archives.gov.ua/static/files/159/1593431.jpg","title":"Катерина, 1914 ↗ 6457/7151"}]},{"id":"77","title":"№77 · Бохонки й Легани","period":"1857–1902 · Ймовірна будівля","lat":49.784832,"lng":23.684675,"radius":35,"description":"У шлюбі Дмитра Бохонка й Анни Леган 1857 року вказано №77. Той самий номер мають записи їхніх шістьох синів і дітей Михайла Бохонка та Анни Смітки.","note":"Праворуч від позначення 551 є блідий рожевий підпис. На більшому фрагменті північніше читається №76. У записі про смерть Михайла 1901 року один над одним стоять 135 і 77. Без пояснення писаря окрему адресу №135 родині не приписую.","docs":[{"url":"https://archium.tsdial.archives.gov.ua/static/files/104/1041711.jpg","title":"Шлюб, 1857 ↗ 1321/2168"},{"url":"https://archium.tsdial.archives.gov.ua/static/files/104/1043910.jpg","title":"Близнюки, 1871 ↗ 1316/1781"},{"url":"https://archium.tsdial.archives.gov.ua/static/files/158/1589090.jpg","title":"Шлюб, 1891 ↗ 6448/5876"},{"url":"https://archium.tsdial.archives.gov.ua/static/files/158/1582990.jpg","title":"Смерть, 1901 ↗ 6456/6775"},{"url":"https://archium.tsdial.archives.gov.ua/static/files/158/1589126.jpg","title":"Ілля, 1902 ↗ 6448/5894"}]},{"id":"167","title":"№167 · Бохонки й Цуньовські","period":"1833–1873 · Зона пошуку","lat":49.788007,"lng":23.672795,"radius":85,"description":"Петро Бохонко та Євдокія Цуньовська. Їхні сини Дмитро й Іван народилися у №167. У шлюбі Івана з Катериною Горбаль 1873 року цей номер повторено.","note":"Число 167 читається на довгій смузі між сусідніми дворами. У межах смуги є кілька контурів. Овал охоплює двір, окрема хата невідома.","docs":[{"url":"https://archium.tsdial.archives.gov.ua/static/files/104/1044457.jpg","title":"Дмитро, 1835 ↗ 1309/1145"},{"url":"https://archium.tsdial.archives.gov.ua/static/files/104/1044373.jpg","title":"Іван, 1841 ↗ 1309/1179"},{"url":"https://archium.tsdial.archives.gov.ua/static/files/158/1589055.jpg","title":"Шлюб, 1873 ↗ 6448/5845"}]},{"id":"165","title":"№165 · Горбалі й Брудні","period":"1826–1833 · Зона пошуку","lat":49.788137,"lng":23.673625,"radius":65,"description":"Степан Горбаль та Марія, дочка Григорія Брудного. У записі про народження Миколи 18 травня 1829 року вказано №165. Його ототожнення з батьком Катерини Горбаль імовірне.","note":"Пошукова зона біля №167. Підписи наступних садиб накладаються на номери ділянок і межі. Надійно прочитати 165 на окремій споруді не вдалося.","docs":[{"url":"https://archium.tsdial.archives.gov.ua/static/files/104/1044404.jpg","title":"Микола, 1829 ↗ 1309/1126"}]},{"id":"142","title":"№142 · Олексій Горбаль","period":"1835 · Ймовірна будівля","lat":49.787266,"lng":23.677503,"radius":35,"description":"18 березня 1835 року в №142 записаний Олексій. Батьки Степан Горбаль і Марія, дочка Григорія Брудного, збігаються з подружжям із №165.","note":"Ймовірне читання на кінці будівлі біля 741, поруч із 141 і 143. До створення карти минуло 44 роки. Сам збіг батьків не доводить переселення.","docs":[{"url":"https://archium.tsdial.archives.gov.ua/static/files/104/1044457.jpg","title":"Олексій, 1835 ↗ 1309/1145"}]},{"id":"240","title":"№240 · Пилати й Колодії","period":"1868–1901 · Ймовірна будівля","lat":49.786847,"lng":23.65693,"radius":40,"description":"Михайло Пилат та Анастасія Колодій. Їхня дочка Марія народилася у №240 28 червня 1876 року. Під час вінчання з Іваном Бохонком у 1901 році біля Марії знову стоїть №240, біля Івана — №130.","note":"На видовженій жовтій будівлі поруч із чорним 988 читається 240. Остання цифра розмита. Враховано послідовність сусідніх номерів.","docs":[{"url":"https://archium.tsdial.archives.gov.ua/static/files/158/1589062.jpg","title":"Шлюб, 1868 ↗ 6448/5834"},{"url":"https://archium.tsdial.archives.gov.ua/static/files/159/1590583.jpg","title":"Марія, 1876 ↗ 6452/6211"},{"url":"https://archium.tsdial.archives.gov.ua/static/files/158/1589082.jpg","title":"Шлюб, 1901 ↗ 6448/5891"}]},{"id":"245","title":"№245 · Колодії та Смолки","period":"1831–1840 · Зона пошуку","lat":49.786975,"lng":23.654944,"radius":100,"description":"Подружжя Антонія Колодія й Софії Смолки. У №245 записано Тетяну, Євдокію, Онуфрія та Анастасію. Імовірно, саме ця Анастасія одружилася з Михайлом Пилатом.","note":"Група дворів біля підписів 246 і 248. Деякі цифри виправлено. Позначення на будівлі біля 1014 можна прочитати як 545. Точну прив’язку №245 залишено відкритою.","docs":[{"url":"https://archium.tsdial.archives.gov.ua/static/files/104/1044431.jpg","title":"Онуфрій, 1837 ↗ 1309/1157"},{"url":"https://archium.tsdial.archives.gov.ua/static/files/104/1044469.jpg","title":"Анастасія, 1840 ↗ 1309/1171"}]},{"id":"221","title":"№221 · Анна Смітка","period":"1891 і 1902 · Номер читається","lat":49.786924,"lng":23.65995,"radius":35,"description":"На вінчанні з Михайлом Бохонком 16 листопада 1891 року Анна вказана під №221, Михайло під №77. У записі від 24 лютого 1902 року Анна вже вдова Михайла. Знову читається №221.","note":"Номер видно на довгій жовтій будівлі між 222 і 220. Два записи дозволяють пов’язати Анну з цим номером у різні роки. Дати її проживання залишаються невідомими.","docs":[{"url":"https://archium.tsdial.archives.gov.ua/static/files/158/1589090.jpg","title":"Анна, ліворуч унизу ↗ 6448/5876"},{"url":"https://archium.tsdial.archives.gov.ua/static/files/158/1589114.jpg","title":"Вдова, праворуч угорі ↗ 6448/5893"}]},{"id":"111","title":"№111 · Анна Маркун","period":"1902 · Номер читається","lat":49.786635,"lng":23.686244,"radius":35,"description":"У шлюбному записі Іллі Бохонка та Анни Маркун від 8 вересня 1902 року фігурують два номери. Для Іллі це №77, для Анни — №111.","note":"Під правою частиною суміжних будівель із номерами 660/2 і 660/1 видно рожеве 111. У шлюбній книзі немає доказу, що після весілля пара мешкала тут.","docs":[{"url":"https://archium.tsdial.archives.gov.ua/static/files/158/1589126.jpg","title":"Шлюб, 1902 ↗ 6448/5894"}]},{"id":"57","title":"№57 · Можливий ранній запис Бохонків","period":"1830 · гіпотеза · Номер читається","lat":49.785725,"lng":23.678572,"radius":30,"description":"21 липня 1830 року у №57 записаний Іван. Формула батьків схожа на запис Петра та Євдокії з №167. Цю дитину не ототожнено з Іваном, народженим 1841 року.","note":"Підпис 57 видно під жовтим контуром з номером 523. Будинок на плані читається, зв’язок з потрібною родиною поки не доведено.","docs":[{"url":"https://archium.tsdial.archives.gov.ua/static/files/104/1044462.jpg","title":"Іван, 1830 ↗ 1309/1130"}]}];
const mapAsset = 'maps/horodok-google-maps.html';
const mapPublic = 'https://bbucorp.github.io/rodovid/' + mapAsset;
const listField = value => {
  try {
    const items = Array.isArray(value) ? value : JSON.parse(value || '[]');
    return Array.isArray(items) ? items.filter(x => x && typeof x === 'object' && !Array.isArray(x)) : [];
  } catch { return []; }
};
function webURL(v) {
  try { const u = new URL(String(v || '').trim()); return ['https:', 'http:'].includes(u.protocol) ? u.href : ''; }
  catch { return ''; }
}
function imageURL(v) {
  return webURL(v) || (/^data:image\/(?:jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(v || '') ? v : '');
}
const isScan = url => /\.(?:jpe?g|png|webp)(?:[?#]|$)/i.test(url || '');
// Ключ для порівняння посилань: http/https і кінцевий «/» не роблять із документа інший.
function urlKey(v) {
  const url = webURL(v);
  if (!url) return imageURL(v);
  const u = new URL(url);
  u.protocol = 'https:';
  if (/(^|\.)familysearch\.org$/i.test(u.hostname) && /^\/ark:/i.test(u.pathname)) { u.search = ''; u.hostname = 'www.familysearch.org'; }
  u.hash = '';
  return u.href.replace(/\/$/, '');
}
const documentKeys = docs => new Set(docs.flatMap(d => [urlKey(d.url), urlKey(d.image)]).filter(Boolean));
function sourceLabel(url) {
  const u = new URL(url);
  const scan = u.pathname.match(/([^/]+)\.(?:jpe?g|png|webp)$/i);
  return scan ? 'Скан ' + scan[1] : 'Джерело · ' + u.hostname.replace(/^www\./, '');
}

// Лише підписи для читача: дані картки не змінюються.
const isHypothesis = s => /гіпотез|припущен|припуска|ймовірн|імовірн|вірогідн|можлив|не доведен|не ототожнен|не підтверджен/i.test(String(s || ''));
const isUncertainDate = s => /[?~≈]|(?:^|[\s(])(?:бл\.|ок\.|близько|приблизно|орієнтовно|можливо|ймовірно|імовірно|між|до|після)(?=[\s\d])|\d{4}\s*(?:[–—-]|\/|або)\s*\d{4}/i.test(String(s || ''));
const badge = (kind, text) => `<span class="pc-badge ${kind}">${esc(text)}</span>`;
const pointURL = (p) => 'https://www.google.com/maps/search/?api=1&query=' + encodeURIComponent([p.lat, p.lng].join(','));
function coordinates(p) {
  if (String(p.lat ?? '').trim() === '' || String(p.lng ?? '').trim() === '') return null;
  const lat = Number(p.lat), lng = Number(p.lng);
  return Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180 ? { lat, lng } : null;
}
function resolvedPlace(raw) {
  const h = houseCatalog.find(h => h.id === String(raw.houseId));
  if (!h) return raw;
  return { ...raw, title: raw.title || 'Городок, ' + h.title, period: raw.period || h.period,
    lat: h.lat, lng: h.lng, radius: h.radius, mapNote: h.note, mapDescription: h.description };
}
const archiveHost = /archium|archives\.gov\.ua|archivelviv|familysearch|szukajwarchiwach|geneteka|agad\.gov\.pl|archivinformationsystem/i;
const archiveName = '(?:ЦДІАЛ|ЦДАВО|ДАЛО|ДАТО|ДАІФО|ДАРО|ДАВО|АУСБУЛО|AGAD)(?:\\s+України)?';
const archivePart = '[\\wА-яІіЇїЄєҐґ-]+';
const archiveImage = '(?:,?\\s*(?:зображення|зобр|арк|кадр|к)\\.?\\s*\\d+(?:\\/\\d+)?)?';
// Шифр справи поруч із посиланням: «ЦДІАЛ України, ф. 201, оп. 4а, спр. 7077, зобр. 118», «ЦДІАЛ 201/4а/7524 кадр126», «FamilySearch DGS 115942060, зобр.203/249».
const archiveRef = new RegExp(`${archiveName},?\\s*(?:м\\.\\s*[^,]+,\\s*)?(?:ф\\.\\s*${archivePart},?\\s*оп\\.\\s*${archivePart},?\\s*спр\\.\\s*${archivePart}|[РP]?-?\\d+[а-яa-z]?\\/\\d+[а-яa-z]?\\/\\d+[а-яa-z]?)${archiveImage}|FamilySearch\\s+DGS\\s*\\d+${archiveImage}`, 'giu');
// Фонд, вказаний один раз над списком справ: «ЦДІАЛ України, м. Львів, ф. 201, оп. 4а.»
const archiveFund = new RegExp(`${archiveName},?\\s*(?:м\\.\\s*[^,]+,\\s*)?ф\\.\\s*${archivePart},?\\s*оп\\.\\s*[\\wА-яІіЇїЄєҐґ]+`, 'giu');
const archiveCase = new RegExp(`^спр\\.\\s*${archivePart}${archiveImage}`, 'iu');
// Без назви архіву («201/4а/5703 к.393») — лише для сканів ЦДІАЛ (archium).
const bareCase = new RegExp(`(?<![\\d/])\\d+\\/\\d+[а-яa-z]?\\/\\d+[а-яa-z]?${archiveImage}`, 'giu');
function shortReference(ref) {
  const m = ref.match(/^(\S+?)[\s,].*?ф\.\s*([^\s,]+),?\s*оп\.\s*([^\s,]+),?\s*спр\.\s*([^\s,]+)(?:,?\s*(?:зображення|зобр|арк|кадр|к)\.?\s*(\d+(?:\/\d+)?))?/iu);
  return m ? `${m[1]} ${m[2]}/${m[3]}/${m[4]}${m[5] ? ' · зобр. ' + m[5] : ''}` : ref;
}
const sourceURLs = /https?:\/\/[^\s<>"\]]+/gi;
const trimURL = s => s.replace(/[.,;:)»]+$/, '');
const hasWords = s => /[\p{L}\d]/u.test(s);
// Пояснення до посилання — речення перед ним (після попереднього посилання). Текст біографії не змінюється.
function sourceContext(before, after, previous = '') {
  const max = 360;
  const lines = before.split('\n'), same = lines.at(-1);
  // URL окремим рядком пояснює рядок над ним; посилання посеред рядка — текст перед ним у тому ж рядку.
  let text = (hasWords(same) ? same : lines.filter(hasWords).at(-1) || '').replace(/[\s(;,:—–-]+$/, '').trim();
  // «URL ; URL» — друге посилання стосується того самого речення.
  if (!hasWords(text) && previous) return previous;
  if (!hasWords(text)) text = (after.replace(sourceURLs, ' ').match(/^[\s;,.)]*([^\n]*?[.!?…])(?=\s|$)/u)?.[1] || '').trim();
  text = text.replace(/^[\s.,;:)]+/, '');
  if ((text.match(/\(/g) || []).length > (text.match(/\)/g) || []).length) text += ')';
  if (text.length <= max) return text;
  const sentences = text.split(/(?<=[.!?…»])\s+(?=[«"(\p{Lu}])/u);
  let out = sentences.pop();
  while (sentences.length && out.length + sentences.at(-1).length < max) out = sentences.pop() + ' ' + out;
  return out.length > max + 140 ? '…' + out.slice(-max).replace(/^\S*\s/, '') : out;
}
function sourceReference(context, before, sameLine, url) {
  const own = context.match(archiveRef) || sameLine.match(archiveRef);
  if (own) return own.at(-1);
  const item = context.match(archiveCase), fund = before.match(archiveFund);
  if (item && fund) return `${fund.at(-1)}, ${item[0].replace(/^Спр/, 'спр')}`;
  const bare = /archium\.tsdial/i.test(url) && (context.match(bareCase) || sameLine.match(bareCase));
  return bare ? 'ЦДІАЛ ' + bare.at(-1) : '';
}
// Витягує з біографії й короткого опису архівні посилання з поясненням і шифром; один URL — одне джерело.
function biographySources(text) {
  const found = new Map();
  for (const paragraph of String(text || '').split(/\n\s*\n/)) {
    const matches = [...paragraph.matchAll(sourceURLs)];
    let previousEnd = 0, previousContext = '';
    matches.forEach((match, n) => {
      const url = webURL(trimURL(match[0])), key = urlKey(url);
      const end = match.index + match[0].length;
      const before = paragraph.slice(previousEnd, match.index);
      const after = paragraph.slice(end, matches[n + 1]?.index ?? paragraph.length).split('\n')[0];
      const sameLine = paragraph.slice(paragraph.lastIndexOf('\n', match.index - 1) + 1, match.index) + after;
      previousEnd = end;
      const context = sourceContext(before, after, previousContext);
      previousContext = context;
      if (!url || !(isScan(url) || archiveHost.test(new URL(url).hostname))) return;
      const reference = sourceReference(context, paragraph.slice(0, match.index), sameLine.replace(sourceURLs, ' '), url);
      if (!found.has(key)) found.set(key, { url, reference: '', contexts: new Set() });
      const item = found.get(key);
      if (context) item.contexts.add(context);
      if (!item.reference && reference) item.reference = reference.replace(/\s+/g, ' ').trim();
    });
  }
  return [...found.values()].map(({ url, reference, contexts }) => ({
    title: reference ? shortReference(reference) : sourceLabel(url), url, image: isScan(url) ? url : '', reference,
    evidence: [...contexts].join('\n'), status: 'review'
  }));
}
function legacySources(p) {
  // Старі посилання з описів показуємо окремо, поки не встановлено конкретний акт/рядок.
  const existing = documentKeys(listField(p.documents));
  return biographySources([p.summary, p.biography].filter(Boolean).join('\n')).filter(d => !existing.has(urlKey(d.url)));
}
function personPlaces(p) {
  return listField(p.places).map(resolvedPlace);
}
// Можливий збіг тільки за іменем, прізвищем і роком зі вже дослідженої карти.
const mapPersons = [
  ['Катерина','Горбаль','1857','130','1043920','Народження Катерини Горбаль 1857 р., №130.'],
  ['Катерина','Бохонко','1914','130','1593431','Метрика 1914 р. Катерини Бохонко (майбутньої Мельник); у дослідженні вказаний №130.'],
  ['Дмитро','Бохонко','1835','167','1044457','Народження Дмитра Бохонка 1835 р., №167.'],
  ['Іван','Бохонко','1841','167','1044373','Народження Івана Бохонка 1841 р., №167.'],
  ['Іван','Бохонко','1830','57','1044462','Запис 21 липня 1830 р. у №57. Зв’язок із родиною лишається гіпотезою.'],
  ['Микола','Горбаль','1829','165','1044404','Народження 18 травня 1829 р., №165; ототожнення з батьком Катерини потребує перевірки.'],
  ['Олексій','Горбаль','1835','142','1044457','Запис 18 березня 1835 р., №142. Батьки Степан Горбаль і Марія, дочка Григорія Брудного.'],
  ['Марія','Пилат','1876','240','1590583','Народження 28 червня 1876 р., №240; батьки Михайло Пилат та Анастасія Колодій.'],
  ['Онуфрій','Колодій','1837','245','1044431','Запис 1837 р., №245; батьки Антоній Колодій і Софія Смолки.'],
  ['Анастасія','Колодій','1840','245','1044469','Запис 1840 р., №245; ототожнення з дружиною Михайла Пилата імовірне.']
];
function mapMatches(p) {
  const norm = x=>String(x || '').trim().toLocaleLowerCase('uk');
  return mapPersons.filter(([name,surname,y]) => norm(p.firstName)===norm(name) &&
    [p.lastName,p.maidenName].some(s=>norm(s)===norm(surname)) && year(p.birthDate)===y);
}
function mapDocumentSuggestions(p) {
  const seen=documentKeys([...listField(p.documents),...legacySources(p)]);
  return mapMatches(p).flatMap(([, , ,house,scan,evidence])=>{
    const h=houseCatalog.find(x=>x.id===house), d=h?.docs.find(d=>d.url.includes('/'+scan+'.'));
    if(!d || seen.has(urlKey(d.url))) return [];
    seen.add(urlKey(d.url));
    return [{ title:d.title, url:d.url, image:d.url, evidence:evidence+' Звірити оригінал і точний рядок.', status:'review', contextLabel:'Зіставлення з дослідженням карти 1879 року' }];
  });
}

function candidateHouses(p) {
  const urls = new Set([...listField(p.documents), ...legacySources(p)].flatMap(d => [webURL(d.url), webURL(d.image)]).filter(Boolean));
  const assigned = new Set(listField(p.places).map(x => String(x.houseId)));
  const matches=new Set(mapMatches(p).map(m=>m[3]));
  return houseCatalog.filter(h => !assigned.has(h.id) && (matches.has(h.id) || h.docs.some(d => urls.has(d.url))));
}
function documentReviewPanel(p,d,i) {
  const s=Review.documentState(p,d), r=s.record, ready=Review.documentReady(d);
  const who=r ? '<small>'+esc(reviewerName(r))+' · '+esc(reviewDate(r))+'</small>' : '';
  const action=s.confirmed?'reopen':'confirm';
  return '<div class="review-panel '+(s.confirmed?'verified':'pending')+'"><div class="review-heading">'+(s.confirmed?'✓ Документ перевірено людиною':'● Документ потребує перевірки')+'</div>'+who+
    (!readOnly() && window.RodovidCloud ? '<button class="btn '+(s.confirmed?'':'primary')+'" data-act="document-review" data-doc-index="'+i+'" data-review-action="'+action+'" '+(!ready&&!s.confirmed?'disabled':'')+'>'+(s.confirmed?'Потребує повторної перевірки':'Підтвердити документ')+'</button>':'')+
    (!ready?'<small>Для перевірки потрібні фрагмент, переклад і місце запису.</small>':'')+'</div>';
}
async function setDocumentReview(p,button) {
  const d=listField(p.documents)[Number(button.dataset.docIndex)], action=button.dataset.reviewAction;
  if(!d||!window.RodovidCloud||readOnly())return;
  if(!confirm(action==='confirm'?'Підтвердити, що ви звірили саме цей фрагмент, його переклад і зв’язок із людиною?':'Повернути документ на повторну перевірку?'))return;
  button.disabled=true;
  try {await api('POST','/api/people/'+encodeURIComponent(p.id)+'/verification',{action,version:reviewVersion,documentFingerprint:Review.documentFingerprint(d)}); await load(); toast('Статус документа оновлено');}
  catch(e){toast(e.message,true);if(e.status===409)await load();}finally{button.disabled=false;}
}
// Скан (цілий або вирізаний за координатами) — той самий вигляд у картці та у вікні збільшення.
function scanMarkup(src, crop, alt, lazy = true) {
  const box = crop ? ` style="position:relative;overflow:hidden;aspect-ratio:${crop.w}/${crop.h}"` : '';
  const pic = crop ? ` style="position:absolute;width:${100*crop.W/crop.w}%;max-width:none;max-height:none;height:auto;left:${-100*crop.x/crop.w}%;top:${-100*crop.y/crop.h}%"` : '';
  return `<div class="scan-crop"${box}><img${pic} src="${esc(src)}"${lazy ? ' loading="lazy"' : ''} referrerpolicy="no-referrer" alt="${esc(alt)}"></div>`;
}
function scanParts(d) {
  const url = webURL(d.url), image = imageURL(d.image) || (isScan(url) ? url : '');
  return { url, image, fragment: imageURL(d.fragment), crop: Review.crop(d.crop), source: url || (image && webURL(image)) };
}
const cleanNote = s => String(s || '').replace(/^Посилання з попередньої біографії цієї людини; конкретний запис ще не звірено\.\s*/, '').replace(/https?:\/\/\S+/g, '').replace(/[ \t]+/g, ' ').trim();
const cleanRef = d => String(d.reference || '').replace(/https?:\/\/\S+/g, '').trim();
const isContext = d => /^Для зіставлення · /.test(d.title || '');
function documentTitle(d, i) {
  const ref = cleanRef(d);
  const title = /^Архівний скан/.test(d.title) && ref ? ref.slice(0, 105) + (ref.length > 105 ? '…' : '') : d.title || 'Документ ' + (i + 1);
  return title.replace(/^Для зіставлення · /, '');
}
// Збіг усіх змістовних полів означає той самий рядок того самого скану.
function recordLineKey(d) {
  const norm = v => String(v || '').replace(/\s+/g, ' ').trim().toLocaleLowerCase('uk');
  const content = [d.locator, d.crop, d.fragment, d.translation, d.transcription, cleanNote(d.evidence)].map(norm);
  return content.some(Boolean) ? content.join('|') : ['ref', norm(d.reference), norm(String(d.title || '').replace(/^Для зіставлення · /, ''))].join('|');
}
// Один скан показується один раз; різні рядки на ньому лишаються окремими. Дані не змінюються.
function documentGroups(p) {
  const items = listField(p.documents).map((d, i) => ({ d, i, url: urlKey(d.url), scan: urlKey(d.image) || (isScan(webURL(d.url)) ? urlKey(d.url) : '') }));
  const byKey = new Map(), groups = [];
  for (const item of [...items].sort((a, b) => !a.scan - !b.scan || a.i - b.i)) {
    const key = item.scan || item.url;
    let group = key && byKey.get(key);
    if (!group) { group = []; groups.push(group); }
    group.push(item);
    if (key) byKey.set(key, group);
    if (item.url && !byKey.has(item.url)) byKey.set(item.url, group);
  }
  const rank = d => (Review.documentState(p, d).confirmed ? 1000 : 0) + (Review.documentReady(d) ? 500 : 0) + Object.values(d).filter(Boolean).length;
  return groups.map(group => {
    const lines = new Map();
    for (const item of group.sort((a, b) => a.i - b.i)) {
      const key = recordLineKey(item.d), line = lines.get(key);
      if (!line) lines.set(key, { d: item.d, i: item.i, copies: 0 });
      else {
        line.copies++;
        if (rank(item.d) > rank(line.d)) Object.assign(line, { d: item.d, i: item.i });
      }
    }
    const list = [...lines.values()];
    return {
      index: group[0].i, lines: list,
      ready: list.some(l => Review.documentReady(l.d)),
      context: list.every(l => isContext(l.d)),
      confirmed: list.filter(l => Review.documentState(p, l.d).confirmed).length,
    };
  }).sort((a, b) => a.index - b.index);
}
const candidateDocs = p => [...legacySources(p), ...mapDocumentSuggestions(p)];
function documentStatus(group, candidate) {
  if (candidate) return badge('candidate', 'Кандидат · Потребує перевірки');
  const n = group.lines.length, k = group.confirmed;
  if (k === n) return badge('fact', '✓ Перевірено людиною');
  if (k) return badge('pending', `Перевірено ${k} із ${n}`);
  return group.ready ? badge('pending', 'Чекає перевірки') : badge('uncertain', 'Без розмітки рядка');
}
function documentLine(p, line, number, total, candidate, shown) {
  const { d, i, copies } = line;
  const { url, image, fragment, crop, source } = scanParts(d);
  const scan = fragment || image;
  const view = [urlKey(scan), fragment ? '' : d.crop || ''].join('|');
  const ref = cleanRef(d), note = cleanNote(d.evidence), title = documentTitle(d, i);
  const fields = (label, value, cls = '') => value ? `<div class="record-label">${label}</div><p class="record-text ${cls}">${esc(value)}</p>` : '';
  const repeated = shown.has(view);
  shown.add(view);
  return `<div class="doc-line">
    ${total > 1 ? `<h5>Запис ${number} із ${total}: ${esc(title)}</h5>` : ''}
    ${isHypothesis([note, d.title].join(' ')) ? `<p>${badge('hypothesis', 'Припущення — не встановлений факт')}</p>` : ''}
    ${note && note !== ref ? `<div class="record-label">${candidate ? (d.contextLabel ? 'Звідки взято посилання' : 'Пояснення в біографії') : 'Що це доводить'}</div><p class="connection">${esc(note)}</p>` : ''}
    ${fields('Де в документі', d.locator)}
    ${scan && !repeated ? `<a class="scan-frame" href="${esc(source || scan)}" data-scan-view data-scan-full="${esc(image)}" data-scan-fragment="${esc(fragment)}" data-scan-crop="${esc(crop ? d.crop : '')}" data-scan-source="${esc(source || '')}" data-scan-caption="${esc([d.locator, d.translation || note].filter(Boolean).join('\n'))}">${scanMarkup(scan, fragment ? null : crop, 'Скан документа: ' + title)}<span>🔍 ${crop || fragment ? 'Збільшити фрагмент' : 'Збільшити скан'}</span></a>` : ''}
    ${d.translation ? fields('Переклад рядка', d.translation) : `<p class="record-empty">${candidate && !note ? 'Посилання наведене в описі без пояснення. Який рядок стосується людини, ще не встановлено.' : 'Конкретний рядок і переклад ще не звірено.'}</p>`}
    ${d.transcription ? `<details class="verbatim"><summary>Текст оригіналу</summary><p class="record-text" dir="auto">${esc(d.transcription)}</p></details>` : ''}
    ${ref && title !== ref ? `<p class="record-reference">${esc(ref)}</p>` : ''}
    ${copies ? `<p class="record-reference">Однакових копій цього запису: ${copies} (показано один раз)</p>` : ''}
    ${p && !candidate ? documentReviewPanel(p, d, i) : ''}
  </div>`;
}
function documentCard(p, group, { candidate = false, expanded = false } = {}) {
  const first = group.lines[0];
  const links = new Map();
  for (const { d } of group.lines) {
    const { url, image, source } = scanParts(d);
    if (source) links.set(urlKey(source), [source, archiveHost.test(new URL(source).hostname) ? 'Відкрити в архіві ↗' : 'Відкрити джерело ↗']);
    if (url && webURL(image) && urlKey(image) !== urlKey(url)) links.set(urlKey(image), [image, 'Прямий файл скану ↗']);
  }
  const shown = new Set();
  return `<details class="evidence-card doc-item${candidate ? ' is-candidate' : ''}" data-record-index="${candidate ? '' : group.index}" ${expanded ? 'open' : ''}>
    <summary><strong>${esc(documentTitle(first.d, first.i))}</strong>${candidate && cleanNote(first.d.evidence) ? `<span class="pc-excerpt">${esc(cleanNote(first.d.evidence))}</span>` : ''}<span class="pc-badges">${documentStatus(group, candidate)}${group.context ? badge('uncertain', 'Для зіставлення') : ''}${group.lines.length > 1 ? badge('neutral', 'Записів на скані: ' + group.lines.length) : ''}</span></summary>
    ${group.lines.map((line, n) => documentLine(p, line, n + 1, group.lines.length, candidate, shown)).join('')}
    ${[...links.values()].map(([href, label]) => `<a class="record-link" href="${esc(href)}" target="_blank" rel="noopener noreferrer">${label}<small>${esc(new URL(href).hostname.replace(/^www\./, ''))}</small></a>`).join('')}
  </details>`;
}
function sourceCard(d, i, candidate = false, p = null, expanded = false) {
  const group = { index: i, lines: [{ d, i, copies: 0 }], ready: Review.documentReady(d), context: isContext(d),
    confirmed: p && Review.documentState(p, d).confirmed ? 1 : 0 };
  return documentCard(p, group, { candidate, expanded });
}
function documentSection(p) {
  const groups = documentGroups(p), candidates = candidateDocs(p);
  const lines = groups.flatMap(g => g.lines);
  const translated = lines.filter(l => Review.documentReady(l.d)).length;
  const confirmed = groups.reduce((n, g) => n + g.confirmed, 0);
  const folded = (label, list, render, open = false) => list.length ? `<details class="source-group" ${open ? 'open' : ''}><summary>${label} · ${list.length}</summary>${list.map(render).join('')}</details>` : '';
  const primary = groups.filter(g => g.ready && !g.context);
  return `<h3 class="pc-title">Документи та докази</h3>
    ${groups.length ? `<p class="doc-count">Сканів і джерел: ${groups.length} · Записів із перекладом: ${translated} із ${lines.length} · Перевірено: ${confirmed}</p>` : ''}
    ${primary.map((g, n) => documentCard(p, g, { expanded: n === 0 })).join('')}
    ${folded('Для зіставлення', groups.filter(g => g.ready && g.context), g => documentCard(p, g))}
    ${folded('Очікують розмітки', groups.filter(g => !g.ready), g => documentCard(p, g), !primary.length)}
    ${candidates.length ? '<p class="pc-hint">Кандидати — це посилання, знайдені в описах і дослідженнях. Вони ще не є доказом про цю людину.</p>' : ''}
    ${folded('Знайдені кандидати', candidates.map((d, i) => [d, i]), ([d, i]) => sourceCard(d, i, true, p, !groups.length && !i), !groups.length)}
    ${!groups.length && !candidates.length ? '<p class="record-empty">У картці ще немає документів.</p>' : ''}
    ${!readOnly() ? '<button class="btn record-add" data-act="documents">Додати або змінити документи</button>' : ''}`;
}
function personStory(p) {
  const story=String(p.biography||'').trim();
  if(!story)return '';
  const lines=story.split(/\n+/).map(x=>x.trim()).filter(Boolean);
  return `<div class="research"><h4>Історія та нотатки дослідження</h4>${lines.map(line=>{
    const html=line.split(/(https?:\/\/[^\s<>"\]]+)/gi).map((s,i)=>{
      if(!(i%2))return esc(s);
      const clean=s.replace(/[.,;:)]+$/,''), url=webURL(clean);
      return url?`<a target="_blank" rel="noopener noreferrer" href="${esc(url)}">${esc(sourceLabel(url))} ↗</a>${esc(s.slice(clean.length))}`:esc(s);
    }).join('');
    return isHypothesis(line) ? `<p class="is-hypothesis">${badge('hypothesis','Припущення')} ${html}</p>` : '<p>'+html+'</p>';
  }).join('')}</div>`;
}
function placeStatus(p, kind) {
  if (kind === 'candidate') return badge('candidate', 'Кандидат · Можливий зв’язок');
  if (kind === 'event') return badge('neutral', 'Місце події') + (isUncertainDate(p.date) ? badge('uncertain', 'Непевна дата') : '');
  const date = isUncertainDate(p.period) ? badge('uncertain', 'Непевна дата') : '';
  if (p.status === 'confirmed') return badge('fact', 'Підтверджено джерелом') + date;
  return (isHypothesis([p.title, p.period, p.evidence].join(' ')) ? badge('hypothesis', 'Припущення') : badge('pending', 'Потребує перевірки')) + date;
}
function placeCard(p, candidate = false, event = false) {
  const co = coordinates(p), historic = houseCatalog.some(h => h.id === String(p.houseId));
  const q = co ? [co.lat, co.lng].join(',') : p.title;
  const google = q ? 'https://www.google.com/maps/search/?api=1&query=' + encodeURIComponent(q) : '';
  return `<article class="evidence-card place-card${candidate ? ' is-candidate' : ''}">
    <h4>${esc(p.title || 'Місце')}</h4>
    <div class="pc-badges">${placeStatus(p, candidate ? 'candidate' : event ? 'event' : 'residence')}</div>
    ${p.period ? `<p class="record-reference">${esc(p.period)}</p>` : ''}
    ${historic ? `<div class="map-compare" data-house="${esc(p.houseId)}"><div class="map-canvas"><p class="record-empty">Завантаження історичної карти…</p></div><div class="map-slider"><span>Сучасна</span><input type="range" min="0" max="100" value="65" aria-label="Прозорість плану 1879 року"><span>1879</span><output>65%</output></div><a class="record-link" href="${STATIC ? mapPublic : mapAsset}#h${esc(p.houseId)}" target="_blank" rel="noopener noreferrer">Відкрити історичну карту окремо ↗</a><p class="map-credit">© OpenStreetMap contributors · ЦДІАЛ України · Gesher Galicia</p></div>` : ''}
    ${co ? `<div class="map-coordinates">${co.lat}, ${co.lng}${p.radius ? ' · радіус ≈ ' + esc(p.radius) + ' м' : ''}</div>` : '<p class="record-reference">Точні координати не встановлено</p>'}
    ${p.evidence ? `<div class="record-label">Зв’язок із людиною</div><p class="record-text">${esc(p.evidence)}</p>` : ''}
    ${p.mapDescription ? `<div class="record-label">Дані карти (про будинок)</div><p class="record-text">${esc(p.mapDescription)}</p>` : ''}
    ${p.mapNote ? `<p class="map-warning">${esc(p.mapNote)}</p>` : ''}
    ${q ? `<details class="google-preview" ${historic || event ? '' : 'open'}><summary>Перегляд Google Maps</summary><div class="google-frame" data-google="${esc(q)}"></div></details>` : ''}
    ${google ? `<a class="record-link secondary" href="${esc(google)}" target="_blank" rel="noopener noreferrer">${co ? 'Відкрити точку' : 'Знайти місце'} в Google Maps ↗</a>` : ''}
  </article>`;
}
function placeSection(p) {
  const places = [...new Map(personPlaces(p).map(x => [JSON.stringify(x), x])).values()], candidates = candidateHouses(p);
  // Місця народження/смерті не прирівнюємо до адрес проживання.
  const lifeEvents = [
    p.birthPlace && { title: p.birthPlace, date: p.birthDate, period: ['Місце народження', p.birthDate].filter(Boolean).join(' · ') },
    p.deathPlace && { title: p.deathPlace, date: p.deathDate, period: ['Місце смерті / поховання', p.deathDate].filter(Boolean).join(' · ') }
  ].filter(Boolean);
  return `<h3 class="pc-title">Місця проживання</h3>
    ${places.map(x => placeCard(x)).join('')}
    ${!places.length ? '<p class="record-empty">Адреса проживання ще не встановлена. Можна додати координати або вибрати будинок із карти Городка.</p>' : ''}
    ${candidates.length ? '<h4 class="record-divider">Будинки з тих самих джерел — звірити конкретну особу</h4>' + candidates.map(h => placeCard(resolvedPlace({houseId:h.id}), true)).join('') : ''}
    ${lifeEvents.length ? '<h4 class="record-divider">Місця життєвих подій (не обов’язково проживання)</h4>' + lifeEvents.map(x=>placeCard(x, false, true)).join('') : ''}
    ${!readOnly() ? '<button class="btn record-add" data-act="places">＋ Додати або змінити місця</button>' : ''}`;
}
let historicMapPromise;
function historicMap() {
  if (!historicMapPromise) historicMapPromise = fetch(STATIC ? mapPublic : mapAsset)
    .then(r => { if (!r.ok) throw Error('Карта недоступна'); return r.text(); })
    .then(html => {
      const svg = new DOMParser().parseFromString(html, 'text/html').querySelector('#live');
      if (!svg || !svg.querySelector('#plan')) throw Error('Не знайдено історичний шар');
      return svg;
    }).catch(e => { historicMapPromise = null; throw e; });
  return historicMapPromise;
}
function activateMaps(section) {
  for (const block of section.querySelectorAll('.map-compare')) {
    if (block.dataset.started) continue;
    block.dataset.started = '1';
    historicMap().then(original => {
      if (!block.isConnected) return;
      const svg = original.cloneNode(true), marker = svg.querySelector('a[href="#h' + block.dataset.house + '"] circle');
      if (!marker) throw Error('Точку не знайдено');
      const x = Number(marker.getAttribute('cx')), y = Number(marker.getAttribute('cy'));
      const radius = houseCatalog.find(h=>h.id===block.dataset.house)?.radius || 40;
      const width = Math.max(330, radius * 4), height = width * .72;
      svg.setAttribute('viewBox', [x-width/2,y-height/2,width,height].join(' '));
      svg.removeAttribute('id');
      svg.removeAttribute('width');
      // Прибираємо чужі позначки; точка й радіус лишаються поверх обох шарів.
      svg.querySelectorAll('a[href^="#h"], circle.radius').forEach(n => n.remove());
      svg.querySelectorAll('script, foreignObject').forEach(n=>n.remove());
      const ns='http://www.w3.org/2000/svg';
      const zone=document.createElementNS(ns,'circle');
      for (const [k,v] of Object.entries({cx:x,cy:y,r:radius,fill:'#a75c1630',stroke:'#a75c16','stroke-width':3,'stroke-dasharray':'6 4'})) zone.setAttribute(k,v);
      const pin=document.createElementNS(ns,'circle');
      for (const [k,v] of Object.entries({cx:x,cy:y,r:7,fill:'#a75c16',stroke:'#fff','stroke-width':2})) pin.setAttribute(k,v);
      svg.append(zone,pin);
      const layer=svg.querySelector('#plan');
      // У картці одна незалежна копія; id не дублюємо в DOM.
      layer.removeAttribute('id');
      const slider=block.querySelector('input');
      slider.oninput=()=>{ layer.setAttribute('opacity', Number(slider.value)/100); block.querySelector('output').textContent=slider.value+'%'; };
      slider.oninput();
      block.querySelector('.map-canvas').replaceChildren(svg);
    }).catch(()=>{ if (block.isConnected) block.querySelector('.map-canvas').textContent='Не вдалося завантажити накладення. Відкрий повну карту нижче.'; });
  }
  for (const d of section.querySelectorAll('.google-preview')) {
    const frame=d.querySelector('.google-frame');
    const load=()=>{ if (!d.open || frame.firstChild) return;
      const iframe=document.createElement('iframe');
      iframe.title='Google Maps — місце'; iframe.loading='lazy'; iframe.referrerPolicy='no-referrer';
      iframe.src='https://maps.google.com/maps?output=embed&z=16&q='+encodeURIComponent(frame.dataset.google);
      frame.append(iframe);
    };
    d.ontoggle=load; load();
  }
}
let personTab = 'description', tabPerson = null;
function showPersonTab(tab) {
  personTab = tab;
  for (const b of $('#panelBody').querySelectorAll('[data-person-tab]')) {
    b.classList.toggle('active', b.dataset.personTab === tab);
    b.setAttribute('aria-selected', String(b.dataset.personTab === tab));
  }
  for (const s of $('#panelBody').querySelectorAll('[data-person-section]')) {
    s.hidden = s.dataset.personSection !== tab;
    if (!s.hidden && tab === 'places') activateMaps(s);
  }
}

function renderPanel() {
  const p = byId.get(selectedId);
  if (!p) return closePanel();
  const panel = $('#panel');
  const actionsOpen = panel.hidden || tabPerson !== p.id || panel.querySelector('.person-options')?.open !== false;
  if (tabPerson !== p.id) { tabPerson=p.id; personTab='description'; panel.scrollTop=0; }
  const fact = (label, date, place) => {
    const v = [date, place].filter(Boolean).join(', ');
    if (!v) return '';
    const notes = (isUncertainDate(date) ? badge('uncertain', 'Непевна дата') : '') + (isHypothesis(v) ? badge('hypothesis', 'Припущення') : '');
    return `<dt>${label}</dt><dd>${esc(v)}${notes ? `<span class="pc-badges">${notes}</span>` : ''}</dd>`;
  };
  const parents = parentsOf(p), spouses = spousesOf(p), children = childrenOf(p.id), sibs = siblingsOf(p);
  const section = (title, ids) => (ids.length ? `<h4>${title}</h4>${relChips(ids)}` : '');
  const spouseWord = p.gender === 'M' ? 'Дружина' : p.gender === 'F' ? 'Чоловік' : 'Подружжя';

  const openRecords=personTab==='documents' ? [...panel.querySelectorAll('.doc-item[open]')].map(d=>d.dataset.recordIndex).filter(Boolean) : [];
  $('#panelBody').innerHTML = `
    <div class="p-head">
      ${avatar(p, 'xl')}
      <div><h2>${esc(fullName(p))}</h2>
      <div class="sub">${p.maidenName ? `дів. ${esc(p.maidenName)} · ` : ''}${esc(years(p))}</div></div>
    </div>
    <div class="person-tools">${reviewPanel(p)}<details class="person-options"${actionsOpen ? ' open' : ''}><summary>Дії</summary>
    ${readOnly() ? '' : `<div class="p-actions">
      <button class="btn primary wide" data-act="edit">Редагувати</button>
      ${p.fatherId && byId.has(p.fatherId) ? '' : '<button class="btn" data-act="father">＋ Батько</button>'}
      ${p.motherId && byId.has(p.motherId) ? '' : '<button class="btn" data-act="mother">＋ Мати</button>'}
      <button class="btn" data-act="spouse">＋ ${spouseWord}</button>
      <button class="btn" data-act="child">＋ Дитина</button>
    </div>`}
    <div class="view-actions">
      ${!focus && !compare ? `<button class="btn wide" data-act="pin">${lineRoot === p.id ? 'Прибрати акцент' : 'Пряма лінія від цієї людини'}</button>` : ''}
      <button class="btn" data-act="focus">🌳 Дерево предків</button>
      ${window.RodovidMap ? '<button class="btn" data-act="map">🗺️ Предки на карті</button>' : ''}
      <button class="btn" data-act="lineage">⬆ Виділити предків</button>
      <button class="btn" data-act="relate">🔗 Зв'язок з…</button>
      <button class="btn" data-act="relate-filter">🔗 Зв'язок + фільтр</button>
    </div>
    ${readOnly() ? '' : '<div class="p-delete"><button class="link danger" data-act="delete">Видалити людину</button></div>'}
    </details></div>
    <div class="person-tabs" role="tablist" aria-label="Інформація про людину">
      <button role="tab" id="tab-description" aria-controls="section-description" data-person-tab="description">Біографія</button>
      <button role="tab" id="tab-documents" aria-controls="section-documents" data-person-tab="documents">Документи <small>${documentGroups(p).length + candidateDocs(p).length}</small></button>
      <button role="tab" id="tab-places" aria-controls="section-places" data-person-tab="places">Місця <small>${listField(p.places).length + candidateHouses(p).length}</small></button>
    </div>
    <section class="person-section" role="tabpanel" id="section-description" aria-labelledby="tab-description" data-person-section="description">
    ${compareDetails(p)}
    <h3 class="pc-title">Біографія</h3>
    ${p.summary ? `<div class="person-summary">${p.summary.split(/\n+/).filter(Boolean).map(t=>t.startsWith('Розбіжність')?`<p class="discrepancy">${esc(t)}</p>`:isHypothesis(t)?`<p class="is-hypothesis">${badge('hypothesis','Припущення')} ${esc(t)}</p>`:`<p>${esc(t)}</p>`).join('')}</div>` : ''}
    <dl class="facts">
      ${fact('Народження', p.birthDate, p.birthPlace)}
      ${fact('Смерть', p.deathDate, p.deathPlace)}
      ${fact('Рід занять', '', p.occupation)}
      ${fact('Контакти', '', p.contacts)}
    </dl>
    ${personStory(p)}
    <div class="rel">
      ${section('Батьки', parents)}
      ${section('Подружжя', spouses)}
      ${section('Діти', children)}
      ${section('Брати й сестри', sibs)}
    </div>
    </section>
    <section class="person-section" role="tabpanel" id="section-documents" aria-labelledby="tab-documents" data-person-section="documents" hidden>${personTab === 'documents' ? documentSection(p) : ''}</section>
    <section class="person-section" role="tabpanel" id="section-places" aria-labelledby="tab-places" data-person-section="places" hidden>${personTab === 'places' ? placeSection(p) : ''}</section>
    `;
  if(openRecords.length) for(const record of panel.querySelectorAll('.doc-item')){
    record.open=openRecords.includes(record.dataset.recordIndex);
    if(record.open && record.closest('.source-group'))record.closest('.source-group').open=true;
  }
  panel.hidden = false;
  showPersonTab(personTab);
}

/* ---------------- збільшення скану ---------------- */
const SCAN_ZOOM = [1, 1.5, 2, 3, 4, 6];
let scanState = null;
function renderScan() {
  const { full, fragment, crop, whole, zoom } = scanState;
  const mark = whole && crop && !fragment ? `<i class="scan-mark" style="left:${100*crop.x/crop.W}%;top:${100*crop.y/crop.H}%;width:${100*crop.w/crop.W}%;height:${100*crop.h/crop.H}%"></i>` : '';
  const picture = whole ? scanMarkup(full, null, 'Повний скан документа', false) : scanMarkup(fragment || full, fragment ? null : crop, 'Фрагмент документа', false);
  $('#scanStage').innerHTML = `<div class="scan-zoom" style="width:${zoom*100}%">${picture}${mark}</div>`;
  $('#scanZoomValue').textContent = Math.round(zoom*100) + '%';
  $('#scanMode').hidden = !(full && (fragment || crop));
  $('#scanMode').textContent = whole ? 'Фрагмент' : 'Увесь аркуш';
}
function openScan(link) {
  const d = link.dataset;
  const fragment = d.scanFragment || '', crop = Review.crop(d.scanCrop), full = d.scanFull || '';
  scanState = { full, fragment, crop, whole: !(fragment || crop), zoom: 1 };
  $('#scanCaption').textContent = d.scanCaption || '';
  $('#scanSource').hidden = !d.scanSource;
  if (d.scanSource) $('#scanSource').href = d.scanSource;
  renderScan();
  $('#scanDialog').showModal();
  $('#scanStage').scrollTop = $('#scanStage').scrollLeft = 0;
}
function zoomScan(step) {
  if (!scanState) return;
  const at = SCAN_ZOOM.indexOf(scanState.zoom);
  scanState.zoom = SCAN_ZOOM[Math.max(0, Math.min(SCAN_ZOOM.length - 1, at + step))];
  renderScan();
}
$('#scanZoomIn').onclick = () => zoomScan(1);
$('#scanZoomOut').onclick = () => zoomScan(-1);
$('#scanMode').onclick = () => { scanState.whole = !scanState.whole; scanState.zoom = 1; renderScan(); };
$('#scanStage').onclick = () => { if (scanState) { scanState.zoom = scanState.zoom === 1 ? 3 : 1; renderScan(); } };

$('#panelBody').addEventListener('keydown', (e) => {
  const tab = e.target.closest('[data-person-tab]');
  if (!tab || !['ArrowLeft', 'ArrowRight'].includes(e.key)) return;
  const tabs = [...$('#panelBody').querySelectorAll('[data-person-tab]')];
  const next = tabs[(tabs.indexOf(tab) + (e.key === 'ArrowRight' ? 1 : tabs.length - 1)) % tabs.length];
  e.preventDefault();
  next.focus();
  next.click();
});
$('#panelBody').addEventListener('click', async (e) => {
  const scan=e.target.closest('[data-scan-view]');
  if(scan){
    e.preventDefault();
    openScan(scan);
    return;
  }
  const tab = e.target.closest('[data-person-tab]');
  if (tab) {
    const p=byId.get(selectedId), key=tab.dataset.personTab;
    const section=$('#panelBody').querySelector('[data-person-section="'+key+'"]');
    if (!section.innerHTML && p) section.innerHTML=key==='documents'?documentSection(p):placeSection(p);
    $('#panel').scrollTop=0;
    return showPersonTab(key);
  }
  const go = e.target.closest('[data-goto]');
  if (go) { if (select(go.dataset.goto)) centerOn(go.dataset.goto); return; }
  const act = e.target.closest('[data-act]');
  if (!act) return;
  const p = byId.get(selectedId);
  const a = act.dataset.act;
  if (a === 'document-review') return setDocumentReview(p,act);
  if (a === 'confirm-review' || a === 'reopen-review') return setPersonReview(p,a==='confirm-review'?'confirm':'reopen',act);
  if (a === 'relate' || a === 'relate-filter') return startPick(p.id, a === 'relate-filter');
  if (a === 'pin') return pinLine(lineRoot === p.id ? null : p.id);
  if (a === 'focus') return startFocus(p.id);
  if (a === 'map') return window.RodovidMap.showPerson(p.id);
  if (a === 'lineage') return showLineage(p.id);
  if (a === 'documents' || a === 'places') { openEditor(p); return $('#edit-'+a).scrollIntoView({block:'start'}); }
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
  if (relation?.filtered && $('#editor').hidden && $('#settings').hidden && $('#versions').hidden) return clearRelation();
  if (focus && $('#panel').hidden && $('#editor').hidden && $('#settings').hidden && $('#versions').hidden) return exitFocus();
  if (compare && compare.filter !== 'all' && $('#panel').hidden && $('#editor').hidden && $('#settings').hidden && $('#versions').hidden && !relation) return setComparisonFilter('all');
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

const recordFields = {
  documents: [['title','Назва / тип документа'],['reference','Архів, фонд, опис, справа, аркуш / акт'],['url','Посилання на оригінал'],['image','Пряме посилання на скан / зображення'],['locator','Де саме згадка: сторінка, рядок, колонка'],['crop','Координати фрагмента: x,y,ширина,висота,ширина оригіналу,висота оригіналу (пікселі)'],['fragment','Посилання на готовий вирізаний фрагмент (необов’язково)'],['transcription','Повний текст оригіналу'],['translation','Повний переклад українською'],['evidence','Що саме запис доводить для цієї людини'],['status','Статус перевірки']],
  places: [['houseId','Будинок із карти Городка 1879'],['title','Місце / адреса'],['period','Період або дата згадки'],['lat','Широта'],['lng','Довгота'],['radius','Радіус похибки, м'],['evidence','Звідки відомо, що ця людина тут була'],['status','Статус зв’язку']]
};
function addRecord(type, record = {}, existing = false) {
  const region = $('#edit-'+type+'-list');
  const el = document.createElement('details');
  el.open=!record.title;
  el.className='record-editor';
  if (existing) el.original = record;
  el.innerHTML='<div class="record-editor-head"><b>'+ (type==='documents'?'Документ':'Місце')+'</b><button type="button" class="link danger" data-remove-record>Вилучити</button></div>' +
    recordFields[type].map(([key,label]) => {
      const val = esc(record[key] ?? '');
      let input;
      if (key==='status') input='<select data-field="status"><option value="review">Потребує перевірки</option><option value="confirmed" '+(record.status==='confirmed'?'selected':'')+'>Підтверджено джерелом</option></select>';
      else if (key==='houseId') input='<select data-field="houseId"><option value="">Інше місце / власні координати</option>'+houseCatalog.map(h=>`<option value="${h.id}" ${String(record.houseId)===h.id?'selected':''}>${esc(h.title)} · ≈ ${h.radius} м</option>`).join('')+'</select>';
      else if (['locator','evidence','transcription','translation'].includes(key)) input=`<textarea data-field="${key}" rows="3">${val}</textarea>`;
      else if (key==='image') input=`<input data-field="image" type="text" value="${val.startsWith('data:')?'':val}" placeholder="https://…"><input type="file" data-scan-upload accept="image/jpeg,image/png,image/webp"><button type="button" class="link" data-remove-scan>Прибрати мініскан</button><small data-scan-label>${val.startsWith('data:')?'Збережений мініскан.':'Або завантажений мініскан (стискається для Google Sheets). Для якості додай посилання на оригінал.'}</small>`;
      else input=`<input data-field="${key}" value="${val}" ${['lat','lng','radius'].includes(key)?'inputmode="decimal"':''}>`;
      return `<label>${label}${input}</label>`;
    }).join('');
  if (type==='documents' && String(record.image || '').startsWith('data:')) el.dataset.scan=record.image;
  const heading=document.createElement('summary');
  const title=el.querySelector('[data-field="title"]');
  const updateHeading=()=>{heading.textContent=title.value.trim()||(type==='documents'?'Новий документ':'Нове місце');};
  title.addEventListener('input',updateHeading);
  updateHeading();
  el.prepend(heading);
  region.append(el);
  if(type==='places') updateHouseFields(el);
}
function updateHouseFields(el) {
  const h=houseCatalog.find(h=>h.id===el.querySelector('[data-field="houseId"]').value);
  for(const k of ['lat','lng','radius']){
    const field=el.querySelector('[data-field="'+k+'"]');
    field.readOnly=!!h;
    if(h) field.value=h[k];
  }
}
// Перезбереження форми не має змінювати незайманий запис: від його точного вмісту залежать підтвердження.
function mergeRecord(original, fields) {
  if (!original) return fields;
  const out = { ...original };
  const text = v => String(v).replace(/\r\n?/g, '\n').trim();
  const sameHouse = original.houseId != null && String(original.houseId) === fields.houseId;
  for (const [key, value] of Object.entries(fields)) {
    const old = original[key];
    if (old != null && text(old) === text(value)) continue;
    if (old == null && (value === '' || (sameHouse && ['title', 'lat', 'lng', 'radius'].includes(key)))) continue;
    if (key === 'status' && value === 'review' && old !== 'confirmed') continue;
    if (value === '') delete out[key]; else out[key] = value;
  }
  return out;
}
function editorRecords(type) {
  return [...$('#edit-'+type+'-list').querySelectorAll('.record-editor')].map(el=>{
    const r=Object.fromEntries([...el.querySelectorAll('[data-field]')].map(x=>[x.dataset.field,x.value.trim()]));
    if(type==='documents' && !r.image && el.dataset.scan) r.image=el.dataset.scan;
    if(type==='places' && r.houseId) {
      const h=houseCatalog.find(h=>h.id===r.houseId);
      if(h) r.title ||= 'Городок, '+h.title;
    }
    return mergeRecord(el.original, r);
  }).filter(r=>Object.entries(r).some(([k,v])=>k!=='status' && v));
}
function validateRecords(type, records) {
  for(const r of records) {
    if(type==='documents') {
      if(!r.title) throw Error('Вкажи назву кожного документа.');
      if(r.url && !webURL(r.url)) throw Error('Посилання на оригінал має починатися з https:// або http://.');
      if(r.crop && !Review.crop(r.crop)) throw Error('Некоректні координати фрагмента.');
      if(r.fragment && !imageURL(r.fragment)) throw Error('Некоректне посилання на фрагмент.');
      if(r.image && !imageURL(r.image)) throw Error('Вкажи коректне посилання на зображення.');
      if(r.status==='confirmed' && ((!r.url && !r.image) || !r.locator || !r.evidence))
        throw Error('Для підтвердженого документа потрібні скан / посилання, місце згадки та пояснення.');
    } else {
      if(!r.title && !r.houseId) throw Error('Вкажи назву місця.');
      if((r.lat || r.lng) && !coordinates(r)) throw Error('Координати мають бути двома числами: широта від −90 до 90, довгота від −180 до 180.');
      if(r.radius && (!Number.isFinite(Number(r.radius)) || Number(r.radius)<0)) throw Error('Радіус похибки має бути невід’ємним числом.');
      if(r.status==='confirmed' && !r.evidence) throw Error('Для підтвердженого місця вкажи джерело й зв’язок із людиною.');
    }
  }
  const value=JSON.stringify(records);
  if(value.length>49000) throw Error('Забагато даних для однієї клітинки Google Sheets. Заміни мініскани посиланнями на повні зображення.');
  return value;
}
$('#edit-documents-add').onclick=()=>addRecord('documents');
$('#edit-places-add').onclick=()=>addRecord('places');
$('#import-map-places').onclick=()=>{
  const current=new Set(editorRecords('places').map(p=>String(p.houseId)));
  for(const h of candidateHouses(editing || {})) if(!current.has(h.id)){
    addRecord('places',{houseId:h.id, title:'Городок, '+h.title, period:h.period, evidence:'Можливий зв’язок із записами дослідження карти. Потрібна перевірка конкретної особи.',status:'review'});
    current.add(h.id);
  }
};
$('#import-old-sources').onclick=()=>{
  const current=new Set(editorRecords('documents').map(d=>urlKey(d.url)));
  for (const d of [...legacySources(editing || {}), ...mapDocumentSuggestions(editing || {})]) if(!current.has(urlKey(d.url))) { addRecord('documents',d); current.add(urlKey(d.url)); }
};
form.addEventListener('click', e=>{
  const b=e.target.closest('[data-remove-record]');
  if(b) b.closest('.record-editor').remove();
  const rm=e.target.closest('[data-remove-scan]');
  if(rm){const el=rm.closest('.record-editor');delete el.dataset.scan;el.querySelector('[data-scan-label]').textContent='Мініскан прибрано.';}
});
form.addEventListener('change', async e=>{
  const field=e.target;
  if(field.dataset.field==='houseId') updateHouseFields(field.closest('.record-editor'));
  if(field.dataset.field==='image') delete field.closest('.record-editor').dataset.scan;
  if(!field.matches('[data-scan-upload]') || !field.files[0]) return;
  const el=field.closest('.record-editor'), file=field.files[0];
  field.value='';
  const url=URL.createObjectURL(file);
  try {
    const im=await new Promise((resolve,reject)=>{const img=new Image(); img.onload=()=>resolve(img); img.onerror=()=>reject(Error('Зображення не відкривається')); img.src=url;});
    let length=900, scan='';
    const c=document.createElement('canvas');
    for(let i=0;i<12;i++){
      const scale=Math.min(1,length/Math.max(im.naturalWidth,im.naturalHeight)); c.width=Math.max(1,Math.round(im.naturalWidth*scale)); c.height=Math.max(1,Math.round(im.naturalHeight*scale));
      const ctx=c.getContext('2d'); ctx.fillStyle='white'; ctx.fillRect(0,0,c.width,c.height); ctx.drawImage(im,0,0,c.width,c.height);
      scan=c.toDataURL('image/jpeg',.62);
      if(scan.length<=18000) break; length*=.8;
    }
    if(scan.length>18000) throw Error('Мініскан завеликий; використай посилання.');
    el.dataset.scan=scan; el.querySelector('[data-field="image"]').value=''; el.querySelector('[data-scan-label]').textContent='Мініскан підготовлено. Збережи форму.';
  }catch(err){toast(err.message,true);}finally{URL.revokeObjectURL(url);}
});

function openEditor(p, preset = {}, title) {
  if (readOnly()) return;
  editing = p || null;
  const src = p || preset;
  form.reset();
  for (const key of ['documents','places']) {
    $('#edit-'+key+'-list').replaceChildren();
    for (const item of listField(src[key])) addRecord(key,item,true);
  }
  $('#import-old-sources').hidden = !(legacySources(src).length || mapDocumentSuggestions(src).length);
  $('#import-map-places').hidden = !candidateHouses(src).length;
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
  try {
    for (const type of ['documents','places']) data[type]=validateRecords(type,editorRecords(type));
  } catch(err) { toast(err.message,true); return; }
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
const searchOptions = () => [...searchResults.querySelectorAll('[data-goto]')];
function setSearchOpen(open) {
  searchResults.hidden = !open;
  searchInput.setAttribute('aria-expanded', String(open));
  if (!open) searchInput.removeAttribute('aria-activedescendant');
}
function setActiveOption(i) {
  const opts = searchOptions();
  opts.forEach((b, j) => b.setAttribute('aria-selected', String(j === i)));
  if (opts[i]) { searchInput.setAttribute('aria-activedescendant', opts[i].id); opts[i].scrollIntoView({ block: 'nearest' }); }
}
function gotoSearchResult(id) {
  searchInput.value = '';
  setSearchOpen(false);
  searchInput.blur();
  if (select(id)) centerOn(id);
}
searchInput.addEventListener('input', () => {
  const q = norm(searchInput.value.trim());
  if (!q) { setSearchOpen(false); return; }
  const found = people.filter((p) => norm([fullName(p), p.maidenName, p.birthPlace].join(' ')).includes(q)).slice(0, 20);
  searchResults.innerHTML = found.length
    ? found.map((p, i) => `<button type="button" role="option" id="search-opt-${i}" aria-selected="false" tabindex="-1" data-goto="${p.id}">${avatar(p, 'sm')}<span>${esc(fullName(p))}<br><small style="color:var(--muted)">${esc(years(p))}</small></span></button>`).join('')
    : '<div class="none" role="status">Нікого не знайдено</div>';
  setSearchOpen(true);
});
searchInput.addEventListener('keydown', (e) => {
  if (searchResults.hidden) return;
  const opts = searchOptions(), cur = opts.findIndex((b) => b.getAttribute('aria-selected') === 'true');
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault();
    if (opts.length) setActiveOption(e.key === 'ArrowDown' ? (cur + 1) % opts.length : (cur <= 0 ? opts.length : cur) - 1);
  } else if (e.key === 'Enter') {
    const b = opts[cur] || opts[0];
    if (b) { e.preventDefault(); gotoSearchResult(b.dataset.goto); }
  } else if (e.key === 'Escape') {
    e.stopPropagation();
    setSearchOpen(false);
  }
});
searchResults.addEventListener('pointerdown', (e) => {
  const b = e.target.closest('[data-goto]');
  if (!b) return;
  e.preventDefault();
  gotoSearchResult(b.dataset.goto);
});
searchInput.addEventListener('blur', () => setTimeout(() => setSearchOpen(false), 150));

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
    clearRelation(false);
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
  ['contacts', 'Контакти'], ['summary', 'Короткий опис'], ['biography', 'Історія'], ['photo', 'Фото'], ['documents', 'Документи'], ['places', 'Місця'], ['verification','Перевірка'],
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
  const show = (f, v) => (f === 'gender' ? GENDER[v] || '' : f === 'photo' ? (v ? 'є' : '') : f === 'verification' ? (Review.parse({verification:v})?.status || 'без перевірки') : v);
  const view = [], info = new Map();
  let added = 0, removed = 0, changed = 0;
  for (const b of B) {
    const aid = aOf.get(b.id);
    if (!aid) { view.push({ ...b, _diff: 'added' }); added++; continue; }
    const a = aById.get(aid), changes = [];
    for (const [f, label] of DIFF_FIELDS) {
      const x = String(a[f] || '').trim(), y = String(b[f] || '').trim();
      if (x !== y) changes.push({ label, from: show(f, x), to: show(f, y), long: ['biography','summary','documents','places'].includes(f) });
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

// Фільтр використовує предків з версії «Стало». Додані/змінені беруться з усіх гілок.
function comparisonVisibleIds(rows, root, mode) {
  if (!mode || mode === 'all') return new Set(rows.map(p => p.id));
  const current = new Map(rows.filter(p => p._diff !== 'removed').map(p => [p.id, p]));
  const visible = comparisonAncestors(current, root);
  for (const p of rows) {
    if ((p._diff === 'added' && (mode === 'added' || mode === 'both')) ||
        (p._diff === 'changed' && (mode === 'changed' || mode === 'both'))) visible.add(p.id);
  }
  return visible;
}

function comparisonAncestors(current, root) {
  const visible = new Set(), stack = [root];
  while (stack.length) {
    const id = stack.pop(), p = current.get(id);
    if (!p || visible.has(id)) continue;
    visible.add(id);
    stack.push(p.fatherId, p.motherId);
  }
  return visible;
}

function comparisonRoot(rows, preferred) {
  const current = rows.filter(p => p._diff !== 'removed');
  if (current.some(p => p.id === preferred)) return preferred;
  const parentIds = new Set(current.flatMap(p => [p.fatherId, p.motherId]));
  const leaves = current.filter(p => !parentIds.has(p.id));
  // Як у звичайному дереві, за відсутності обраної людини — найдовша відома лінія.
  const index = new Map(current.map(p => [p.id, p]));
  let best = current[0]?.id || '', count = -1;
  for (const p of leaves.length ? leaves : current) {
    const n = comparisonAncestors(index, p.id).size;
    if (n > count) { count = n; best = p.id; }
  }
  return best;
}

function syncComparisonFilter() {
  const filtered = compare.filter !== 'all';
  $('#compareFilter').value = compare.filter;
  $('#compareRootField').hidden = !filtered && familyMode === 'all';
  $('#compareRoot').value = compare.root;
  $('#compareCount').hidden = !filtered;
  $('#compareCount').textContent = ''; // фактичний лічильник встановлює render після перетину фільтрів
  updateCompareBarHeight();
}

function setComparisonFilter(mode, root = compare?.root) {
  if (!compare) return;
  compare.filter = mode;
  compare.root = root;
  clearRelation(false);
  syncComparisonFilter();
  const visible = baseVisibleIds();
  if (selectedId && !visible.has(selectedId)) selectedId = null;
  if (!$('#panel').hidden && !selectedId) showCompareSummary();
  else { render(); if (selectedId) renderPanel(); }
  fit();
}

// Явний перехід до прихованої людини або ланцюжка скидає фільтр, а не губить картку.
function revealInComparison(ids) {
  if (!compare || compare.filter === 'all') return;
  const visible = comparisonVisibleIds(compare.people, compare.root, compare.filter);
  if (ids.every(id => visible.has(id))) return;
  compare.filter = 'all';
  syncComparisonFilter();
  toast('Показано все дерево для переходу до прихованих людей');
}

async function startCompare(a, b) {
  try {
    toast('Порівнюємо…');
    const [A, B] = await Promise.all([a, b].map((id) => api('GET', `/api/versions/${encodeURIComponent(id)}/people`)));
    const preferred = focus?.root || compare?.root || familyRoot || lineRoot || storage.get(lineKey);
    const previousFocus = compare ? compare.previousFocus : focus;
    const diff = diffTrees(A.people, B.people);
    const root = comparisonRoot(diff.people, preferred);
    compare = { a, b, aName: vName(a), bName: vName(b), ...diff, root, filter: focus && root ? 'ancestors' : 'all', previousFocus };
    focus = null;
    document.documentElement.classList.remove('focusing');
    $('#focusBar').hidden = true;
    clearRelation(false);
    $('#compareRoot').innerHTML = diff.people.filter(p => p._diff !== 'removed')
      .sort((x, y) => fullName(x).localeCompare(fullName(y), 'uk'))
      .map(p => `<option value="${esc(p.id)}">${esc(fullName(p))}${years(p) ? ' · ' + esc(years(p)) : ''}</option>`).join('');
    $('#compareFilter').disabled = !root;
    syncComparisonFilter();
    document.documentElement.classList.add('comparing');
    $('#versions').hidden = true;
    $('#compareText').innerHTML = `<b>${esc(compare.aName)}</b> → <b>${esc(compare.bName)}</b>
      <span class="cmp-n added">+${compare.added}</span><span class="cmp-n removed">−${compare.removed}</span><span class="cmp-n changed">~${compare.changed}</span>`;
    $('#compareBar').hidden = false;
    updateCompareBarHeight();
    firstLoad = true;
    selectedId = null;
    await load();
    showCompareSummary();
  } catch (e) { toast(e.message, true); }
}

function exitCompare(reload = true) {
  if (!compare) return;
  const previousFocus = compare.previousFocus;
  compare = null;
  clearRelation(false);
  // Не переносимо ідентифікатори порівняння в активну версію.
  focus = null;
  document.documentElement.classList.remove('comparing');
  if (reload && previousFocus) pendingRestoredFocus = previousFocus;
  $('#compareBar').hidden = true;
  closePanel();
  if (reload) { firstLoad = true; load(); }
}

function showCompareSummary() {
  if (!compare) return;
  selectedId = null;
  render();
  const visible = baseVisibleIds();
  const group = (title, kind) => {
    const list = compare.people.filter((p) => p._diff === kind && visible.has(p.id)).sort((x, y) => fullName(x).localeCompare(fullName(y), 'uk'));
    if (!list.length) return '';
    return `<h4>${title} · ${list.length}</h4><div class="cmp-list">${list.map((p) => `
      <button class="cmp-item ${kind}" data-goto="${p.id}">${avatar(p, 'sm')}<span><b>${esc(fullName(p))}</b>
      ${kind === 'changed' ? `<small>${esc(compare.info.get(p.id).map((c) => c.label).join(', '))}</small>` : `<small>${esc(years(p))}</small>`}</span></button>`).join('')}</div>`;
  };
  const none = !compare.added && !compare.removed && !compare.changed;
  const noVisibleChanges = !none && !compare.people.some(p => p._diff && visible.has(p.id));
  $('#panelBody').innerHTML = `
    <div class="p-head"><h2>Порівняння версій</h2>
      <div class="sub">«${esc(compare.aName)}» → «${esc(compare.bName)}»</div></div>
    ${none ? '<p class="cmp-none">Версії однакові — змін немає.</p>' : noVisibleChanges ? '<p class="cmp-none">За цим фільтром змін немає.</p>' : ''}
    <div class="rel">${group('Додано', 'added')}${group('Видалено', 'removed')}${group('Змінено', 'changed')}</div>`;
  $('#panel').hidden = false;
}

function compareDetails(p) {
  if (!compare) return '';
  const back = '<button class="link cmp-back" data-cmp="summary">← Зміни</button>';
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
$('#compareFilter').onchange = (e) => setComparisonFilter(e.target.value);
$('#compareRoot').onchange = (e) => setComparisonFilter(compare.filter, e.target.value);
function updateCompareBarHeight() {
  const bar = $('#compareBar');
  if (!bar.hidden) document.documentElement.style.setProperty('--compare-bar-height', (bar.offsetHeight || 0) + 'px');
}
if (typeof ResizeObserver !== 'undefined') new ResizeObserver(updateCompareBarHeight).observe($('#compareBar'));

/* ---------------- зв'язок між двома людьми ---------------- */
function startPick(id, filtered = false) {
  const wasFiltered = !!relation?.filtered;
  pickFrom = id;
  pickFiltered = filtered;
  relation = null;
  $('#panel').hidden = true;
  selectedId = id;
  if (!filtered) {
    revealInComparison([id]);
    if (focus && !focus.visible.has(id)) revealInFocus(id);
  }
  render();
  if (filtered || wasFiltered) fit();
  $('#relationText').innerHTML = `Оберіть другу людину для <b>${esc(shortName(byId.get(id)))}</b> — торкніться картки або знайдіть у пошуку${filtered ? ' (лише ланцюжок)' : ''}`;
  $('#relationDetails').hidden = true;
  $('#relationBar').hidden = false;
}

function finishPick(rerender = true) {
  const wasFiltered = pickFiltered;
  pickFrom = null;
  pickFiltered = false;
  if (!relation) $('#relationBar').hidden = true;
  if (rerender) { selectedId = null; render(); if (wasFiltered) fit(); }
}

function clearRelation(rerender = true) {
  const wasFiltered = !!(relation?.filtered || pickFiltered);
  relation = null;
  pickFrom = null;
  pickFiltered = false;
  $('#relationBar').hidden = true;
  document.documentElement.classList.remove('relating');
  if (rerender) { selectedId = null; $('#panel').hidden = true; render(); if (wasFiltered) fit(); }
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

function showRelation(a, b, filtered = false) {
  const steps = findRelationPath(a, b);
  const A = byId.get(a), B = byId.get(b);
  if (!steps) {
    relation = null;
    $('#relationText').innerHTML = `<b>${esc(shortName(A))}</b> і <b>${esc(shortName(B))}</b> — зв'язок у дереві не знайдено`;
    $('#relationDetails').hidden = true;
    $('#relationBar').hidden = false;
    selectedId = null;
    render();
    if (filtered) fit();
    return;
  }
  relation = { a, b, steps, nodes: [a, ...steps.map((s) => s.to)], term: kinshipTerm(steps, a, b), filtered };
  if (!filtered) {
    revealInComparison(relation.nodes);
    if (focus) { relation.nodes.forEach((id) => focus.visible.add(id)); updateFocusBar(); }
  }
  selectedId = null;
  $('#relationText').innerHTML = `<b>${esc(shortName(B))}</b> — ${esc(relation.term)} для <b>${esc(shortName(A))}</b>${filtered ? ' · лише ланцюжок (' + relation.nodes.length + ' карток)' : ''}`;
  $('#relationDetails').textContent = 'Ланцюжок';
  $('#relationDetails').hidden = false;
  $('#relationBar').hidden = false;
  render();
  if (filtered) $('#panel').hidden = true;
  else showRelationPanel();
  fitNodes(relation.nodes);
}

// Окрема компактна схема для знайденого шляху: лише його кроки, навіть якщо
// ці дві людини мають інші спільні зв’язки або спільна дитина не входить у шлях.
function computeRelationLayout(chain) {
  // Кроки в одному напрямку стоять стовпчиком (дитина під батьком), нова колонка — лише при
  // розвороті напрямку чи для подружжя. Так ланцюжок має вигляд «Λ», а не довгої драбини.
  let gen = 0, col = 0, prev = null;
  const levels = [0], cols = [0];
  for (const step of chain.steps) {
    const dir = step.type === 'U' ? -1 : step.type === 'D' ? 1 : 0;
    if (dir === 0 || (prev !== null && prev !== 0 && dir !== prev)) col++;
    gen += dir;
    prev = dir;
    levels.push(gen);
    cols.push(col);
  }
  const low = Math.min(...levels), high = Math.max(...levels);
  const COL_GAP = 64;
  const pos = new Map(chain.nodes.map((id,i) => [id, {
    x: PAD + cols[i] * (CW + COL_GAP), y: PAD + (levels[i] - low) * (CH + ROW_GAP),
  }]));
  for (const q of pos.values()) q.cx = q.x + CW / 2;
  const paths = chain.steps.map(({from,to,type}) => {
    const a=pos.get(from), b=pos.get(to);
    if (type === 'S') {
      const spouse = spousesOf(byId.get(from)).includes(to) || spousesOf(byId.get(to)).includes(from);
      return { ids:[from,to], cls:spouse?'spouse':'partner', d:`M${a.x+CW} ${a.y+CH/2}H${b.x}` };
    }
    const downward = type === 'D';
    const ay = a.y + (downward ? CH : 0), by = b.y + (downward ? 0 : CH);
    return {ids:[from,to],d:`M${a.x+CW/2} ${ay}V${(ay+by)/2}H${b.x+CW/2}V${by}`};
  });
  const width = PAD*2 + CW + col*(CW+COL_GAP);
  const height = PAD*2 + CH + (high-low)*(CH+ROW_GAP);
  return {pos,paths,labels:[],width,height,mirrorH:height,isolated:[],deep:true,cost:0,crossings:0};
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
    <p class="hint">${steps.length} ${steps.length === 1 ? 'крок' : steps.length < 5 ? 'кроки' : 'кроків'} у дереві. ${relation.filtered ? 'Показано лише картки цього ланцюжка.' : 'Шлях виділено на дереві жирною лінією.'}</p>
    <button class="btn wide" data-relclear>${relation.filtered ? 'Повернутися до дерева' : 'Прибрати виділення'}</button>`;
  $('#panel').hidden = false;
}

// Масштабує вигляд так, щоб усі вказані картки були на екрані.
function fitNodes(ids) {
  const ps = ids.map((id) => layout.pos.get(id)).filter(Boolean);
  if (!ps.length) return;
  const x0 = Math.min(...ps.map((p) => p.x)) - 40, x1 = Math.max(...ps.map((p) => p.x + CW)) + 40;
  const y0 = Math.min(...ps.map((p) => p.y)) - 40, y1 = Math.max(...ps.map((p) => p.y + CH)) + 110;
  const top = relation?.filtered && compare ? ($('#compareBar').offsetHeight || 0) + 20 : 0;
  const bottom = relation?.filtered ? ($('#relationBar').offsetHeight || 0) + 18 : 0;
  const vw = availableWidth(), vh = Math.max(1, viewport.clientHeight - top - bottom);
  view.s = Math.max(Math.min(minZoom(), vh / (y1 - y0)), Math.min(1, vw / (x1 - x0), vh / (y1 - y0)));
  view.x = (vw - (x1 - x0) * view.s) / 2 - x0 * view.s;
  view.y = top + (vh - (y1 - y0) * view.s) / 2 - y0 * view.s;
  // Довгий ланцюжок не дрібнимо до нечитабельності: показуємо його початок, далі — прокруткою.
  const READABLE = 0.55;
  if (relation?.filtered && view.s < READABLE) {
    view.s = READABLE;
    view.x = Math.max(12, (vw - (x1 - x0) * view.s) / 2) - x0 * view.s;
    view.y = top + 12 - y0 * view.s;
  }
  applyView(true);
}

function isRelationPath(p) {
  return pathOnSteps(p, relation.steps);
}
function pathOnSteps(p, steps) {
  return steps.some(({ from, to, type }) => {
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
  revealInComparison([...seen]);
  if (focus) { seen.forEach((x) => focus.visible.add(x)); updateFocusBar(); }
  relation = { a: id, b: null, steps, nodes: [...seen], gens, lineage: true };
  pickFrom = null;
  pickFiltered = false;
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
  const shown = baseVisibleIds().size;
  $('#focusText').innerHTML = `Дерево предків: <b>${esc(shortName(byId.get(focus.root)))}</b> · ${shown} із ${people.length}`;
}

function startFocus(id) {
  if (relation?.filtered || pickFiltered) clearRelation(false);
  if (compare) {
    if (byId.get(id)?._diff === 'removed') return toast('Оберіть людину з версії «Стало» для дерева предків', true);
    return setComparisonFilter(compare.filter === 'all' ? 'ancestors' : compare.filter, id);
  }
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
  const allowed = familyScope();
  hiddenRelatives(id).filter(x=>allowed.has(x)).forEach((x) => focus.visible.add(x));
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

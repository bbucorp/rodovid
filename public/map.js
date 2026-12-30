'use strict';
// «Карта роду»: хто, де й коли жив. Працює поверх даних дерева (people, byId з app.js).
(function () {
  const P = window.RodovidPlaces;
  const NOW = new Date().getFullYear();
  const PLAN_BOUNDS = [[49.781977, 23.649391], [49.791195, 23.699007]];
  const PALETTE = ['#2f7d6d', '#b0553f', '#5b6fb5', '#a7782a', '#8a4f8f', '#4d8a3a', '#b0446c', '#3a7ca5'];
  const OTHER_COLOR = '#a89f91';
  const ERAS = [
    { from: 0, to: 1772, name: 'Річ Посполита', short: 'Річ Посп.', color: '#e9e1cf' },
    { from: 1772, to: 1918, name: 'Галичина в Австрії', short: 'Австрія', color: '#f1e8c9' },
    { from: 1918, to: 1939, name: 'Польська держава', short: 'Польща', color: '#eddcd6' },
    { from: 1939, to: 1945, name: 'Друга світова війна', short: 'Війна', color: '#dccbc4' },
    { from: 1945, to: 1991, name: 'Радянський період', short: 'СРСР', color: '#e6d9d9' },
    { from: 1991, to: 9999, name: 'Незалежна Україна', short: 'Україна', color: '#dbe6f0' },
  ];
  const eraAt = (y) => ERAS.find(e => y >= e.from && y < e.to) || ERAS[ERAS.length - 1];

  const state = {
    scope: 'all', surname: '', colorBy: 'line', flows: true, plan: false, planOpacity: 0.75,
    year: null, path: null, place: null, back: null, playing: false, speed: 1, sheet: false,
  };
  let root = null, el = null, map = null, leafletLoading = null;
  let info = new Map(), peopleRef = null, direct = new Set(), ids = new Set();
  let surnameColors = new Map(), surnameCounts = [];
  let markers = new Map(), flowLayer = null, routeLayer = null, planLayer = null;
  let current = { places: new Map(), houses: new Map(), flows: [], unplaced: [] };
  let span = { min: 1750, max: NOW };
  let playTimer = 0;

  const $q = (s) => el.querySelector(s);
  const phone = () => window.matchMedia('(max-width: 700px)').matches;
  const plural = (n, one, few, many) => {
    const d = n % 10, h = n % 100;
    return n + ' ' + (d === 1 && h !== 11 ? one : d >= 2 && d <= 4 && (h < 12 || h > 14) ? few : many);
  };
  const people_ = (n) => plural(n, 'людина', 'людини', 'людей');

  function surnameKey(p) {
    const s = String(p.maidenName || p.lastName || '').trim().split(/[\s(,/]+/)[0];
    return s.replace(/ська$/, 'ський').replace(/цька$/, 'цький').replace(/зька$/, 'зький');
  }

  /* ---------- завантаження Leaflet і створення екрана ---------- */
  function loadLeaflet() {
    if (window.L) return Promise.resolve();
    if (leafletLoading) return leafletLoading;
    leafletLoading = new Promise((resolve, reject) => {
      const css = document.createElement('link');
      css.rel = 'stylesheet'; css.href = 'vendor/leaflet/leaflet.css';
      document.head.append(css);
      const s = document.createElement('script');
      s.src = 'vendor/leaflet/leaflet.js';
      s.onload = resolve;
      s.onerror = () => { leafletLoading = null; s.remove(); reject(new Error('Не вдалося завантажити карту')); };
      document.head.append(s);
    });
    return leafletLoading;
  }

  function build() {
    if (el) return;
    el = document.createElement('section');
    el.id = 'familyMap';
    el.className = 'fm';
    el.setAttribute('aria-label', 'Карта роду');
    el.hidden = true;
    el.innerHTML = `
      <div class="fm-stage">
        <div class="fm-map"></div>
        <div class="fm-tools">
          <button type="button" class="fm-btn fm-back" data-fm="close">← Дерево</button>
          <div class="fm-seg" role="group" aria-label="Кого показувати">
            <button type="button" data-scope="direct">Пряма<span class="fm-long"> лінія</span></button>
            <button type="button" data-scope="blood">Кровні</button>
            <button type="button" data-scope="all">Усі</button>
          </div>
          <button type="button" class="fm-btn fm-more" data-fm="more" aria-expanded="false" aria-label="Шари карти">⚙︎ Шари</button>
          <div class="fm-options">
            <label class="fm-opt">Прізвище
              <select data-fm="surname" aria-label="Показати лише прізвище"></select>
            </label>
            <label class="fm-opt">Колір
              <select data-fm="color" aria-label="Колір позначок"><option value="line">пряма лінія</option><option value="surname">прізвища</option></select>
            </label>
            <button type="button" class="fm-btn" data-fm="flows" aria-pressed="true">⇢ Переїзди</button>
            <button type="button" class="fm-btn" data-fm="plan" aria-pressed="false">🏘️ План 1879</button>
            <label class="fm-opt fm-opacity" hidden>Прозорість <input type="range" min="10" max="100" value="75" data-fm="opacity" aria-label="Прозорість плану 1879 року"></label>
          </div>
        </div>
        <div class="fm-path" hidden><span></span><button type="button" data-fm="path-off" aria-label="Показати всіх">✕</button></div>
        <div class="fm-ticker" role="status" aria-live="off" hidden></div>
        <div class="fm-legend"></div>
        <aside class="fm-side" aria-label="Мешканці">
          <button type="button" class="fm-grip" data-fm="sheet" aria-expanded="false"><span></span></button>
          <div class="fm-side-body"></div>
        </aside>
      </div>
      <div class="fm-time">
        <button type="button" class="fm-play" data-fm="play" aria-label="Відтворити роки">▶</button>
        <div class="fm-year"><b></b><small></small></div>
        <div class="fm-chart">
          <canvas tabindex="0" role="slider" aria-label="Рік на карті"></canvas>
        </div>
        <div class="fm-time-actions">
          <button type="button" class="fm-btn" data-fm="all-years">Усі часи</button>
          <button type="button" class="fm-btn fm-speed" data-fm="speed" aria-label="Швидкість">×1</button>
        </div>
        <div class="fm-eras">${ERAS.slice(1).map(e => `<button type="button" data-era="${e.from}">${e.short}<small>${e.from}–${e.to === 9999 ? '' : e.to}</small></button>`).join('')}</div>
      </div>`;
    document.body.append(el);
    el.addEventListener('click', onClick);
    el.addEventListener('change', onChange);
    el.addEventListener('input', onChange);
    wireChart();
    if (typeof ResizeObserver !== 'undefined') new ResizeObserver(() => {
      if (el.hidden) return;
      map?.invalidateSize({ pan: false });
      drawChart();
    }).observe($q('.fm-stage'));
  }

  function createMap() {
    if (map) return;
    const L = window.L;
    map = L.map($q('.fm-map'), { zoomControl: false, zoomSnap: 0.25, zoomDelta: 0.5, minZoom: 7, maxZoom: 19, attributionControl: true });
    map.attributionControl.setPrefix(false);
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxNativeZoom: 19, maxZoom: 19,
      attribution: '© <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a>' }).addTo(map);
    L.control.zoom({ position: 'bottomleft', zoomInTitle: 'Збільшити', zoomOutTitle: 'Зменшити' }).addTo(map);
    map.createPane('plan').style.zIndex = 250;
    map.createPane('flows').style.zIndex = 350;
    flowLayer = L.layerGroup().addTo(map);
    routeLayer = L.layerGroup().addTo(map);
    map.setView([49.79, 23.65], 11);
    map.on('zoomend', () => { update(); });
  }

  /* ---------- дані ---------- */
  function prepare() {
    if (peopleRef !== people) {
      info = P.analyze(people, NOW);
      peopleRef = people;
    }
    root = (lineRoot && byId.has(lineRoot)) ? lineRoot : activeFamilyRoot();
    direct = byId.has(root) ? ancestorsOf(root, new Set([root])) : new Set();
    if (state.path && !byId.has(state.path)) state.path = null;
    if (state.place?.startsWith('person:') && !byId.has(state.place.slice(7))) state.place = null;
    ids = state.path ? ancestorsOf(state.path, new Set([state.path]))
      : state.scope === 'direct' ? new Set(direct)
      : state.scope === 'blood' ? bloodRelativeIds(people, root)
      : new Set(people.map(p => p.id));

    const counts = new Map();
    for (const p of people) { const k = surnameKey(p); if (k && info.get(p.id).stays.length) counts.set(k, (counts.get(k) || 0) + 1); }
    surnameCounts = [...counts].sort((a, b) => b[1] - a[1]);
    surnameColors = new Map(surnameCounts.slice(0, PALETTE.length).map(([k], i) => [k, PALETTE[i]]));
    if (state.surname && !counts.has(state.surname)) state.surname = '';
    if (state.surname && !state.path) ids = new Set([...ids].filter(id => surnameKey(byId.get(id)) === state.surname));

    const births = [...ids].map(id => info.get(id)).filter(m => m?.birth).map(m => m.birth);
    span = { min: births.length ? Math.floor(Math.min(...births) / 10) * 10 : 1750, max: NOW };
    if (state.year != null) state.year = Math.max(span.min, Math.min(span.max, state.year));
  }

  const colorOf = (id) => state.colorBy === 'surname' ? surnameColors.get(surnameKey(byId.get(id))) || OTHER_COLOR
    : direct.has(id) ? 'var(--ds-lineage)' : OTHER_COLOR;

  const houseOf = (me, s) => !me.living && s.place === 'horodok' && s.house && !['cherliany', 'zaslav', 'center'].includes(s.suburb)
    && houseCatalog.some(h => h.id === s.house) ? s.house : '';
  const houseLevel = () => map && map.getZoom() >= 14;

  // Для кожного місця: id людини → { estimated }.
  function collect() {
    const places = new Map(), houses = new Map(), unplaced = [];
    const put = (m, key, id, estimated) => {
      if (!m.has(key)) m.set(key, new Map());
      m.get(key).set(id, { estimated });
    };
    for (const id of ids) {
      const me = info.get(id);
      if (!me) continue;
      if (!me.stays.length) { unplaced.push(id); continue; }
      let stays = P.residences(me);
      if (state.year != null) {
        if (!P.aliveIn(me, state.year)) continue;
        stays = [P.stayAt(me, state.year)];
      }
      const estimated = state.year != null && (me.estimatedBirth || me.estimatedDeath);
      for (const s of stays) {
        const house = houseOf(me, s);
        if (house) put(houses, house, id, estimated);
        if (!house || !houseLevel()) put(places, s.place, id, estimated);
      }
    }
    const flows = state.flows ? P.migrations(people, info, ids) : [];
    current = { places, houses, flows, unplaced };
  }

  /* ---------- позначки ---------- */
  function ring(entries, r) {
    const groups = new Map();
    for (const [id, e] of entries) {
      const c = colorOf(id), key = c + (e.estimated ? '~' : '');
      if (!groups.has(key)) groups.set(key, { color: c, estimated: e.estimated, n: 0 });
      groups.get(key).n++;
    }
    const list = [...groups.values()].sort((a, b) => (a.color === OTHER_COLOR) - (b.color === OTHER_COLOR) || a.estimated - b.estimated);
    const total = entries.size || 1, w = Math.max(4, r * 0.32), rr = r - w / 2, C = 2 * Math.PI * rr;
    let offset = 0;
    const arcs = list.map(g => {
      const len = C * g.n / total;
      const arc = `<circle cx="${r}" cy="${r}" r="${rr}" fill="none" style="stroke:${g.color}" stroke-width="${w}" opacity="${g.estimated ? 0.45 : 1}" stroke-dasharray="${len} ${C - len}" stroke-dashoffset="${-offset}" transform="rotate(-90 ${r} ${r})"/>`;
      offset += len;
      return arc;
    }).join('');
    return `<svg width="${2 * r}" height="${2 * r}" viewBox="0 0 ${2 * r} ${2 * r}" aria-hidden="true"><circle cx="${r}" cy="${r}" r="${r - 1}" class="fm-disc"/>${arcs}</svg>`;
  }

  function setMarker(key, latlng, { html, size, z, title, onClick, pulse, selected }) {
    const L = window.L;
    let m = markers.get(key);
    const content = `<div class="fm-mark${pulse ? ' pulse' : ''}${selected ? ' selected' : ''}" style="width:${size}px;height:${size}px">${html}</div>`;
    if (!m) {
      m = L.marker(latlng, { icon: L.divIcon({ className: 'fm-icon', html: content, iconSize: [size, size] }), title, keyboard: true, riseOnHover: true }).addTo(map);
      m.on('click', () => m.fmClick());
      markers.set(key, m);
    } else if (m.fmContent !== content) {
      m.setIcon(L.divIcon({ className: 'fm-icon', html: content, iconSize: [size, size] }));
    }
    m.fmContent = content;
    m.fmClick = onClick;
    m.setZIndexOffset(z);
    const node = m.getElement();
    if (node) { node.title = title; node.setAttribute('aria-label', title); }
    return m;
  }

  function events() {
    if (state.year == null) return [];
    const list = [];
    for (const id of ids) {
      const me = info.get(id);
      if (!me?.stays.length) continue;
      if (me.birth === state.year && !me.estimatedBirth) {
        const s = me.stays.find(s => s.kind === 'birth');
        if (s) list.push({ id, place: s.place, type: 'нар.' });
      }
      if (me.death === state.year && !me.estimatedDeath && !me.living) {
        const s = me.stays.find(s => s.kind === 'death' || s.kind === 'burial');
        if (s) list.push({ id, place: s.place, type: '†' });
      }
    }
    return list;
  }

  function drawMarkers() {
    const zoom = map.getZoom();
    const k = Math.max(0.55, Math.min(1.1, (zoom - 7.5) / 4));
    const pulse = new Set(events().map(e => e.place));
    const seen = new Set();
    for (const [pid, entries] of current.places) {
      const place = P.byPlaceId.get(pid), n = entries.size;
      const r = Math.round(Math.max(11, (10 + 2.5 * Math.sqrt(n)) * k));
      const html = ring(entries, r) + `<b class="fm-count" style="font-size:${Math.max(11, r * 0.55)}px">${n}</b><span class="fm-name">${esc(place.name)}</span>`;
      seen.add(pid);
      setMarker(pid, [place.lat, place.lng], { html, size: 2 * r, z: -n, title: `${place.name}: ${people_(n)}`,
        pulse: pulse.has(pid), selected: state.place === pid, onClick: () => openPlace(pid) });
    }
    if (houseLevel()) for (const h of houseCatalog) {
      const entries = current.houses.get(h.id);
      if (!entries && (state.year != null || state.path)) continue;
      const n = entries?.size || 0, key = 'house:' + h.id;
      const lineage = entries && [...entries.keys()].some(id => direct.has(id));
      const size = 30 + Math.min(18, n * 1.5);
      seen.add(key);
      setMarker(key, [h.lat, h.lng], { size, z: n ? 1000 + n : 0, title: `${h.title}: ${people_(n)}`,
        selected: state.place === key, onClick: () => openPlace(key),
        html: `<span class="fm-house${lineage ? ' lineage' : ''}${n ? '' : ' empty'}">№${esc(h.id)}${n ? `<small>${n}</small>` : ''}</span>` });
    }
    for (const [key, m] of markers) if (!seen.has(key)) { m.remove(); markers.delete(key); }
    placeLabels();
  }

  // Підписи сіл не накладаються: пробуємо під, над, праворуч, ліворуч; інакше — ховаємо (назва є в підказці).
  function placeLabels() {
    const items = [...current.places].sort((a, b) => b[1].size - a[1].size).map(([pid]) => {
      const node = markers.get(pid)?.getElement()?.firstElementChild;
      if (!node) return null;
      const place = P.byPlaceId.get(pid), c = map.latLngToContainerPoint([place.lat, place.lng]);
      return { node, c, r: node.offsetWidth / 2 || parseFloat(node.style.width) / 2, w: place.name.length * 7 + 4 };
    }).filter(Boolean);
    const taken = items.map(({ c, r }) => [c.x - r, c.y - r, c.x + r, c.y + r]);
    const hits = (a) => taken.some(b => a[0] < b[2] && a[2] > b[0] && a[1] < b[3] && a[3] > b[1]);
    for (const { node, c, r, w } of items) {
      const options = {
        '': [c.x - w / 2, c.y + r + 1, c.x + w / 2, c.y + r + 16],
        'label-top': [c.x - w / 2, c.y - r - 16, c.x + w / 2, c.y - r - 1],
        'label-right': [c.x + r + 3, c.y - 8, c.x + r + 3 + w, c.y + 7],
        'label-left': [c.x - r - 3 - w, c.y - 8, c.x - r - 3, c.y + 7],
      };
      const found = Object.keys(options).find(k => !hits(options[k]));
      node.classList.remove('label-top', 'label-right', 'label-left', 'label-none');
      if (found === undefined) node.classList.add('label-none');
      else { if (found) node.classList.add(found); taken.push(options[found]); }
    }
  }

  function curve(a, b) {
    const L = window.L;
    const p = map.project(a, map.getZoom()), q = map.project(b, map.getZoom());
    const mid = p.add(q).divideBy(2), d = q.subtract(p);
    const ctrl = mid.add(L.point(-d.y, d.x).multiplyBy(0.18));
    const pts = [];
    for (let i = 0; i <= 24; i++) {
      const t = i / 24;
      pts.push(map.unproject(p.multiplyBy((1 - t) ** 2).add(ctrl.multiplyBy(2 * t * (1 - t))).add(q.multiplyBy(t * t)), map.getZoom()));
    }
    return pts;
  }

  function drawFlows() {
    const L = window.L;
    flowLayer.clearLayers();
    if (!state.flows) return;
    for (const f of current.flows) {
      let list = f.people;
      if (state.year != null) list = list.filter(x => x.year && x.year <= state.year && x.year > state.year - 20);
      if (!list.length) continue;
      const a = P.byPlaceId.get(f.from), b = P.byPlaceId.get(f.to);
      const line = list.some(x => direct.has(x.child) && direct.has(x.parent));
      const selected = state.place === 'flow:' + f.from + '>' + f.to;
      const pl = L.polyline(curve([a.lat, a.lng], [b.lat, b.lng]), { pane: 'flows', className: 'fm-flow' + (line ? ' lineage' : '') + (selected ? ' selected' : ''),
        weight: Math.min(7, 1.5 + Math.sqrt(list.length)), opacity: line ? 0.95 : 0.6 }).addTo(flowLayer);
      pl.bindTooltip(`${esc(a.name)} → ${esc(b.name)} · ${plural(list.length, 'родинний переїзд', 'родинні переїзди', 'родинних переїздів')}`, { sticky: true });
      pl.on('click', () => openPlace('flow:' + f.from + '>' + f.to));
    }
  }

  /* ---------- маршрут життя людини ---------- */
  // Послідовні записи в одному селі об'єднуються в одну зупинку.
  function lifeStops(id) {
    const stops = [];
    for (const s of info.get(id).stays) {
      let last = stops[stops.length - 1];
      if (!last || last.place !== s.place) stops.push(last = { place: s.place, records: [] });
      last.records.push(s);
    }
    return stops;
  }

  function drawRoute() {
    const L = window.L;
    routeLayer.clearLayers();
    const id = state.place?.startsWith('person:') ? state.place.slice(7) : null;
    el.classList.toggle('fm-focused', !!id);
    if (!id) return;
    const stops = lifeStops(id);
    const points = stops.map(s => { const p = P.byPlaceId.get(s.place); return [p.lat, p.lng]; });
    for (let i = 1; i < points.length; i++)
      L.polyline(curve(points[i - 1], points[i]), { pane: 'flows', className: 'fm-route', weight: 4 }).addTo(routeLayer);
    const numbers = new Map();
    stops.forEach((s, i) => { if (!numbers.has(s.place)) numbers.set(s.place, []); numbers.get(s.place).push(i + 1); });
    for (const [pid, list] of numbers) {
      const p = P.byPlaceId.get(pid);
      const years = stops.filter(s => s.place === pid).flatMap(s => s.records.map(r => r.year)).filter(Boolean);
      const range = years.length ? (Math.min(...years) === Math.max(...years) ? String(years[0]) : `${Math.min(...years)}–${Math.max(...years)}`) : '';
      L.marker([p.lat, p.lng], { zIndexOffset: 3000, keyboard: false, interactive: false,
        icon: L.divIcon({ className: 'fm-icon', iconSize: [0, 0], html: `<span class="fm-stop"><b>${list.join(',')}</b>${esc(p.name)}<small>${range}</small></span>` }) }).addTo(routeLayer);
    }
  }

  function fitRoute(id) {
    const points = lifeStops(id).map(s => { const p = P.byPlaceId.get(s.place); return [p.lat, p.lng]; });
    if (!points.length) return;
    const pad = padding();
    if (phone() && state.sheet) pad.paddingBottomRight = [24, Math.min(map.getSize().y * 0.68, 460) + 20];
    map.flyToBounds(points, { ...pad, maxZoom: 13, duration: 0.8 });
  }

  function recordText(record, p) {
    const f = p.gender === 'F';
    if (record.kind === 'birth') return f ? 'народилася' : p.gender === 'M' ? 'народився' : 'народження';
    if (record.kind === 'death') return f ? 'померла' : p.gender === 'M' ? 'помер' : 'смерть';
    if (record.kind === 'burial') return f ? 'похована' : p.gender === 'M' ? 'похований' : 'поховання';
    if (record.kind === 'child') return 'народилася дитина: ' + shortName(byId.get(record.child));
    return 'згадка в записах';
  }

  function personView(id) {
    const p = byId.get(id), me = info.get(id), stops = lifeStops(id);
    const item = (stop, i) => `<li><b>${i + 1}</b><div><strong>${esc(P.byPlaceId.get(stop.place).name)}</strong>${stop.records.map(r => {
      const house = !me.living && r.house ? ` · №${esc(r.house)}` : '';
      const estimated = r.kind === 'birth' && me.estimatedBirth || (r.kind === 'death' || r.kind === 'burial') && me.estimatedDeath;
      return `<span><em>${r.year ? (estimated ? '≈' : '') + r.year : '?'}</em> ${esc(recordText(r, p))}${house}</span>`;
    }).join('')}</div></li>`;
    return head(shortName(p), `${fullName(p)} · ${lifeSpan(me)}`, state.back || '') +
      `<div class="fm-actions">
        <button type="button" class="fm-btn" data-card="${esc(id)}">📇 Картка</button>
        <button type="button" class="fm-btn" data-ancestors="${esc(id)}">🧭 Предки</button>
        <button type="button" class="fm-btn" data-tree="${esc(id)}">🌳 У дереві</button>
      </div>` +
      (stops.length ? `<ol class="fm-life">${stops.map(item).join('')}</ol>`
        : '<p class="fm-hint">У записах немає місць для цієї людини.</p>');
  }

  /* ---------- бічна панель ---------- */
  const lifeSpan = (me) => (me.estimatedBirth ? '≈' : '') + (me.birth || '?') + '–' + (me.living ? '' : (me.estimatedDeath ? '≈' : '') + me.death);

  function yearPercent(y) { return Math.max(0, Math.min(100, (y - span.min) / (span.max - span.min) * 100)); }

  function personRow(id, axis) {
    const p = byId.get(id), me = info.get(id);
    const present = state.year == null || P.aliveIn(me, state.year);
    let bar = '';
    if (me.birth) {
      const x = (y) => Math.max(0, Math.min(100, (y - axis.min) / (axis.max - axis.min) * 100));
      const left = x(me.birth), width = Math.max(1.2, x(me.death) - left);
      bar = `<i class="fm-bar${me.estimatedBirth || me.estimatedDeath ? ' est' : ''}${me.living ? ' living' : ''}" style="left:${left}%;width:${width}%;background:${colorOf(id)}"></i>`;
      if (state.year != null && state.year >= axis.min && state.year <= axis.max) bar += `<i class="fm-now" style="left:${x(state.year)}%"></i>`;
    }
    return `<div class="fm-row${present ? '' : ' away'}${direct.has(id) ? ' direct' : ''}">
      <button type="button" class="fm-person" data-person="${esc(id)}" title="${esc(fullName(p))} — маршрут життя">
        <span>${esc(shortName(p))}</span><small>${esc(lifeSpan(me))}</small>
      </button>
      <span class="fm-track">${bar}</span>
      <button type="button" class="fm-tree" data-tree="${esc(id)}" title="Показати в дереві" aria-label="Показати ${esc(shortName(p))} в дереві">🌳</button>
    </div>`;
  }

  // Без placeKey (панель двору) — один список без поділу на номери.
  function lifelines(list, placeKey) {
    const metas = list.map(id => info.get(id)).filter(m => m.birth);
    if (!metas.length) return list.map(id => personRow(id, span)).join('');
    const axis = { min: Math.floor(Math.min(...metas.map(m => m.birth)) / 25) * 25, max: Math.min(NOW, Math.ceil(Math.max(...metas.map(m => m.death)) / 25) * 25) };
    if (axis.max <= axis.min) axis.max = axis.min + 25;
    const groups = new Map();
    for (const id of list) {
      const me = info.get(id);
      let house = '';
      if (placeKey && !me.living) house = (me.stays.find(s => s.place === placeKey && s.house) || {}).house || '';
      if (!groups.has(house)) groups.set(house, []);
      groups.get(house).push(id);
    }
    const born = (id) => info.get(id).birth || 9999;
    const ordered = [...groups].sort((a, b) => !a[0] - !b[0] || Math.min(...a[1].map(born)) - Math.min(...b[1].map(born)));
    const range = axis.max - axis.min;
    const step = [25, 50, 100].find(s => range / s <= 4) || 100;
    const ticks = [];
    for (let y = Math.ceil(axis.min / step) * step; y <= axis.max; y += step) ticks.push(`<i style="left:${(y - axis.min) / range * 100}%">${y}</i>`);
    const header = `<div class="fm-axis"><span></span><span class="fm-track">${ticks.join('')}</span><span></span></div>`;
    return header + ordered.map(([house, group]) => {
      group.sort((a, b) => born(a) - born(b));
      const names = [...new Set(group.map(id => surnameKey(byId.get(id))).filter(Boolean))].slice(0, 3).join(', ');
      const title = !groups.has('') && groups.size === 1 ? '' : house ? `<h4>№${esc(house)} <small>${esc(names)} · ${group.length}</small></h4>`
        : groups.size > 1 ? `<h4>Номер будинку невідомий <small>${group.length}</small></h4>` : '';
      return title + group.map(id => personRow(id, axis)).join('');
    }).join('');
  }

  const whenLabel = () => state.year == null ? 'за всі часи' : `у ${state.year} році`;

  function renderSide() {
    const body = $q('.fm-side-body'), key = state.place;
    const scroll = body.dataset.key === String(key) ? body.scrollTop : 0;
    body.dataset.key = String(key);
    let html = '';
    if (key?.startsWith('person:')) {
      html = personView(key.slice(7));
    } else if (key === 'unplaced') {
      const list = [...current.unplaced].sort((a, b) => fullName(byId.get(a)).localeCompare(fullName(byId.get(b)), 'uk'));
      const unknown = [...new Set([...ids].flatMap(id => info.get(id)?.unknown || []))];
      html = `${head('Без місця на карті', people_(list.length) + ' без відомостей про місце')}
        ${unknown.length ? `<p class="fm-hint">Нерозпізнані записи місць: ${unknown.map(esc).join('; ')}</p>` : ''}
        ${list.slice(0, 400).map(id => personRow(id, span)).join('')}`;
    } else if (key?.startsWith('flow:')) {
      const [from, to] = key.slice(5).split('>');
      const f = current.flows.find(f => f.from === from && f.to === to);
      const a = P.byPlaceId.get(from), b = P.byPlaceId.get(to);
      html = head(`${a.name} → ${b.name}`, 'Батько чи мати народилися в першому селі, дитина — у другому') +
        (f ? [...f.people].sort((x, y) => (x.year || 0) - (y.year || 0)).map(x => `<div class="fm-move">
          <button type="button" class="fm-link" data-person="${esc(x.parent)}">${esc(shortName(byId.get(x.parent)))}</button>
          <span>→</span><button type="button" class="fm-link${direct.has(x.child) ? ' direct' : ''}" data-person="${esc(x.child)}">${esc(shortName(byId.get(x.child)))}</button>
          <small>${x.year ? 'нар. ' + x.year : ''}</small></div>`).join('') : '<p class="fm-hint">Немає переїздів у цьому виборі.</p>');
    } else if (key?.startsWith('house:')) {
      const h = houseCatalog.find(h => h.id === key.slice(6));
      const list = [...(current.houses.get(h.id)?.keys() || [])];
      const all = [...ids].filter(id => { const me = info.get(id); return me.stays.some(s => houseOf(me, s) === h.id); });
      html = head(`Городок ${h.title}`, `${h.period}. ${state.year != null ? people_(list.length) + ' ' + whenLabel() + ' · ' : ''}${people_(all.length)} за всі часи`, 'horodok') +
        `<p class="fm-hint">${esc(h.description)}</p>${all.length ? lifelines(all) : '<p class="fm-hint">У цьому виборі нікого з дому.</p>'}
        <p class="fm-hint"><em>${esc(h.note)}</em> <a href="${mapPublic}#h${esc(h.id)}" target="_blank" rel="noopener">Документи й план →</a></p>`;
    } else if (key && P.byPlaceId.has(key)) {
      const place = P.byPlaceId.get(key);
      const all = [...ids].filter(id => { const me = info.get(id); return me && P.residences(me).some(s => s.place === key); });
      const present = state.year == null ? all.length : all.filter(id => { const me = info.get(id); return P.aliveIn(me, state.year) && P.stayAt(me, state.year).place === key; }).length;
      const shown = state.year == null ? all : all.filter(id => { const me = info.get(id); return me.birth && me.birth <= state.year + 30 && me.death >= state.year - 30; });
      html = head(place.name, (state.year != null ? `${people_(present)} ${whenLabel()} · ` : '') + `${people_(all.length)} за всі часи` + (place.note ? ` · ${place.note}` : '')) +
        (key === 'horodok' ? '<button type="button" class="fm-btn fm-wide" data-fm="houses">🏘️ Двори на плані 1879</button>' : '') +
        (state.year != null ? `<p class="fm-hint">Покоління навколо ${state.year} року (±30), бліді — тоді не жили тут.</p>` : '') +
        lifelines(shown, key);
    } else {
      const rows = [...current.places].sort((a, b) => b[1].size - a[1].size);
      const max = rows[0]?.[1].size || 1;
      html = `<h3>Де жив рід</h3><p class="fm-hint">${state.year == null ? 'Усі, хто коли-небудь жив у селі. Оберіть рік унизу або ▶.' : esc(eraAt(state.year).name) + ' · ' + whenLabel()}</p>
        <div class="fm-places">${rows.map(([pid, e]) => `<button type="button" data-place="${pid}">
          <span>${esc(P.byPlaceId.get(pid).name)}</span><b>${e.size}</b>
          <i style="width:${e.size / max * 100}%"></i></button>`).join('') || '<p class="fm-hint">Нікого з відомим місцем у цьому виборі.</p>'}</div>
        ${current.houses.size && houseLevel() ? `<p class="fm-hint">Двори на плані: ${[...current.houses.keys()].map(h => '№' + esc(h)).join(', ')}</p>` : ''}
        <button type="button" class="fm-link fm-unplaced" data-place="unplaced">Без місця: ${current.unplaced.length}</button>`;
    }
    body.innerHTML = html;
    body.scrollTop = scroll;
    const count = new Set([...current.places.values(), ...current.houses.values()].flatMap(m => [...m.keys()])).size;
    const title = key && P.byPlaceId.has(key) ? P.byPlaceId.get(key).name : key?.startsWith('house:') ? 'Городок №' + key.slice(6)
      : key?.startsWith('flow:') ? 'Переїзди' : key === 'unplaced' ? 'Без місця' : key?.startsWith('person:') ? shortName(byId.get(key.slice(7))) : `Місця · ${people_(count)}`;
    $q('.fm-grip span').textContent = `${title} ${state.sheet ? '▾' : '▴'}`;
  }

  function head(title, sub, back = '') {
    return `<div class="fm-head"><button type="button" class="fm-btn" data-place="${back}" aria-label="Назад">←</button>
      <div><h3>${esc(title)}</h3><p>${esc(sub)}</p></div></div>`;
  }

  // На телефоні панель-аркуш закриває низ карти, тому ціль ставимо у видиму верхню частину.
  function visibleCenter(latlng, zoom) {
    if (!phone() || !state.sheet) return latlng;
    const sheet = Math.min(map.getSize().y * 0.68, 460);
    return map.unproject(map.project(latlng, zoom).add([0, sheet / 2 - 20]), zoom);
  }

  function openPlace(key) {
    if (key?.startsWith('person:')) {
      if (!state.place?.startsWith('person:')) state.back = state.place;
      state.place = key;
      setSheet(true);
      el.classList.remove('options-open');
      $q('[data-fm="more"]').setAttribute('aria-expanded', false);
      update();
      return fitRoute(key.slice(7));
    }
    state.place = key || null;
    if (key) setSheet(true);
    if (key?.startsWith('house:')) {
      const h = houseCatalog.find(h => h.id === key.slice(6));
      const zoom = Math.max(16, map.getZoom());
      map.flyTo(visibleCenter([h.lat, h.lng], zoom), zoom, { duration: 0.8 });
    } else if (P.byPlaceId.has(key)) {
      const place = P.byPlaceId.get(key);
      if (phone() || !map.getBounds().pad(-0.2).contains([place.lat, place.lng])) map.panTo(visibleCenter([place.lat, place.lng], map.getZoom()));
    }
    update();
  }

  /* ---------- таймлайн ---------- */
  function histogram() {
    const n = span.max - span.min + 1, line = new Array(n).fill(0), other = new Array(n).fill(0);
    for (const id of ids) {
      const me = info.get(id);
      if (!me?.birth) continue;
      const target = direct.has(id) ? line : other;
      for (let y = Math.max(span.min, me.birth); y <= Math.min(span.max, me.death); y++) target[y - span.min]++;
    }
    return { line, other };
  }

  function drawChart() {
    const canvas = $q('.fm-chart canvas');
    const w = canvas.clientWidth, h = canvas.clientHeight;
    if (!w || !h) return;
    const dpr = window.devicePixelRatio || 1;
    canvas.width = w * dpr; canvas.height = h * dpr;
    const g = canvas.getContext('2d');
    g.scale(dpr, dpr);
    const css = getComputedStyle(el);
    const lineage = css.getPropertyValue('--ds-lineage').trim() || '#16705c';
    const ink = css.getPropertyValue('--ds-text-muted').trim() || '#5f646b';
    const xOf = (y) => (y - span.min) / (span.max - span.min + 1) * w;
    g.font = '10px ' + css.fontFamily;
    for (const e of ERAS) {
      const a = Math.max(0, xOf(e.from)), b = Math.min(w, xOf(e.to));
      if (b <= a) continue;
      g.fillStyle = e.color; g.fillRect(a, 0, b - a, h - 12);
      g.fillStyle = ink;
      if (g.measureText(e.short).width < b - a - 6) g.fillText(e.short, a + 3, 10);
    }
    const { line, other } = histogram();
    const max = Math.max(1, ...line.map((v, i) => v + other[i]));
    const bw = w / line.length, base = h - 12, scale = (base - 12) / max;
    for (let i = 0; i < line.length; i++) {
      const x = i * bw, lh = line[i] * scale, oh = other[i] * scale;
      g.fillStyle = lineage; g.fillRect(x, base - lh, Math.max(1, bw - 0.3), lh);
      g.fillStyle = 'rgba(95,100,107,.45)'; g.fillRect(x, base - lh - oh, Math.max(1, bw - 0.3), oh);
    }
    g.fillStyle = ink;
    const step = w / (span.max - span.min) * 25 < 34 ? 50 : 25;
    for (let y = Math.ceil(span.min / step) * step; y <= span.max; y += step) g.fillText(String(y), Math.min(w - 24, Math.max(0, xOf(y) - 11)), h - 2);
    if (state.year != null) {
      const x = xOf(state.year) + bw / 2;
      g.fillStyle = '#b57824';
      g.fillRect(x - 1, 0, 2, base);
      g.beginPath(); g.arc(x, base, 6, 0, Math.PI * 2); g.fill();
    }
    canvas.setAttribute('aria-valuemin', span.min);
    canvas.setAttribute('aria-valuemax', span.max);
    canvas.setAttribute('aria-valuenow', state.year ?? span.max);
    canvas.setAttribute('aria-valuetext', state.year == null ? 'Усі часи' : `${state.year}, ${eraAt(state.year).name}`);
  }

  function renderTime() {
    const y = state.year;
    $q('.fm-year b').textContent = y == null ? 'Усі часи' : y;
    let small = y == null ? `${span.min}–${span.max}` : eraAt(y).name;
    if (y != null) {
      let alive = 0;
      for (const id of ids) if (P.aliveIn(info.get(id), y)) alive++;
      small = `${eraAt(y).short} · жили ${alive}`;
    }
    $q('.fm-year small').textContent = small;
    $q('[data-fm="play"]').textContent = state.playing ? '❚❚' : '▶';
    $q('[data-fm="play"]').setAttribute('aria-label', state.playing ? 'Пауза' : 'Відтворити роки');
    $q('[data-fm="all-years"]').classList.toggle('active', y == null);
    $q('[data-fm="speed"]').textContent = '×' + state.speed;
    for (const b of el.querySelectorAll('[data-era]')) b.classList.toggle('active', y != null && eraAt(y).from === Number(b.dataset.era));
    drawChart();

    const ticker = $q('.fm-ticker'), list = events();
    ticker.hidden = !list.length;
    if (list.length) ticker.innerHTML = list.slice(0, 3).map(e => `<span>${e.type} <b>${esc(shortName(byId.get(e.id)))}</b> · ${esc(P.byPlaceId.get(e.place).name)}</span>`).join('')
      + (list.length > 3 ? `<span>ще ${list.length - 3}</span>` : '');
  }

  function renderLegend() {
    const box = $q('.fm-legend');
    const items = state.colorBy === 'surname'
      ? [...surnameColors].map(([name, c]) => [c, name]).concat([[OTHER_COLOR, 'інші']])
      : [['var(--ds-lineage)', 'пряма лінія'], [OTHER_COLOR, 'родичі']];
    box.innerHTML = items.map(([c, n]) => `<span><i style="background:${c}"></i>${esc(n)}</span>`).join('')
      + (state.year != null ? '<span><i class="est"></i>роки оцінені</span>' : '');
  }

  function update() {
    if (!el || el.hidden || !map) return;
    prepare();
    collect();
    drawMarkers();
    drawFlows();
    drawRoute();
    renderSide();
    renderTime();
    renderLegend();
    const surnames = $q('[data-fm="surname"]');
    const options = '<option value="">усі</option>' + surnameCounts.filter(([, n]) => n >= 3).map(([k, n]) => `<option value="${esc(k)}">${esc(k)} (${n})</option>`).join('');
    if (surnames.dataset.options !== options) { surnames.dataset.options = options; surnames.innerHTML = options; }
    surnames.value = state.surname;
    if (state.plan) planLayer?.setOpacity(map.getZoom() < 13 ? 0 : state.planOpacity);
    for (const b of el.querySelectorAll('[data-scope]')) b.classList.toggle('active', !state.path && b.dataset.scope === state.scope);
    const path = $q('.fm-path');
    path.hidden = !state.path;
    if (state.path) path.querySelector('span').textContent = 'Шлях предків: ' + shortName(byId.get(state.path));
    $q('[data-fm="flows"]').setAttribute('aria-pressed', state.flows);
    $q('[data-fm="plan"]').setAttribute('aria-pressed', state.plan);
    $q('.fm-opacity').hidden = !state.plan;
  }

  function setYear(y) {
    state.year = y == null ? null : Math.max(span.min, Math.min(span.max, Math.round(y)));
    update();
  }

  function stop() {
    state.playing = false;
    clearTimeout(playTimer);
  }

  function play() {
    if (state.playing) { stop(); update(); return; }
    state.playing = true;
    if (state.year == null || state.year >= span.max) state.year = Math.min(span.max, span.min + 30);
    update();
    const tick = () => {
      if (!state.playing || el.hidden) return stop();
      if (state.year >= span.max) { stop(); update(); return; }
      setYear(state.year + 1);
      playTimer = setTimeout(tick, 220 / state.speed);
    };
    playTimer = setTimeout(tick, 220 / state.speed);
  }

  function wireChart() {
    const canvas = $q('.fm-chart canvas');
    const at = (e) => {
      const r = canvas.getBoundingClientRect();
      return span.min + (e.clientX - r.left) / r.width * (span.max - span.min + 1) - 0.5;
    };
    let frame = 0, pending = null;
    const move = (e) => {
      pending = at(e);
      if (!frame) frame = requestAnimationFrame(() => { frame = 0; setYear(pending); });
    };
    canvas.addEventListener('pointerdown', (e) => { stop(); canvas.setPointerCapture(e.pointerId); move(e); });
    canvas.addEventListener('pointermove', (e) => { if (canvas.hasPointerCapture(e.pointerId)) move(e); });
    canvas.addEventListener('keydown', (e) => {
      const steps = { ArrowLeft: -1, ArrowRight: 1, PageDown: -10, PageUp: 10 };
      if (e.key in steps) { stop(); setYear((state.year ?? span.max) + steps[e.key]); }
      else if (e.key === 'Home') { stop(); setYear(span.min); }
      else if (e.key === 'End') { stop(); setYear(span.max); }
      else return;
      e.preventDefault();
      e.stopPropagation();
    });
  }

  function setSheet(open) {
    state.sheet = open;
    el.classList.toggle('sheet-open', open);
    $q('.fm-grip').setAttribute('aria-expanded', open);
  }

  function setPlan(on, fly) {
    const L = window.L;
    state.plan = on;
    if (on) {
      if (!planLayer) planLayer = L.imageOverlay('maps/horodok-plan-1879.jpg', PLAN_BOUNDS, { pane: 'plan', opacity: state.planOpacity,
        attribution: 'План 1879: <a href="https://maps.geshergalicia.org/cadastral/grodek-horodok-1879/" target="_blank" rel="noopener">Gesher Galicia</a>' });
      planLayer.addTo(map);
      if (fly && (map.getZoom() < 14 || !map.getBounds().intersects(PLAN_BOUNDS))) flyToHouses();
    } else planLayer?.remove();
  }

  function flyToHouses() {
    const bounds = window.L.latLngBounds(houseCatalog.map(h => [h.lat, h.lng]));
    const pad = padding();
    const zoom = map.getBoundsZoom(bounds, false, window.L.point(pad.paddingTopLeft).add(pad.paddingBottomRight));
    if (zoom >= 14) map.flyToBounds(bounds, { ...pad, duration: 1 });
    else map.flyTo(bounds.getCenter(), 14.25, { duration: 1 });
  }

  function onClick(e) {
    const t = e.target.closest('button, [data-fm]');
    if (!t || !el.contains(t)) return;
    if (t.dataset.scope) { state.scope = t.dataset.scope; state.path = null; if (state.place?.startsWith('person:')) state.place = null; return update(); }
    if (t.dataset.era) { stop(); const era = ERAS.find(x => x.from === Number(t.dataset.era)); return setYear(Math.min(NOW, Math.round((era.from + Math.min(era.to, NOW)) / 2))); }
    if (t.dataset.place !== undefined) return openPlace(t.dataset.place || null);
    if (t.dataset.person) { stop(); return openPlace('person:' + t.dataset.person); }
    if (t.dataset.card) { stop(); renderTime(); return void select(t.dataset.card); }
    if (t.dataset.ancestors) { state.path = t.dataset.ancestors; state.year = null; update(); return fitRoute(t.dataset.ancestors); }
    if (t.dataset.tree) { const id = t.dataset.tree; close(); if (select(id)) centerOn(id); return; }
    const a = t.dataset.fm;
    if (a === 'close') return close();
    if (a === 'play') return play();
    if (a === 'all-years') { stop(); return setYear(null); }
    if (a === 'speed') { state.speed = state.speed === 1 ? 3 : state.speed === 3 ? 8 : 1; return renderTime(); }
    if (a === 'flows') { state.flows = !state.flows; return update(); }
    if (a === 'plan') { setPlan(!state.plan, true); return update(); }
    if (a === 'houses') { setPlan(true, true); state.place = null; setSheet(false); return update(); }
    if (a === 'path-off') { state.path = null; return update(); }
    if (a === 'sheet') { setSheet(!state.sheet); return renderSide(); }
    if (a === 'more') {
      const open = !el.classList.contains('options-open');
      el.classList.toggle('options-open', open);
      t.setAttribute('aria-expanded', open);
    }
  }

  function onChange(e) {
    const a = e.target.dataset.fm;
    if (a === 'color' && e.type === 'change') { state.colorBy = e.target.value; update(); }
    if (a === 'surname' && e.type === 'change') { state.surname = e.target.value; state.path = null; state.place = null; update(); fitAll(); }
    if (a === 'opacity') { state.planOpacity = e.target.value / 100; planLayer?.setOpacity(map.getZoom() < 13 ? 0 : state.planOpacity); }
  }

  // Вільна частина карти між панелями — щоб вибрані села не ховалися під ними.
  function padding() {
    if (phone()) return { paddingTopLeft: [24, 70], paddingBottomRight: [24, 70] };
    return { paddingTopLeft: [50, 80], paddingBottomRight: [$q('.fm-side').offsetWidth + 40, 50] };
  }

  function fitAll() {
    // Кадруємо ядро роду; поодинокі далекі місця (Львів, Київ) лишаються за краєм.
    const sorted = [...current.places].sort((a, b) => b[1].size - a[1].size);
    if (!sorted.length) return;
    const main = P.byPlaceId.get(sorted[0][0]);
    const list = sorted.map(([pid]) => P.byPlaceId.get(pid))
      .filter(p => Math.hypot((p.lat - main.lat) * 111, (p.lng - main.lng) * 72) < 20).map(p => [p.lat, p.lng]);
    map.fitBounds(list, { ...padding(), maxZoom: 13, animate: false });
  }

  async function open(options = {}) {
    build();
    try { await loadLeaflet(); }
    catch (err) { toast(err.message, true); return; }
    const first = !map;
    const wasHidden = el.hidden;
    el.hidden = false;
    document.documentElement.classList.add('mapping');
    if (wasHidden && !history.state?.rodovidMap) history.pushState({ rodovidMap: true }, '');
    createMap();
    map.invalidateSize({ pan: false });
    if (options.path !== undefined) { state.path = options.path; state.place = null; state.year = null; setSheet(false); }
    update();
    if (first || options.path !== undefined) fitAll();
    update();
  }

  function close(fromHistory) {
    if (!el || el.hidden) return;
    stop();
    el.hidden = true;
    document.documentElement.classList.remove('mapping');
    if (!fromHistory && history.state?.rodovidMap) history.back();
  }

  function showPerson(id) {
    closePanel();
    open({ path: id }).then(() => { if (info.get(id)?.stays.length) openPlace('person:' + id); });
  }

  window.addEventListener('popstate', () => close(true));
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || !el || el.hidden || !document.querySelector('#panel').hidden) return;
    if ([...document.querySelectorAll('.modal')].some(m => !m.hidden) || document.querySelector('#scanDialog').open) return;
    e.stopImmediatePropagation();
    if (state.place) openPlace(state.place.startsWith('person:') ? state.back : null); else close();
  }, true);
  document.querySelector('#mapBtn').addEventListener('click', () => (el && !el.hidden ? close() : open()));

  window.RodovidMap = { open, close, showPerson, refresh: () => { if (el && !el.hidden) update(); } };
})();

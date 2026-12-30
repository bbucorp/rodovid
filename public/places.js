'use strict';
// Геокодування населених пунктів роду та оцінка «хто де жив у якому році».
// Словник містить лише назви й координати сіл (OpenStreetMap / Вікіпедія) — жодних персональних даних.
(function(root, factory) {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.RodovidPlaces = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function() {
  const place = (id, name, lat, lng, aliases, note = '') => ({ id, name, lat, lng, note,
    re: new RegExp(`(?<![\\p{L}])(?:${aliases})(?![\\p{L}])`, 'iu') });
  const GAZETTEER = [
    place('horodok', 'Городок', 49.7846, 23.6466, 'городок|городк[ау]|городоцьке (?:кладовище|цвинтарі)|городоцький цвинтар|gr[oó]dek(?: jagiello[nń]ski)?|horodok'),
    place('rechychany', 'Речичани', 49.8302, 23.5941, 'речичан(?:и|ах)?|rzeczyczany'),
    place('malkovychi', 'Мальковичі', 49.7472, 23.6975, 'мальковичі|мальковичах|мавковичі|ma[łl]kowice', 'нині Мавковичі'),
    place('tuchapy', 'Тучапи', 49.8306, 23.5214, 'тучапи|тучапах|tuczapy'),
    place('kernytsia', 'Керниця', 49.7653, 23.7178, 'керниця|керниці|kiernica'),
    place('artyshchiv', 'Артищів', 49.7653, 23.6762, 'артищів|артищеві|artysz[oó]w[a-z]*'),
    place('mali-hrybovychi', 'Малі Грибовичі', 49.9120, 24.0189, 'малі грибовичі|grzybowice małe'),
    place('hrybovychi', 'Грибовичі', 49.9116, 24.0533, '(?:великі )?грибовичі|grzybowice', 'Великі чи Малі — не уточнено'),
    place('halychany', 'Галичани', 49.8117, 23.5931, 'галичани|галичанів|галичанив|halicz[aа]n[oó]w'),
    place('drozdovychi', 'Дроздовичі', 49.8092, 23.6442, 'дроздовичі|drozdowice'),
    place('volia-dobrostanska', 'Воля Добростанська', 49.8932, 23.6344, 'воля[ -]добростанська|wola dobrosta[nń]ska'),
    place('dobrostany', 'Добростани', 49.8729, 23.6236, 'добростани|dobrostany'),
    place('rodatychi', 'Родатичі', 49.8016, 23.5253, 'родатичі|rodatycze'),
    place('cherliany', 'Черляни', 49.7488, 23.6682, 'черляни|черлянах|czerlany'),
    place('arlamivska-volia', 'Арламівська Воля', 49.8330, 23.2244, 'арлам(?:івська|ова) воля|ar[łl]amowska wola'),
    place('novoiavorivsk', 'Новояворівськ', 49.9316, 23.5661, 'новояворівськ'),
    place('novyi-yar', 'Новий Яжів', 49.9610, 23.5008, 'новий яжів|яжів новий|новий яр|jaz[oó]w nowy', 'нині Новий Яр'),
    place('malyi-liubin', 'Малий Любінь', 49.7072, 23.7570, 'малий любінь|lubie[nń] mały'),
    place('velykyi-liubin', 'Великий Любінь', 49.7217, 23.7302, '(?:великий )?любінь|lubie[nń](?: wielki)?'),
    place('zavydovychi', 'Завидовичі', 49.7022, 23.6384, 'завидовичі|zawidowice'),
    place('stavchany', 'Ставчани', 49.7573, 23.8413, 'ставчани|stawczany'),
    place('lviv', 'Львів', 49.8420, 24.0316, 'львів|львові|lw[oó]w|lemberg|личаківськ\\p{L}+ (?:цвинтар|кладовище)|янівське кладовище|сихівський цвинтар'),
    place('kyiv', 'Київ', 50.4500, 30.5241, 'київ|києві|голосіївське кладовище'),
  ];
  const byPlaceId = new Map(GAZETTEER.map(p => [p.id, p]));

  // Адміністративні уточнення не повинні ставати окремим місцем («повіт Городок», «Львівська обл.»).
  const ADMIN = /(?:\p{L}+(?:ський|цький)\s+повіт|повіт\s+\p{L}+|\p{L}+\s+(?:район|р-н)|\p{L}+(?:ська|цька)\s+обл(?:асть|\.)?|львівщина|(?:львівське|черлянське|заславське)\s+передмістя)/giu;

  function parsePlace(text) {
    const raw = String(text || '').trim();
    if (!raw) return null;
    const clean = raw.replace(ADMIN, ' ');
    let best = null;
    for (const p of GAZETTEER) {
      const m = clean.match(p.re);
      if (m && (!best || m.index < best.index || m.index === best.index && m[0].length > best.len))
        best = { id: p.id, index: m.index, len: m[0].length };
    }
    if (!best) return null;
    const house = raw.match(/(?:№|буд(?:инок|\.)\s*(?:№)?|дім\s*(?:№)?)\s*(\d+)/iu);
    const suburb = /львівське\s+передмістя/iu.test(raw) ? 'lviv' : /черлянське\s+передмістя/iu.test(raw) ? 'cherliany'
      : /заславське\s+передмістя/iu.test(raw) ? 'zaslav' : /середмістя/iu.test(raw) ? 'center' : '';
    return { id: best.id, house: house ? house[1] : '', suburb, burial: /поховання|похован|цвинтар|кладовищ/iu.test(raw) };
  }

  const yearOf = (d) => { const m = String(d || '').match(/(?<!\d)(1[5-9]\d\d|20\d\d)(?!\d)/); return m ? Number(m[1]) : null; };
  const parseList = (v) => {
    try { const a = Array.isArray(v) ? v : JSON.parse(v || '[]'); return Array.isArray(a) ? a.filter(x => x && typeof x === 'object') : []; }
    catch { return []; }
  };

  function nearest(lat, lng) {
    let best = null;
    for (const p of GAZETTEER) {
      const d = Math.hypot((p.lat - lat) * 111, (p.lng - lng) * 72);
      if (d < 3 && (!best || d < best.d)) best = { id: p.id, d };
    }
    return best && best.id;
  }

  // Роки життя з оцінками з родини (позначаються прапорцями) і перелік перебувань за записами.
  function analyze(people, now = new Date().getFullYear()) {
    const byId = new Map(people.map(p => [p.id, p]));
    const children = new Map();
    for (const p of people) for (const id of [p.fatherId, p.motherId]) if (byId.has(id)) {
      if (!children.has(id)) children.set(id, []);
      children.get(id).push(p);
    }
    const info = new Map(people.map(p => [p.id, { id: p.id, birth: yearOf(p.birthDate), death: yearOf(p.deathDate),
      estimatedBirth: false, estimatedDeath: false, living: false, stays: [], unknown: [] }]));
    const known = (list) => list.map(x => info.get(x)?.birth).filter(Boolean);
    for (let pass = 0; pass < 4; pass++) {
      for (const p of people) {
        const me = info.get(p.id);
        if (me.birth) continue;
        const kids = known((children.get(p.id) || []).map(c => c.id));
        const spouses = known(p.spouseIds || []);
        const parents = known([p.fatherId, p.motherId]);
        const b = kids.length ? Math.min(...kids) - 28 : spouses.length ? spouses[0]
          : parents.length ? Math.max(...parents) + 28 : me.death ? me.death - 60 : null;
        if (b) { me.birth = b; me.estimatedBirth = true; }
      }
    }
    for (const p of people) {
      const me = info.get(p.id), deceased = !!String(p.deathDate || '').trim();
      if (me.death || !me.birth) continue;
      if (!deceased && me.birth >= now - 100) { me.living = true; me.death = now; continue; }
      const lastChild = Math.max(0, ...known((children.get(p.id) || []).map(c => c.id)));
      me.death = Math.min(now, me.birth + 100, Math.max(me.birth + 60, lastChild + 3));
      me.estimatedDeath = true;
    }
    for (const p of people) if (!info.get(p.id).birth && !String(p.deathDate || '').trim()) info.get(p.id).living = true;

    for (const p of people) {
      const me = info.get(p.id);
      const add = (text, year, kind, extra) => {
        if (!String(text || '').trim()) return;
        const at = parsePlace(text);
        if (!at) { me.unknown.push(text); return; }
        me.stays.push({ place: at.id, house: at.house, suburb: at.suburb, year: year || null,
          kind: at.burial && kind === 'death' ? 'burial' : kind, ...extra });
      };
      add(p.birthPlace, me.birth, 'birth');
      for (const c of children.get(p.id) || []) add(c.birthPlace, info.get(c.id).birth, 'child', { child: c.id });
      for (const r of parseList(p.places)) {
        const at = parsePlace(r.title) || { id: nearest(Number(r.lat), Number(r.lng)), house: '', suburb: '' };
        if (at.id) me.stays.push({ place: at.id, house: String(r.houseId || at.house || ''), suburb: at.suburb || '',
          year: yearOf(r.period), kind: 'record' });
      }
      add(p.deathPlace, me.death, 'death');
      me.unknown = [...new Set(me.unknown)];
      // Народження — завжди найперше, навіть коли рік лише оцінений.
      const order = { birth: 0, child: 1, record: 1, death: 2, burial: 3 };
      me.stays.sort((a, b) => (a.kind === 'birth' ? -1 : b.kind === 'birth' ? 1 : 0)
        || (a.year || 9999) - (b.year || 9999) || order[a.kind] - order[b.kind]);
    }
    return info;
  }

  const aliveIn = (me, year) => !!me.birth && year >= me.birth && year <= me.death;

  // Поховання не означає проживання, тому враховується лише коли інших відомостей немає.
  function residences(me) {
    const lived = me.stays.filter(s => s.kind !== 'burial');
    return lived.length ? lived : me.stays;
  }

  // Місце в конкретному році — останнє відоме перебування до цього року (інакше перше відоме).
  function stayAt(me, year) {
    const list = residences(me);
    let found = list[0] || null;
    for (const s of list) if (s.year && s.year <= year) found = s;
    return found;
  }

  // Потоки «батьки народилися там → дитина народилася тут».
  function migrations(people, info, ids) {
    const flows = new Map();
    for (const p of people) {
      if (ids && !ids.has(p.id)) continue;
      const child = info.get(p.id), to = child.stays.find(s => s.kind === 'birth');
      if (!to) continue;
      for (const parentId of [p.fatherId, p.motherId]) {
        const from = info.get(parentId)?.stays.find(s => s.kind === 'birth');
        if (!from || from.place === to.place) continue;
        const key = from.place + '>' + to.place;
        if (!flows.has(key)) flows.set(key, { from: from.place, to: to.place, people: [] });
        flows.get(key).people.push({ child: p.id, parent: parentId, year: child.birth });
      }
    }
    return [...flows.values()].sort((a, b) => b.people.length - a.people.length);
  }

  return { GAZETTEER, byPlaceId, parsePlace, analyze, aliveIn, residences, stayAt, migrations, yearOf };
});

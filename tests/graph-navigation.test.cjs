const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const code = fs.readFileSync(require('node:path').join(__dirname, '../public/app.js'), 'utf8');

function app() {
  const nodes = new Map();
  function el(id) {
    if (!nodes.has(id)) nodes.set(id, { hidden: true, style: { setProperty(k, v) { (this.calls ||= []).push(k); } }, classList: { toggle() {}, add() {}, remove() {} },
      clientWidth: 1100, clientHeight: 800, setAttribute() {}, addEventListener() {}, querySelector: el, querySelectorAll: () => [], dataset: {} });
    return nodes.get(id);
  }
  const ctx = vm.createContext({ document: { documentElement: el('html'), querySelector: el, addEventListener() {}, querySelectorAll: () => [] }, URL,
    window: { RodovidReview: require('../public/review'), RODOVID_STATIC: { people: [] }, addEventListener() {} },
    localStorage: { getItem: () => null, setItem() {} }, setTimeout() {}, clearTimeout() {}, requestAnimationFrame: (f) => { f(); return 0; }, console, performance, assert });
  const run = (s) => vm.runInContext(s, ctx);
  run(code);
  run(`const person=(id,extra={})=>({id,firstName:id,gender:'M',spouseIds:[],...extra});`);
  return { run, el };
}

test('generation labels are relative to the anchor person', () => {
  const { run } = app();
  run(`
    assert.equal(generationLabel(0),'Моє покоління');
    assert.equal(generationLabel(1),'Батьки');
    assert.equal(generationLabel(3),'Прадіди');
    assert.equal(generationLabel(7),'Предки · 7-е покоління');
    assert.equal(generationLabel(-2),'Онуки');
    assert.equal(generationLabel(-6),'Нащадки · 6-е покоління');
  `);
});

test('generation bands follow layout rows, skip isolated people and trim outlier years', () => {
  const { run } = app();
  run(`
    people=[person('me',{fatherId:'dad',birthDate:'2002'}),person('dad',{birthDate:'1970'}),person('lonely',{birthDate:'1500'})];
    byId=new Map(people.map(p=>[p.id,p]));
    const R=CH+ROW_GAP;
    const L={pos:new Map([['dad',{x:0,y:80}],['me',{x:0,y:80+R}],['lonely',{x:0,y:80+3*R}]]),isolated:['lonely']};
    flipped=false;
    let b=generationBands(L,'me');
    assert.equal(JSON.stringify(b.map(x=>[x.level,x.years])),JSON.stringify([[1,'≈1970'],[0,'≈2002']]));
    flipped=true;
    const M={pos:new Map([['me',{x:0,y:80}],['dad',{x:0,y:80+R}]]),isolated:[]};
    b=generationBands(M,'me');
    assert.equal(b.map(x=>x.level).join(),'0,1');
    assert(generationBands(M,null).every(x=>x.level===null));
  `);
});

test('every marriage gets a red line, also when another partner card stands between spouses', () => {
  const { run } = app();
  run(`
    // Ганна мала двох чоловіків; Петро після її смерті одружився вдруге — троє в одному блоці.
    people=[person('ivan',{spouseIds:['hanna']}),person('hanna',{gender:'F',spouseIds:['ivan','petro']}),
      person('petro',{spouseIds:['hanna','olena']}),person('olena',{gender:'F',spouseIds:['petro']}),
      person('k1',{fatherId:'ivan',motherId:'hanna'}),person('k2',{fatherId:'petro',motherId:'olena'})];
    byId=new Map(people.map(p=>[p.id,p]));
    const L=computeLayout(new Set(),false);
    const pairs=L.paths.filter(p=>p.cls==='spouse').map(p=>[...p.ids].sort().join('|')).sort();
    assert.deepEqual(pairs,['hanna|ivan','hanna|petro','olena|petro']);
    // Синтетичний випадок несусідніх партнерів: дужка під рядом із сердечком.
    people=[person('a',{spouseIds:['hub','c']}),person('hub',{gender:'F',spouseIds:['a','c']}),person('c',{spouseIds:['a','hub']})];
    byId=new Map(people.map(p=>[p.id,p]));
    const T=computeLayout(new Set(),false);
    const sp=T.paths.filter(p=>p.cls==='spouse');
    assert.equal(sp.length,3);
    const detour=sp.find(p=>p.heart);
    assert(detour, 'non-adjacent spouses are drawn with a bracket');
    const [x,y]=detour.heart, top=Math.max(...[...T.pos.values()].map(q=>q.y));
    assert(y>top+CH, 'bracket runs under the cards, not through them');
    const m=mirrorLayout(T).paths.find(p=>p.heart);
    assert.equal(m.heart[1], +(T.mirrorH-y).toFixed(1));
  `);
});

test('relation chain layout is a compact column per direction, not a diagonal ladder', () => {
  const { run } = app();
  run(`
    people=[person('me',{fatherId:'f'}),person('f',{fatherId:'g'}),person('g'),person('u',{fatherId:'g'}),person('c',{fatherId:'u',spouseIds:['w']}),
      person('w',{gender:'F',spouseIds:['c']})];
    byId=new Map(people.map(p=>[p.id,p]));
    const steps=findRelationPath('me','w');
    assert.equal(steps.map(s=>s.type).join(''),'UUDDS');
    const L=computeRelationLayout({nodes:['me',...steps.map(s=>s.to)],steps});
    const col=id=>L.pos.get(id).x;
    assert.equal(col('me'),col('f'));assert.equal(col('f'),col('g'));
    assert.equal(col('u'),col('c'));assert(col('u')>col('g'));
    assert(col('w')>col('c'));assert.equal(L.pos.get('w').y,L.pos.get('c').y);
    assert.equal(new Set([...L.pos.values()].map(q=>q.x+','+q.y)).size,6);
    assert(L.width < 4*(CW+64)+2*PAD);
  `);
});

test('panning does not rewrite line-width variables; level of detail switches once', () => {
  const { run, el } = app();
  run(`view.s=1;applyView();`);
  const links = el('#links'), calls = () => (links.style.calls || []).length;
  const before = calls();
  run(`for(let i=0;i<20;i++){view.x+=5;applyView();}`);
  assert.equal(calls(), before);
  run(`view.s=0.2;applyView();`);
  assert(calls() > before);
  run(`assert.equal(navState.far,true);view.s=0.9;applyView();assert.equal(navState.far,false);`);
});

test('selected person shows the chain to the line origin on cards and lines', () => {
  const { run } = app();
  run(`
    people=[person('me',{fatherId:'dad'}),person('dad',{fatherId:'gd'}),person('gd'),person('aunt',{fatherId:'gd',gender:'F'}),person('cousin',{fatherId:'x',motherId:'aunt'}),person('x')];
    byId=new Map(people.map(p=>[p.id,p]));lineRoot='me';familyRoot='me';familyMode='all';selectedId='cousin';
    render();
    const kin=[...cardsEl.innerHTML.matchAll(/class="card[^"]*\\bkin\\b[^"]*" data-id="([^"]+)"/g)].map(m=>m[1]).sort();
    assert.deepEqual(kin,['aunt','dad','gd']);
    assert((linksEl.innerHTML.match(/class="[^"]*\\bkin\\b/g)||[]).length>=4);
    selectedId=null;render();
    assert(!/\\bkin\\b/.test(cardsEl.innerHTML));
  `);
});

test('default blood scope stops at third cousins by canonical degree; +N expands a branch and the counter follows', () => {
  const { run } = app();
  run(`
    // Пряма лінія: me ← p1 ← p2 ← p3 ← p4 ← p5. Брат p5 (s5) має нащадків d1→d2→d3.
    people=[person('me',{fatherId:'p1'}),person('p1',{fatherId:'p2'}),person('p2',{fatherId:'p3'}),person('p3',{fatherId:'p4'}),
      person('p4',{fatherId:'p5'}),person('p5',{fatherId:'p6',motherId:'w6'}),person('p6'),person('w6',{gender:'F'}),
      person('s5',{fatherId:'p6',motherId:'w6'}),person('d1',{fatherId:'s5'}),person('d2',{fatherId:'d1'}),person('d3',{fatherId:'d2'}),
      person('s3',{fatherId:'p4'}),person('c1',{fatherId:'s3'}),person('c2',{fatherId:'c1'}),person('c3',{fatherId:'c2'}),person('c4',{fatherId:'c3'})];
    byId=new Map(people.map(p=>[p.id,p]));lineRoot='me';familyRoot='me';familyMode='blood-spouses';
    const lim=bloodRelativeIds(people,'me',false,KIN_DEGREE);
    // p6 на 6 поколінь угору: лише сам предок; p4 (u=4) — до онуків: s3 (d=1), c1 (d=2), але не c2.
    assert(lim.has('p6'));assert(!lim.has('s5'));
    assert(lim.has('s3')&&lim.has('c1'));assert(!lim.has('c2'));
    assert.equal(bloodRelativeIds(people,'me',false).size,17);
    const hidden=collapsedDescendants(people,'me',lim);
    assert.equal(hidden.get('c1'),3);assert.equal(hidden.get('p6'),4);assert(!hidden.has('w6'),'one +N per couple of blood ancestors');
    render();
    assert.equal($('#treeCount').textContent,lim.size+' / 17');
    assert(/data-expand="c1"[^>]*>\\+3</.test(cardsEl.innerHTML));
    expandBranch('c1');
    assert.equal($('#treeCount').textContent,(lim.size+3)+' / 17');
    assert(!/data-expand="c1"/.test(cardsEl.innerHTML));
    // Перехід до прихованої людини розкриває її гілку, а не вимикає фільтр.
    revealInFamily('d3');
    assert.equal(familyMode,'blood-spouses');assert(familyScope().has('d3'));
    setFamilyMode('blood-spouses-all');assert.equal($('#treeCount').textContent,'17 / 17');
  `);
});

test('direct-line crossings are counted separately and avoided first', () => {
  const { run } = app();
  run(`
    people=[person('gf',{spouseIds:['gm']}),person('gm',{gender:'F',spouseIds:['gf']}),
      person('mf',{spouseIds:['mm']}),person('mm',{gender:'F',spouseIds:['mf']}),
      person('dad',{fatherId:'gf',motherId:'gm',spouseIds:['mum'],birthDate:'1970'}),
      person('u1',{fatherId:'gf',motherId:'gm',birthDate:'1960',spouseIds:['w1']}),person('w1',{gender:'F',spouseIds:['u1']}),
      person('u2',{fatherId:'gf',motherId:'gm',birthDate:'1975'}),
      person('mum',{gender:'F',fatherId:'mf',motherId:'mm',spouseIds:['dad'],birthDate:'1972'}),
      person('a1',{gender:'F',fatherId:'mf',motherId:'mm',birthDate:'1965',spouseIds:['h1']}),person('h1',{spouseIds:['a1']}),
      person('c1',{fatherId:'u1',motherId:'w1'}),person('c2',{fatherId:'h1',motherId:'a1'}),
      person('me',{fatherId:'dad',motherId:'mum'}),person('sis',{gender:'F',fatherId:'dad',motherId:'mum'})];
    byId=new Map(people.map(p=>[p.id,p]));
    window.__layoutBudget=500;
    const L=computeLayout(ancestorsOf('me',new Set(['me'])),false);
    assert.equal(typeof L.directCrossings,'number');
    assert(L.directCrossings<=L.crossings);
    assert.equal(L.directCrossings,0);
    // Батько й мати стоять поруч — пряма лінія не перетинає бічних гілок.
    assert.equal(Math.abs(L.pos.get('dad').x-L.pos.get('mum').x),CW+COUPLE_GAP);
  `);
});

test('first view jumps to the root without an animated transition', () => {
  const { run, el } = app();
  run(`
    layout={pos:new Map([['me',{x:4000,y:900}]]),width:9000,height:2000};
    view.s=0.05;
    centerOn('me',false);
    assert.equal(canvas.style.transition,'');
    centerOn('me');
    assert.equal(canvas.style.transition,'transform .35s ease');
  `);
});

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const code = fs.readFileSync(require('node:path').join(__dirname,'../public/app.js'),'utf8');
function app() {
  const nodes=new Map();
  function el(id) {
    if(!nodes.has(id))nodes.set(id,{hidden:true,style:{setProperty(){}},classList:{toggle(){},add(){},remove(){}},clientWidth:1100,clientHeight:800,setAttribute(){},addEventListener(){},querySelector:el,querySelectorAll:()=>[],dataset:{}});
    return nodes.get(id);
  }
  const ctx=vm.createContext({document:{documentElement:el('html'),querySelector:el,addEventListener(){},querySelectorAll:()=>[]},URL,
    window:{RodovidReview:require('../public/review'),RODOVID_STATIC:{people:[]},addEventListener(){}},
    localStorage:{getItem:()=>null,setItem(){}},setTimeout(){},clearTimeout(){},requestAnimationFrame:f=>f(),console,performance,assert});
  const run=s=>vm.runInContext(s,ctx);run(code);
  run(`
    const person=(id,extra={})=>({id,firstName:id,gender:'M',spouseIds:[],...extra});
    function fixture(rows) { people=rows;byId=new Map(rows.map(p=>[p.id,p]));familyMode='all';lineRoot=rows[0]?.id; }
    const cxOf=(L,id)=>L.pos.get(id).x+CW/2;
    function error(L) {
      const groups=new Map();
      for(const p of people){
        const ps=parentsOf(p).sort(); if(!ps.length)continue;
        const key=ps.join('|'); if(!groups.has(key))groups.set(key,{ps,cs:[]});groups.get(key).cs.push(p.id);
      }
      let sum=0;
      for(const {ps,cs} of groups.values()){
        const xp=ps.reduce((v,id)=>v+cxOf(L,id),0)/ps.length;
        const xs=cs.map(id=>cxOf(L,id)); const xc=(Math.min(...xs)+Math.max(...xs))/2;
        sum+=(xp-xc)**2;
      }
      return Math.sqrt(sum/Math.max(1,groups.size));
    }
    function geometry(L){
      assert.equal(L.pos.size,people.length);
      for(const p of people){
        const q=L.pos.get(p.id);
        assert(Number.isFinite(q.x)&&Number.isFinite(q.y));
        for(const id of parentsOf(p)) assert(L.pos.get(id).y+CH<q.y);
      }
      const ps=[...L.pos.values()];
      for(let i=0;i<ps.length;i++)for(let j=i+1;j<ps.length;j++) {
        const a=ps[i],b=ps[j]; if(a.y===b.y)assert(Math.abs(a.x-b.x)>=CW-1e-6);
      }
      for(const p of people.filter(p=>parentsOf(p).length)) assert(L.paths.some(x=>x.child===p.id));
    }
  `);
  return {run,el};
}
test('single child, siblings and successive generations center under the parents',()=>{
  const {run}=app();
  run(`
    fixture([person('father'),person('mother',{gender:'F'}),person('daughter',{gender:'F',fatherId:'father',motherId:'mother'}),
      person('son',{fatherId:'father',motherId:'mother'}),person('grandchild',{motherId:'daughter'}),person('greatgrandchild',{fatherId:'grandchild'})]);
    const L=computeLayout(new Set(),true);
    geometry(L);assert.equal(L.aligned,true);
    assert(error(L)<0.01,'center residual '+error(L));
    assert(Math.abs(cxOf(L,'grandchild')-cxOf(L,'greatgrandchild'))<0.01);
    assert(Math.abs(cxOf(L,'daughter')-cxOf(L,'grandchild'))<0.01);
  `);
});
test('intermarried branches retain every card and parent edge without overlaps; alignment improves family centering',()=>{
  const {run}=app();
  run(`
    fixture([person('a'),person('b',{gender:'F'}),person('c'),person('d',{gender:'F'}),
      person('a1',{fatherId:'a',motherId:'b',spouseIds:['c1']}),person('a2',{fatherId:'a',motherId:'b',spouseIds:['c2']}),
      person('c1',{gender:'F',fatherId:'c',motherId:'d',spouseIds:['a1']}),person('c2',{gender:'F',fatherId:'c',motherId:'d',spouseIds:['a2']}),
      person('x',{fatherId:'a1',motherId:'c1'}),person('y',{fatherId:'a2',motherId:'c2'}),person('z',{fatherId:'a2',motherId:'c2'}),
      person('isolated')]);
    const normal=computeLayout(), aligned=computeLayout(new Set(),true);
    geometry(aligned);assert(error(aligned)<=error(normal)+0.1,'alignment should improve '+error(normal)+' → '+error(aligned));
    assert(Math.abs(error(aligned)-aligned.alignmentError)<0.1);
  `);
});
test('button switches distinct layout/cache modes, sets ancestors above, preserves active scope',()=>{
  const {run}=app();
  run(`
    fixture([person('father'),person('child',{fatherId:'father'}),person('other')]);
    flipped=true;render();const regularKey=layoutKey;
    $('#alignParentsBtn').onclick();
    assert(parentAligned);assert(!flipped);assert(layout.aligned);
    assert(layoutKey.startsWith('line-aligned-v3:'));assert.notEqual(layoutKey,regularKey);
    assert.equal($('#treeCount').textContent,'3 / 3');
    startFocus('child');assert.equal(layout.pos.size,2);assert(layout.aligned);
    exitFocus();
    showRelation('father','child',true);assert($('#alignParentsBtn').disabled);assert.equal(layout.pos.size,2);
    clearRelation();assert(!$('#alignParentsBtn').disabled);assert(layout.aligned);
    $('#alignParentsBtn').onclick();assert(!parentAligned);assert(!layout.aligned);assert.equal(layoutKey,regularKey);
  `);
});
test('larger multi-generation tree preserves all people, parent links and minimum gaps',()=>{
  const {run}=app();
  run(`
    const rows=[person('origin')];let last=['origin'];let n=0;
    for(let g=0;g<5;g++){
      const next=[];
      for(const parent of last){
        const spouse='p'+n++;rows.push(person(spouse,{gender:'F',spouseIds:[parent]}));
        rows.find(p=>p.id===parent).spouseIds.push(spouse);
        for(let i=0;i<2;i++){const id='p'+n++;rows.push(person(id,{fatherId:parent,motherId:spouse}));next.push(id);}
      }
      last=next;
    }
    fixture(rows);const L=computeLayout(new Set(),true);geometry(L);
    assert.equal(L.pos.size,94);
    assert(error(L)<0.1,'centering residual '+error(L));
  `);
});
test('two independent ancestral families are precisely above their own children, not squeezed into a fixed marriage gap',()=>{
  const {run}=app();
  run(`
    fixture([person('tetiana',{gender:'F'}),person('paraska',{gender:'F'}),
      person('paraskieva',{gender:'F',motherId:'tetiana'}),person('mykhailo',{motherId:'paraska'}),
      person('illia'),person('maria',{gender:'F'}),person('oleksii'),person('maria2',{gender:'F'}),
      person('stepan',{fatherId:'illia',motherId:'maria'}),person('ksenia',{gender:'F',fatherId:'oleksii',motherId:'maria2'}),
      person('anna',{gender:'F',fatherId:'mykhailo',motherId:'paraskieva'}),
      person('hryhorii',{fatherId:'stepan',motherId:'ksenia'}),
      person('root',{fatherId:'hryhorii',motherId:'anna'})]);
    const L=computeLayout(new Set(people.map(p=>p.id)),true);geometry(L);
    assert(error(L)<1e-8,'every ancestor family must be exactly centered: '+error(L));
    assert(Math.abs(cxOf(L,'anna')-cxOf(L,'hryhorii'))>CW+COUPLE_GAP,
      'spouses must be allowed to separate to accommodate ancestral branches');
  `);
});
test('deep binary pedigree stays exactly vertical for every family',()=>{
  const {run}=app();
  run(`
    const rows=[person('root')];let children=['root'];let n=0;
    for(let g=0;g<7;g++){
      const next=[];
      for(const id of children){
        const f='p'+n++,m='p'+n++;
        rows.push(person(f),person(m,{gender:'F'}));
        Object.assign(rows.find(p=>p.id===id),{fatherId:f,motherId:m});
        next.push(f,m);
      }
      children=next;
    }
    fixture(rows);const L=computeLayout(new Set(rows.map(p=>p.id)),true);geometry(L);
    assert.equal(L.pos.size,255);assert(error(L)<1e-8);
  `);
});
test('mixed ancestors and siblings can stretch spouse spacing without losing cards',()=>{
  const {run}=app();
  run(`
    fixture([person('a'),person('b',{gender:'F'}),person('c'),person('d',{gender:'F'}),
      person('m',{fatherId:'a',motherId:'b'}),person('f',{gender:'F',fatherId:'c',motherId:'d'}),
      person('root',{fatherId:'m',motherId:'f'}),person('uncle',{fatherId:'a',motherId:'b'})]);
    const L=computeLayout(new Set(['root','m','f','a','b','c','d']),true);geometry(L);
    assert(error(L)<0.1,'residual '+error(L));
  `);
});
test('marriage hearts mark recorded spouses in both layouts and the filtered chain, not implicit co-parents',()=>{
  const {run}=app();
  run(`
    fixture([person('a',{spouseIds:['b']}),person('b',{gender:'F',spouseIds:['a']}),
      person('c'),person('d',{gender:'F'}),person('x',{fatherId:'a',motherId:'b'}),
      person('y',{fatherId:'c',motherId:'d'})]);
    for(const mode of [false,true]){
      parentAligned=mode;render();
      assert.equal(layout.paths.filter(p=>p.cls==='spouse').length,1);
      assert.equal(layout.paths.filter(p=>p.cls==='partner').length,1);
      assert.equal((linksEl.innerHTML.match(/class="spouse-heart/g)||[]).length,1);
      assert(linksEl.innerHTML.includes('♥'));
    }
    flipped=true;render();const a=layout.pos.get('a'),b=layout.pos.get('b');
    assert(linksEl.innerHTML.includes('x="'+(a.x+b.x+CW)/2+'" y="'+(a.y+b.y+CH)/2+'"'));
    showRelation('a','b',true);assert(linksEl.innerHTML.includes('class="spouse-heart rel"'));
    clearRelation();showRelation('c','d',true);assert(!linksEl.innerHTML.includes('spouse-heart'));
  `);
});

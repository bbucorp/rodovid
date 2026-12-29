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
    // Микола Шандра — спільний предок; Анастасія — сестра Степана;
    // Петро Баховський — її чоловік. Родина Петра не є кровною лінією.
    people=[person('root',{fatherId:'stepan'}),person('stepan',{fatherId:'mykola'}),
      person('mykola'),person('anastasia',{fatherId:'mykola',gender:'F',spouseIds:['petro']}),
      person('petro',{fatherId:'bakh-father',spouseIds:['anastasia','second-wife']}),
      person('bakh-father'),person('yakiv',{fatherId:'bakh-father'}),
      person('cousin',{fatherId:'petro',motherId:'anastasia'}),
      person('second-wife',{gender:'F'}),person('stepchild',{fatherId:'petro',motherId:'second-wife'}),
      person('cousin-child',{fatherId:'cousin',motherId:'partner'}),
      person('partner',{gender:'F',fatherId:'partner-father'}),person('partner-father'),
      person('isolated')];
    byId=new Map(people.map(p=>[p.id,p]));lineRoot='root';familyRoot='root';familyMode='blood-spouses';
    const cards=()=>[...cardsEl.innerHTML.matchAll(/class="card[^"]*" data-id="([^"]+)"/g)].map(m=>m[1]).sort().join(',');
    const ids=s=>[...s].sort().join(',');
  `);
  return {run,el};
}
test('blood scope goes up to ancestors then down to all blood descendants; one spouse hop only',()=>{
  const {run}=app();
  run(`
    assert.equal(ids(bloodRelativeIds(people,'root',false)), 'anastasia,cousin,cousin-child,mykola,root,stepan');
    assert.equal(ids(bloodRelativeIds(people,'root',true)), 'anastasia,cousin,cousin-child,mykola,partner,petro,root,stepan');
    render();assert.equal(cards(),'anastasia,cousin,cousin-child,mykola,partner,petro,root,stepan');
    assert.equal($('#treeCount').textContent,'8 / 14');
    setFamilyMode('blood');assert.equal($('#treeCount').textContent,'6 / 14');
    assert(!cards().includes('petro'));
    setFamilyMode('all');assert.equal($('#treeCount').textContent,'14 / 14');
    assert(cards().includes('yakiv'));assert.equal(people.length,14);
  `);
});
test('comparison scope intersects with blood filter; count and change list use actual visible records',()=>{
  const {run}=app();
  run(`
    const old=people.filter(p=>!['petro','bakh-father','yakiv','partner'].includes(p.id));
    compare={...diffTrees(old,people),root:'root',filter:'added',aName:'A',bName:'B'};
    people=compare.people;byId=new Map(people.map(p=>[p.id,p]));
    render();
    assert.equal(cards(),'mykola,partner,petro,root,stepan');
    assert.equal($('#treeCount').textContent,'5 / 14');
    assert.equal($('#compareCount').textContent,'Показано 5 із 14');
    showCompareSummary();assert($('#panelBody').innerHTML.includes('data-goto="petro"'));
    assert(!$('#panelBody').innerHTML.includes('data-goto="bakh-father"'));
    setFamilyMode('all');assert(cards().includes('yakiv'));
  `);
});
test('explicit relationship chain temporarily overrides scope and restores it on exit',()=>{
  const {run}=app();
  run(`
    render();assert.equal($('#treeCount').textContent,'8 / 14');
    startPick('root',true);assert.equal($('#treeCount').textContent,'14 / 14');
    select('yakiv');assert(relation.filtered);assert.equal(familyMode,'blood-spouses');
    assert(cards().includes('bakh-father'));assert(cards().includes('yakiv'));
    assert.equal($('#treeCount').textContent,relation.nodes.length+' / 14');
    clearRelation();assert.equal($('#treeCount').textContent,'8 / 14');
    assert(!cards().includes('yakiv'));
    select('yakiv');assert.equal(familyMode,'all');assert.equal($('#treeCount').textContent,'14 / 14');
  `);
});
test('cycles and one-sided marriage are safe; no recursion through spouses',()=>{
  const {run}=app();
  run(`
    const rows=[person('a',{fatherId:'b'}),person('b',{fatherId:'a'}),person('c',{spouseIds:['b'],fatherId:'d'}),person('d')];
    assert.equal(ids(bloodRelativeIds(rows,'a',true)),'a,b,c');
    assert.equal(ids(bloodRelativeIds(rows,'a',false)),'a,b');
    assert.equal(ids(bloodRelativeIds(rows,'unknown',true)),'a,b,c,d');
  `);
});

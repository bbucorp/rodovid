const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const code = fs.readFileSync(require('node:path').join(__dirname, '../public/app.js'), 'utf8');
function app() {
  const nodes = new Map();
  function el(id) {
    if (!nodes.has(id)) nodes.set(id, { hidden:true, style:{setProperty(){}}, classList:{toggle(){},add(){},remove(){}},
      clientWidth:1100,clientHeight:800,setAttribute(){},addEventListener(){},querySelector:el,querySelectorAll:()=>[],dataset:{} });
    return nodes.get(id);
  }
  const ctx = vm.createContext({document:{documentElement:el('html'),querySelector:el,addEventListener(){},querySelectorAll:()=>[]},
    URL, window:{RodovidReview:require('../public/review'),RODOVID_STATIC:{people:[]},addEventListener(){}},
    localStorage:{getItem:()=>null,setItem(){}},setTimeout(){},clearTimeout(){},requestAnimationFrame:f=>f(),console,performance,assert});
  const run=s=>vm.runInContext(s,ctx);
  run(code);
  run(`
    const person=(id,extra={})=>({id,firstName:id,gender:'M',spouseIds:[],...extra});
    people=[person('a',{fatherId:'father'}),person('b',{fatherId:'father'}),person('father',{fatherId:'grand'}),
      person('grand'),person('other',{fatherId:'grand'}),person('isolated'),person('mother',{gender:'F'}),
      person('child',{fatherId:'a',motherId:'mother'})];
    byId=new Map(people.map(p=>[p.id,p]));lineRoot='a';
    const cards=()=>[...cardsEl.innerHTML.matchAll(/class="card[^"]*" data-id="([^"]+)"/g)].map(m=>m[1]).sort().join(',');
    const ids=()=>people.map(p=>p.id).sort().join(',');
  `);
  return {run,el};
}
test('regular connection keeps all cards, filtered connection shows exactly the path and its edges',()=>{
  const {run}=app();
  run(`
    startPick('a');select('b');
    assert.equal(relation.filtered,false);assert.equal(cards(),ids());
    startPick('a',true);assert.equal(cards(),ids());
    assert.equal(select('b'),false);
    assert.equal(cards(),'a,b,father');
    assert.equal(layout.paths.length,2);assert.equal(layout.pos.size,3);
    assert.equal(people.length,8);assert.equal(byId.size,8);
    assert.equal($('#panel').hidden,true);
    assert($('#relationText').innerHTML.includes('3 карток'));
    select('father');assert.equal(cards(),'a,b,father');
    assert($('#panelBody').innerHTML.includes('data-act="relate-filter"'));
    flipped=true;render();assert.equal(layout.pos.size,3);
    assert.equal(layout.paths.length,2);
    clearRelation();assert.equal(cards(),ids());assert.equal(relation,null);
  `);
});
test('implicit co-parent step is drawn even when their shared child is not visible',()=>{
  const {run}=app();
  run(`
    showRelation('a','mother',true);
    assert.equal(cards(),'a,mother');
    assert.equal(layout.paths.length,1);
    assert.equal(layout.paths[0].cls,'partner');
    assert(linksEl.innerHTML.includes('partner rel'));
  `);
});
test('focus and comparison filters resume unchanged after temporary relation filter',()=>{
  const {run}=app();
  run(`
    startFocus('a');assert.equal(cards(),'a,father,grand');
    startPick('a',true);assert.equal(cards(),ids());assert($('#focusBar').hidden);
    select('b');assert.equal(cards(),'a,b,father');assert($('#focusBar').hidden);
    select('b');assert.equal(focus.visible.has('b'),false);
    clearRelation();assert.equal(cards(),'a,father,grand');assert.equal($('#focusBar').hidden,false);
    startPick('a',true);finishPick();assert.equal(cards(),'a,father,grand');
    exitFocus();
    compare={people,root:'a',filter:'ancestors',info:new Map(),added:0,removed:0,changed:0};
    render();assert.equal(cards(),'a,father,grand');
    startPick('a',true);select('other');
    assert.equal(cards(),'a,father,grand,other');assert.equal(compare.filter,'ancestors');
    assert($('#compareCount').hidden);
    clearRelation();assert.equal(cards(),'a,father,grand');assert.equal($('#compareCount').hidden,false);
  `);
});
test('no path never empties the tree; navigation away restores normal view; actions open by default',()=>{
  const {run,el}=app();
  run(`
    select('a');
    assert($('#panelBody').innerHTML.includes('<details class="person-options" open>'));
    startPick('a',true);select('isolated');assert.equal(relation,null);assert.equal(cards(),ids());
    assert($('#relationText').innerHTML.includes('не знайдено'));
    startPick('a',true);select('b');select('other');
    assert.equal(relation,null);assert.equal(cards(),ids());
    assert($('#panelBody').innerHTML.includes('<details class="person-options" open>'));
  `);
  el('.person-options').open=false;
  run(`renderPanel();assert($('#panelBody').innerHTML.includes('<details class="person-options">'));closePanel();select('other');assert($('#panelBody').innerHTML.includes('<details class="person-options" open>'));`);
});

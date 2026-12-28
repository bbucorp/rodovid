const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const code = fs.readFileSync(path.join(__dirname, '../public/app.js'), 'utf8');
function app() {
  const nodes = new Map();
  function el(id) {
    if (!nodes.has(id)) nodes.set(id, { hidden:true, style:{setProperty(){}},
      classList:{toggle(){},add(){},remove(){}}, clientWidth:1100,clientHeight:800,
      setAttribute(){},addEventListener(){},querySelector:el,querySelectorAll:()=>[],dataset:{} });
    return nodes.get(id);
  }
  const ctx = vm.createContext({document:{documentElement:el('html'),querySelector:el,addEventListener(){},querySelectorAll:()=>[]},
    URL, window:{RodovidReview:require('../public/review'),RODOVID_STATIC:{people:[]},addEventListener(){}},
    localStorage:{getItem:()=>null,setItem(){}},setTimeout(){},clearTimeout(){},requestAnimationFrame:f=>f(),console,performance,assert});
  const run = s => vm.runInContext(s, ctx);
  run(code);
  run(`
    const person = (id, extra={}) => ({id, firstName:id, gender:'M', spouseIds:[], ...extra});
    const A = [person('root',{fatherId:'father'}), person('father',{fatherId:'ancestor'}),
      person('ancestor'), person('collateral',{fatherId:'father'}), person('changed'),
      person('removed'), person('unchanged')];
    const B = [person('root',{fatherId:'father'}), person('father',{fatherId:'ancestor',birthDate:'1950'}),
      person('ancestor'), person('collateral',{fatherId:'father'}), person('changed',{birthDate:'1920'}),
      person('added',{fatherId:'collateral'}), person('unchanged')];
    compare = {...diffTrees(A,B),root:'root',filter:'all',aName:'A',bName:'B'};
    people = compare.people;
    byId = new Map(people.map(p=>[p.id,p]));
    lineRoot = 'root';
    const ids = mode => [...comparisonVisibleIds(people,compare.root,mode)].sort().join(',');
    const cards = () => [...cardsEl.innerHTML.matchAll(/class="card[^"]*" data-id="([^"]+)"/g)].map(m=>m[1]).sort().join(',');
  `);
  return {run,el};
}
test('all five filters include precisely the selected ancestry and requested global changes',()=>{
  const {run}=app();
  run(`
    assert.equal(ids('all'),'added,ancestor,changed,collateral,father,removed,root,unchanged');
    assert.equal(ids('ancestors'),'ancestor,father,root');
    assert.equal(ids('added'),'added,ancestor,father,root');
    assert.equal(ids('changed'),'ancestor,changed,father,root');
    assert.equal(ids('both'),'added,ancestor,changed,father,root');
    assert.equal(comparisonRoot(people,'root'),'root');
    assert.notEqual(comparisonRoot(people,'removed'),'removed');
    const cycle=[person('x',{fatherId:'y'}),person('y',{fatherId:'x'})];
    assert.equal(comparisonVisibleIds(cycle,'x','ancestors').size,2);
  `);
});
test('the actual renderer and summary respect the filter; selecting a different root updates the tree',()=>{
  const {run}=app();
  run(`
    setComparisonFilter('both');
    assert.equal(cards(),'added,ancestor,changed,father,root');
    assert.equal(people.length,8); assert.equal(byId.size,8);
    assert.equal($('#compareCount').textContent,'Показано 5 із 8');
    showCompareSummary();
    assert($('#panelBody').innerHTML.includes('data-goto="added"'));
    assert($('#panelBody').innerHTML.includes('data-goto="changed"'));
    assert(!$('#panelBody').innerHTML.includes('data-goto="removed"'));
    setComparisonFilter('ancestors','collateral');
    assert.equal(cards(),'ancestor,collateral,father');
    assert.equal($('#compareRoot').value,'collateral');
    setComparisonFilter('all');
    assert.equal(cards(),ids('all'));
    assert($('#panelBody').innerHTML.includes('data-goto="removed"'));
    assert.equal($('#compareCount').hidden,true);
  `);
});
test('navigation to a hidden person returns to the full comparison and focus action changes root',()=>{
  const {run}=app();
  run(`
    setComparisonFilter('ancestors');
    select('added');
    assert.equal(compare.filter,'all');
    assert.equal(selectedId,'added');
    assert(cards().includes('added'));
    startFocus('added');
    assert.equal(compare.root,'added');
    assert.equal(compare.filter,'ancestors');
    assert.equal(cards(),'added,ancestor,collateral,father');
    assert.equal(focus,null);
  `);
});

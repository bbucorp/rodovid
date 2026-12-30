const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const { normalize } = require('../lib/schema');
const code = fs.readFileSync(path.join(__dirname,'../public/app.js'), 'utf8');
// Exercise the actual client code without making calls to Google, the archives or production.
function app() {
  const nodes = new Map();
  function el(id) {
    if (!nodes.has(id)) nodes.set(id, { hidden:true, style:{setProperty(){}}, classList:{toggle(){},add(){},remove(){}}, clientWidth:1100,clientHeight:800,
      setAttribute(){}, addEventListener(){}, querySelector:el, querySelectorAll:()=>[], dataset:{} });
    return nodes.get(id);
  }
  const rows=[{id:'a',firstName:'Марія',lastName:'Бохонко',maidenName:'Пилат',birthDate:'28.06.1876',gender:'F',spouseIds:[]}];
  const ctx=vm.createContext({document:{documentElement:el('html'),querySelector:el,addEventListener(){},querySelectorAll:()=>[]},
    URL, window:{RodovidReview:require('../public/review'),RODOVID_STATIC:{people:rows},addEventListener(){}}, localStorage:{getItem:()=>null,setItem(){},removeItem(){}},setTimeout(){},clearTimeout(){},requestAnimationFrame:f=>f(),console,performance,assert});
  const run=s=>vm.runInContext(s,ctx);
  run(code);
  return {run,el};
}
test('old JSON, new arrays, and text serialization round trip',()=>{
  const p=normalize({id:'a',documents:[{title:'Метрика',url:'https://example.com/scan.jpg'}],places:[{houseId:'240'}]});
  assert.equal(JSON.parse(p.documents)[0].title,'Метрика');
  assert.equal(JSON.parse(normalize(p).places)[0].houseId,'240');
  assert.equal(normalize({id:'b'}).documents,'');
});
test('matched map and documents are suggestions, not verified claims',()=>{
  const {run}=app();
  run(`
    const p=byId.get('a');
    assert.equal(mapDocumentSuggestions(p).length,1);
    assert.equal(mapDocumentSuggestions(p)[0].status,'review');
    assert.equal(candidateHouses(p)[0].id,'240');
    assert.equal(mapMatches({...p,birthDate:'1840'}).length,0);
    assert(placeSection(p).includes('Можливий зв’язок'));
    assert(documentSection(p).includes('1590583.jpg'));
    assert(documentSection(p).includes('Без розмітки'));
    assert(!documentSection(p).includes('>Перевірено<'));
    const x=resolvedPlace({houseId:'240'});
    assert.equal(x.lat,49.786847); assert.equal(x.radius,40);
    assert(placeCard(x).includes('map-slider'));
    assert(placeCard(x).includes('google.com/maps/search'));
  `);
});
test('specific proof, location uncertainty, legacy deduplication, safe rendering',()=>{
  const {run}=app();
  run(`
    const p={...byId.get('a'),biography:'Скан https://example.org/a.jpg\\nhttps://example.org/a.jpg'};
    assert.equal(legacySources(p).length,1);
    assert.equal(legacySources({...p,documents:[{url:'https://example.org/a.jpg'}]}).length,0);
    assert.equal(webURL('javascript:alert(1)'),'');
    assert.equal(coordinates({lat:'',lng:''}),null);
    assert.equal(coordinates({lat:'91',lng:'1'}),null);
    assert.throws(()=>validateRecords('documents',[{title:'акт',status:'confirmed',url:'https://example.com/a.jpg'}]));
    assert.doesNotThrow(()=>validateRecords('documents',[{title:'акт',status:'confirmed',url:'https://example.com/a.jpg',locator:'рядок 2',evidence:'ім’я матері'}]));
    assert.throws(()=>validateRecords('places',[{title:'Адреса',status:'confirmed'}]));
    assert.throws(()=>validateRecords('documents',[{title:'акт',evidence:'x'.repeat(50000)}]));
    assert(sourceCard({title:'<img onerror="alert(1)">',url:'javascript:alert(1)'},0).includes('&lt;img'));
    assert(!sourceCard({title:'акт',url:'javascript:alert(1)'},0).includes('javascript:'));
    assert(placeSection({birthPlace:'Городок'}).includes('не обов’язково проживання'));
    select('a');
    assert.equal(tabPerson,'a');
    assert.equal(personTab,'description');
    assert($('#panelBody').innerHTML.includes('data-person-tab="documents"'));
    assert($('#panelBody').innerHTML.includes('data-person-tab="places"'));
    assert($('#panelBody').innerHTML.includes('Потребує перевірки'));
    assert(cardsEl.innerHTML.includes('card-review pending'));
  `);
});
test('historic atlas has all ten markers and opacity overlay',()=>{
  // Git stores the original map in maps/; the web copy is the exact same blob.
  const html=fs.readFileSync(path.join(__dirname,'../maps/horodok-google-maps.html'),'utf8');
  assert.match(html, /id="plan"[^>]*opacity="0"/);
  for(const id of ['130','77','167','165','142','240','245','221','111','57']) assert(html.includes('href="#h'+id+'"'));
});

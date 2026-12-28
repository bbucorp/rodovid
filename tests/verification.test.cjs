const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),os=require('node:os');
const Review=require('../public/review');
const {normalize,HEADER_LABELS,COLUMNS,TEXT_FIELDS}=require('../lib/schema');
const {Store}=require('../lib/store');
const google={email:'reviewer@example.test',name:'Тестовий користувач',sub:'test-google-sub',email_verified:true};
const base=normalize({id:'p',firstName:'Марія',lastName:'Пилат',birthDate:'1876',documents:[{title:'Метрика'}]});
const child=normalize({id:'c',fatherId:'p',firstName:'Син'});
function confirmed(p,all=[p]) {return {...p,verification:JSON.stringify(Review.record(p,Review.childrenIndex(all),google,'confirm',new Date('2026-01-01T00:00:00Z')))}}
test('default is pending; verified user, changed person, child link, canonical arrays and manual reopen',()=>{
  assert.equal(Review.state(base).confirmed,false);
  const p=confirmed(base), index=Review.childrenIndex([p]);
  assert.equal(Review.state(p,index).confirmed,true);
  assert.equal(Review.state(p,index).record.name,google.name);
  assert.equal(Review.state({...p,birthDate:'1877'},index).stale,true);
  assert.equal(Review.state({...p,documents:'[ {"title":"Метрика"} ]'},index).confirmed,true);
  assert.equal(Review.state(p,Review.childrenIndex([p,child])).stale,true);
  assert.equal(Review.state({...p,verification:Review.record(p,index,google,'reopen')},index).confirmed,false);
  assert.throws(()=>Review.record(p,index,{email:google.email,email_verified:false},'confirm'));
});
test('review is preserved in backups but private email and subject are removed from shared HTML',()=>{
  const p=confirmed({...base,contacts:'secret'}), shared=Review.sharedPerson(p);
  assert.equal(Review.state(shared).confirmed,true);
  assert.equal(Review.parse(shared).email,undefined);assert.equal(Review.parse(shared).sub,undefined);
  assert.equal(shared.contacts,undefined);
  assert(!TEXT_FIELDS.includes('verification'));
  assert.equal(normalize({...p,verification:JSON.parse(p.verification)}).verification,p.verification);
  const emailOnly=confirmed({...base});
  const rec=Review.parse(emailOnly);rec.name=rec.email;emailOnly.verification=JSON.stringify(rec);
  assert.equal(Review.parse(Review.sharedPerson(emailOnly)).name,'Користувач Google');
});
test('local store invalidates confirmed records on edits and ignores attempted verification via ordinary update',async()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'rodovid-review-'));
  try {
    const p=confirmed(base);fs.writeFileSync(path.join(dir,'people.json'),JSON.stringify([p]));
    const s=new Store(dir);
    await s.update('p',{verification:JSON.stringify({...Review.parse(p),name:'forged'})});
    assert.equal(Review.parse((await s.list())[0]).name,google.name);
    const n=await s.update('p',{biography:'Змінено'});
    assert.equal(Review.parse(n).status,'stale');
    assert.equal(Review.state(n).confirmed,false);
    const reverted=await s.update('p',{biography:''});assert.equal(Review.state(reverted).confirmed,false);
    const created=await s.create({firstName:'Нова людина',verification:p.verification});
    assert.equal(created.verification,'');
  } finally {fs.rmSync(dir,{recursive:true,force:true})}
});
// Exercise real cloud API code against a miniature Sheets / Google userinfo mock.
function cloudMock(initial, identity=google) {
  const rows=[COLUMNS.filter(c=>c!=='verification').map(c=>HEADER_LABELS[c]), COLUMNS.filter(c=>c!=='verification').map(c=>initial[c]||'')];
  const storage=new Map([['rodovid.cloud.token',JSON.stringify({token:'test-token',exp:Date.now()+3600000,email:'cached-fake@example.test'})]]);
  const fakeStorage={getItem:k=>storage.get(k)??null,setItem:(k,v)=>storage.set(k,v),removeItem:k=>storage.delete(k)};
  const el=()=>({classList:{contains:()=>false,add(){},remove(){}},querySelector:()=>el(),remove(){},addEventListener(){},appendChild(){},isConnected:true});
  const result=d=>({ok:true,json:async()=>d});
  const calls=[];
  async function fetch(url,opt={}) {
    calls.push({url,method:opt.method||'GET',body:opt.body,authorization:opt.headers?.authorization});
    if(url.includes('userinfo')) return result(identity);
    const u=new URL(url), p=decodeURIComponent(u.pathname), method=opt.method||'GET';
    if(u.searchParams.get('fields')==='spreadsheetId')return result({spreadsheetId:'fake'});
    if(u.searchParams.get('fields')==='sheets.properties(title,sheetId,index)' || u.searchParams.get('fields')==='sheets.properties(sheetId,title,index)')return result({sheets:[{properties:{title:'Люди',sheetId:1}}]});
    if(p.endsWith("!1:1"))return result({values:[rows[0]]});
    if(p.endsWith("/values/'Люди'"))return result({values:rows});
    if(p.endsWith("!A1")&&method==='PUT'){rows[0]=JSON.parse(opt.body).values[0];return result({})}
    if(p.endsWith('!A:A'))return result({values:rows.map(r=>[r[0]])});
    if(p.endsWith('!A2'))return result({values:[[rows[1][0]]]});
    if(p.endsWith('!W2')&&method==='PUT'){rows[1][22]=JSON.parse(opt.body).values[0][0];return result({})}
    throw new Error('Unexpected mock request '+method+' '+p+' '+u.search);
  }
  const window={RODOVID_CLOUD:{clientId:'fake',spreadsheetId:'fake'},RodovidReview:Review,addEventListener(){}};
  const context=vm.createContext({window,document:{...el(),documentElement:el(),body:el(),createElement:el,readyState:'complete'},localStorage:fakeStorage,sessionStorage:fakeStorage,location:{origin:'https://example.test',pathname:'/',hash:'',href:'https://example.test/'},URL,URLSearchParams,fetch,console,setTimeout,clearTimeout,crypto:globalThis.crypto});
  vm.runInContext(fs.readFileSync(path.join(__dirname,'../public/cloud.js'),'utf8'),context);
  return {api:window.RodovidCloud.api,rows,calls,storage};
}
test('cloud confirmation obtains real token identity, migrates header, updates only verification cell, refuses stale/version mismatch',async()=>{
  const {api,rows,calls}=cloudMock(base);
  const loaded=await api('GET','/api/people');
  assert.equal(loaded.version,'main');
  const fingerprint=Review.fingerprint(loaded.people[0],Review.childrenIndex(loaded.people));
  const p=await api('POST','/api/people/p/verification',{action:'confirm',version:'main',fingerprint,email:'forged@example.test',name:'forged'});
  assert.equal(Review.parse(p).email,google.email);
  assert.equal(Review.parse(p).name,google.name);
  assert(calls.some(c=>c.url.includes('userinfo')&&c.authorization==='Bearer test-token'));
  assert.equal(rows[0][22],HEADER_LABELS.verification);
  const got=await api('GET','/api/people');assert.equal(Review.state(got.people[0],Review.childrenIndex(got.people)).confirmed,true);
  await assert.rejects(api('POST','/api/people/p/verification',{action:'confirm',version:'main',fingerprint:'stale'}),e=>e.status===409);
  await assert.rejects(api('POST','/api/people/p/verification',{action:'confirm',version:'other',fingerprint}),e=>e.status===409);
  const r=await api('POST','/api/people/p/verification',{action:'reopen',version:'main',fingerprint});assert.equal(Review.parse(r).status,'review');
});
test('cloud refuses unverified Google identity',async()=>{
 const {api,rows}=cloudMock(base,{...google,email_verified:false});
 const got=await api('GET','/api/people');
 await assert.rejects(api('POST','/api/people/p/verification',{action:'confirm',version:'main',fingerprint:Review.fingerprint(got.people[0])}),e=>e.status===403);
 assert.equal(rows[1][22],undefined);
});

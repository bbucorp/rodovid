'use strict';
// One shared implementation for Sheets, local data and exported read-only trees.
(function(root, factory) {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.RodovidReview = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function() {
  // Contact details are intentionally excluded: they are omitted from shared HTML exports.
  const fields = ['id','lastName','firstName','patronymic','maidenName','gender','birthDate','birthPlace','deathDate','deathPlace','occupation','summary','biography','fatherId','motherId','spouseIds','photo','documents','places'];
  const text = x => String(x ?? '').trim();
  function canonical(x) {
    if (Array.isArray(x)) return x.map(canonical);
    if (x && typeof x === 'object') return Object.fromEntries(Object.keys(x).sort().map(k=>[k, canonical(x[k])]));
    return x;
  }
  function value(p,k) {
    if (k==='spouseIds') return [...new Set((Array.isArray(p[k])?p[k]:text(p[k]).split(',')).map(text).filter(Boolean))].sort();
    if (k==='documents' || k==='places') {
      try { const a=Array.isArray(p[k])?p[k]:JSON.parse(text(p[k]) || '[]'); return Array.isArray(a)?canonical(a):text(p[k]); }
      catch { return text(p[k]); }
    }
    return text(p[k]);
  }
  function childrenIndex(all) {
    const map=new Map();
    for (const p of all || []) for (const id of new Set([p.fatherId,p.motherId].filter(Boolean))) {
      if(!map.has(id)) map.set(id,[]);
      map.get(id).push(text(p.id));
    }
    for(const a of map.values()) a.sort();
    return map;
  }
  // A content fingerprint detects edits, not malicious tampering. The shared spreadsheet is not a signed audit log.
  function fingerprint(p, index) {
    const s=JSON.stringify([fields.map(k=>value(p,k)), index?.get(p.id) || []]);
    let a=0x811c9dc5,b=0x12345678;
    for(let i=0;i<s.length;i++){const c=s.charCodeAt(i);a=Math.imul(a^c,0x01000193);b=Math.imul(b^c,0x85ebca6b);}
    return 'v1-'+(a>>>0).toString(16).padStart(8,'0')+(b>>>0).toString(16).padStart(8,'0');
  }
  function envelope(p) {
    try { const r=typeof p.verification==='string'?JSON.parse(p.verification):p.verification; return r && typeof r==='object' && !Array.isArray(r)?r:{}; } catch { return {}; }
  }
  function crop(value) {
    const v=String(value||'').split(',').map(Number);
    if(v.length!==6 || !v.every(Number.isFinite)) return null;
    const [x,y,w,h,W,H]=v;
    return x>=0&&y>=0&&w>0&&h>0&&W>0&&H>0&&x+w<=W&&y+h<=H?{x,y,w,h,W,H}:null;
  }
  function documentFingerprint(d) {
    const s=JSON.stringify(canonical(Object.fromEntries(Object.entries(d).filter(([,v])=>v!=='' && v!=null)))); let a=0x811c9dc5,b=0x12345678;
    for(let i=0;i<s.length;i++){const c=s.charCodeAt(i);a=Math.imul(a^c,0x01000193);b=Math.imul(b^c,0x85ebca6b);}
    return 'd1-'+(a>>>0).toString(16).padStart(8,'0')+(b>>>0).toString(16).padStart(8,'0');
  }
  function documents(p) { try { const a=Array.isArray(p.documents)?p.documents:JSON.parse(p.documents||'[]'); return Array.isArray(a)?a:[]; } catch { return []; } }
  function documentState(p,d) {
    const k=documentFingerprint(d), record=envelope(p).documentReviews?.[k];
    return {confirmed:record?.status==='confirmed'&&record.fingerprint===k,record};
  }
  function documentReady(d) { return !!(d.url && d.locator && d.translation && (crop(d.crop)||String(d.fragment||'').trim())); }
  function documentRecord(p,d,identity,action,now=new Date()) {
    if(action==='confirm'&&!documentReady(d)) throw Error('Спочатку додайте фрагмент, переклад і точне місце запису.');
    const k=documentFingerprint(d), {documentReviews,...identityRecord}=record({},null,identity,action,now), rec={...identityRecord,fingerprint:k};
    const e=envelope(p), keep=new Set(documents(p).map(documentFingerprint));
    const old=Object.fromEntries(Object.entries(e.documentReviews||{}).filter(([key])=>keep.has(key)));
    return {...e,documentReviews:{...old,[k]:rec}};
  }
  function parse(p) {
    try {
      const r=typeof p.verification==='string'?JSON.parse(p.verification):p.verification;
      if(!r || !['confirmed','review','stale'].includes(r.status) || !(text(r.name)||text(r.email)) ||
        !Number.isFinite(Date.parse(r.at)) || !/^v1-[a-f0-9]{16}$/.test(r.fingerprint)) return null;
      return r;
    } catch { return null; }
  }
  function state(p,index) {
    const record=parse(p);
    const current=!!record && record.status==='confirmed' && record.fingerprint===fingerprint(p,index);
    return {confirmed:current, record, stale:!!record && (record.status==='stale' || (record.status==='confirmed' && !current))};
  }
  function stale(p) {
    const r=parse(p);
    if(r && r.status==='confirmed') p.verification=JSON.stringify({...r,status:'stale'});
    return p;
  }
  function invalidateIfChanged(before,after) {
    if(fingerprint(before)!==fingerprint(after)) stale(after);
    return after;
  }
  function record(p,index,identity,action,now=new Date()) {
    if(!identity || identity.email_verified!==true || !text(identity.email)) throw new Error('Google не підтвердив електронну адресу.');
    if(!['confirm','reopen'].includes(action)) throw new Error('Невідома дія перевірки.');
    return {...envelope(p),status:action==='confirm'?'confirmed':'review', name:text(identity.name)||text(identity.email), email:text(identity.email), sub:text(identity.sub), at:now.toISOString(),fingerprint:fingerprint(p,index)};
  }
  function sharedPerson(p) {
    const {contacts,...out}=p;
    const r=parse(p);
    if(r) {
      const {email,sub,documentReviews,...publicRecord}=r;
      const name=text(r.name);
      publicRecord.name=(!name || name===email || name.includes('@'))?'Користувач Google':name;
      out.verification=JSON.stringify(publicRecord);
    } else delete out.verification;
    const reviews=envelope(p).documentReviews;
    if(reviews && typeof reviews==='object') {
      const safe=Object.fromEntries(Object.entries(reviews).filter(([,v])=>v && typeof v==='object').map(([k,v])=>{const {email,sub,documentReviews,...rest}=v;return [k,{...rest,name:!v.name||v.name.includes('@')?'Користувач Google':v.name}];}));
      out.verification=JSON.stringify({...envelope(out),documentReviews:safe});
    }
    return out;
  }
  return {fingerprint,childrenIndex,parse,state,stale,invalidateIfChanged,record,sharedPerson,crop,documents,documentFingerprint,documentState,documentReady,documentRecord};
});

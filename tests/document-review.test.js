'use strict';
const test=require('node:test'), assert=require('node:assert/strict');
const R=require('../public/review');
const d={url:'https://example.org/1.jpg',locator:'row 1',translation:'test',crop:'10,20,100,40,200,300'};
const who={email_verified:true,email:'reviewer@example.org',name:'Reviewer',sub:'one'};
test('document approval is independent, content-specific, and private on export',()=>{
 const p={id:'p',documents:[d,{...d,locator:'row 2'}]};
 p.verification=JSON.stringify(R.documentRecord(p,d,who,'confirm'));
 assert.equal(R.documentState(p,d).confirmed,true);
 assert.equal(R.documentState(p,p.documents[1]).confirmed,false);
 assert.equal(R.documentState(p,{...d,translation:'changed'}).confirmed,false);
 assert.equal(R.state(p).confirmed,false);
 assert.equal(R.documentState(R.sharedPerson(p),d).confirmed,true);
 assert.doesNotMatch(R.sharedPerson(p).verification,/reviewer@example.org/);
 p.verification=JSON.stringify(R.record(p,null,who,'confirm'));
 assert.equal(R.documentState(p,d).confirmed,true);
 p.verification=JSON.stringify(R.documentRecord(p,d,who,'reopen'));
 assert.equal(R.documentState(p,d).confirmed,false);
 assert.equal(R.state(p).confirmed,true);
});
test('cannot confirm missing evidence or invalid crop',()=>{
 assert.equal(R.crop('0,0,500,10,100,100'),null);
 assert.throws(()=>R.documentRecord({documents:[{}]}, {},who,'confirm'));
 assert.throws(()=>R.documentRecord({documents:[d]},d,{...who,email_verified:false},'confirm'));
});

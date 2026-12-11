const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const crypto = require('node:crypto');
function api() {
  const calls=[];
  const a={Date,JSON,String,Number,Math,Array,isFinite,isNaN,
    Utilities:{DigestAlgorithm:{SHA_256:'sha256'},Charset:{UTF_8:'utf8'},computeDigest:(_,s)=>[...crypto.createHash('sha256').update(s).digest()]},
    getSpreadsheet:()=>({getSheetByName:()=>({})})};
  for(const name of ['recordWeaning','recordNursingWeaning','recordNursingGroup','recordNursingEvent','recordMating','recordFarrowing','recordNursingAccident','recordMatingPlan','deleteMatingPlan','saveSemenMakers','upsertSowMaster']) {
    a[name]=(...args)=>{calls.push({name,args});return {success:true};};
  }
  vm.createContext(a); vm.runInContext(fs.readFileSync('apps-script-project/offline_sync.js','utf8'),a);
  return {a,calls};
}
test('old move-with-weaning and new nursing-only weaning dispatch to separate compatible APIs',()=>{
  const {a,calls}=api();
  a.dispatchQueuedOperation_('recordWeaning',['900','2026-12-11',10,'12'],'token');
  a.dispatchQueuedOperation_('recordNursingWeaning',['900','2026-12-11',10,1,'memo'],'token');
  assert.deepEqual(calls,[{name:'recordWeaning',args:['900','2026-12-11',10,'12','token']},{name:'recordNursingWeaning',args:['900','2026-12-11',10,1,'memo','token']}]);
});
test('extended farrowing/accident payloads preserve the position of authentication and old queue signatures',()=>{
  const {a,calls}=api();
  a.dispatchQueuedOperation_('recordFarrowing',['900','2026-12-11',10,1,1,'中','均等','memo'],'token');
  a.dispatchQueuedOperation_('recordFarrowing',['900','2026-12-11',10,2],'token');
  a.dispatchQueuedOperation_('recordNursingAccident',['900','2026-12-11',1,'圧死','','memo'],'token');
  assert.deepEqual(calls[0].args,['900','2026-12-11',10,1,'token',1,'中','均等','memo']);
  assert.deepEqual(calls[1].args,['900','2026-12-11',10,2,'token']);
  assert.deepEqual(calls[2].args,['900','2026-12-11',1,'token','圧死','','memo']);
});
test('semen metadata participates in the fingerprint while legacy operations keep their previous fingerprint',()=>{
  const {a,calls}=api();
  const op={id:'operation-1234',type:'recordMating',args:['900','2026-12-11']};
  const old=crypto.createHash('sha256').update(JSON.stringify([op.type,op.args])).digest('hex');
  assert.equal(a.queuedOperationFingerprint_(op),old);
  const full={...op,semenMaker:'全農デュロック',semenCollectionDate:'2026-12-10',semenAgeDays:1};
  const hash=a.queuedOperationFingerprint_(full);
  assert.notEqual(hash,old);
  assert.notEqual(hash,a.queuedOperationFingerprint_({...full,semenMaker:'ハイポーデュロック'}));
  a.dispatchQueuedOperation_(op.type,op.args,'token',full);
  assert.equal(calls[0].args[3].semenMaker,'全農デュロック');
  assert.equal(calls[0].args[3].semenCollectionDate,'2026-12-10');
});
test('new queued input validates dates and accepts an explicitly empty maker list without shifting old operation rules',()=>{
  const {a}=api();
  const op=(type,args)=>({id:'operation-1234',type,args});
  assert.equal(a.validateQueuedOperation_(op('saveSemenMakers',[[]])), '');
  assert.equal(a.validateQueuedOperation_(op('recordNursingWeaning',['900','2026-12-11',10,1,''])), '');
  assert.notEqual(a.validateQueuedOperation_(op('recordNursingWeaning',['900','2026-02-30',10,1,''])), '');
  assert.notEqual(a.validateQueuedOperation_(op('recordWeaning',['900','2026-12-11',10,1,''])), '');
  assert.notEqual(a.validateQueuedOperation_(op('recordFarrowing',['900','2026-12-11',10,1,9])), '');
  assert.notEqual(a.validateQueuedOperation_(op('recordFarrowing',['900','2026-12-11',10,6,5,'中','均等',''])), '');
});

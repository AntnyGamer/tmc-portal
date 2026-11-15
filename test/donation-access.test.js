'use strict';
process.env.NODE_ENV='test';process.env.SESSION_KEY='donation-access-session-key';process.env.DATABASE_URL='postgres://unused:unused@localhost/mock';process.env.BOOTSTRAP_OWNER_PASSWORD_HASH='';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const crypto=require('node:crypto');
const pg=require('pg');
const {PGlite}=require('@electric-sql/pglite');
const salt=crypto.randomBytes(16).toString('hex');
const password='SYNTHETIC_PASSWORD';
const hash=salt+':'+crypto.scryptSync(password,salt,64).toString('hex');
process.env.VIEW_PASSWORD_HASH=hash;process.env.OTHER_PASSWORD_HASH=hash;
const providerCalls=[];
require('../donation-sheet').createDonationSheet=()=>({read:async args=>{providerCalls.push({method:'read',args});return {title:'Donator List Log',rows:[]};},update:async args=>{providerCalls.push({method:'update',args});return {ok:true};}});
let database,revokeBeforeWrite=false;
pg.Pool.prototype.query=async function(sql,params=[]){
 if(String(sql).trim().startsWith('CREATE TABLE IF NOT EXISTS people')){await database.exec(sql);return {rows:[],rowCount:0};}
 if(revokeBeforeWrite&&String(sql).startsWith('SELECT id FROM people WHERE id=$1 AND credential_version=')){revokeBeforeWrite=false;await database.query('UPDATE people SET credential_version=credential_version+1 WHERE id=$1',[params[0]]);}
 const r=await database.query(sql,params);return {...r,rowCount:r.affectedRows||r.rows.length};
};
pg.Pool.prototype.connect=async function(){return {query:this.query.bind(this),release(){}};};
const {app}=require('../server');
test('the sheet relay requires a personal portal session for every read and edit',async()=>{
 database=await PGlite.create();const server=app.listen(0),base='http://127.0.0.1:'+server.address().port;
 async function request(path,method='GET',body,cookie,extra={}){const r=await fetch(base+path,{method,headers:{'Content-Type':'application/json',...(cookie?{Cookie:cookie}:{}),...extra},body:body===undefined?undefined:JSON.stringify(body)});return {status:r.status,body:await r.json(),cookie:r.headers.get('set-cookie')?.split(';')[0]};}
 try{
  const leadershipGate=await request('/api/login','POST',{password});
  const otherGate=await request('/api/login','POST',{password,entry_type:'other'});
  for(const cookie of [undefined,leadershipGate.cookie,otherGate.cookie])for(const method of ['GET','PATCH'])assert.equal((await request('/api/donation-sheet',method,method==='PATCH'?{address:'A1'}:undefined,cookie)).status,401);
  assert.equal(providerCalls.length,0);
  await database.query("INSERT INTO people(name,rank,roles,password_hash,portal_type,is_admin) VALUES('Leader','President',ARRAY['President'],$1,'leadership',FALSE),('Other','Other','{}',$1,'other',FALSE),('Admin','Secretary',ARRAY['Secretary'],$1,'leadership',TRUE)",[hash]);
  const edit={sheetId:0,address:'B2',value:'Synthetic edit',revision:'a'.repeat(64)};
  const peopleBefore=(await database.query('SELECT * FROM people ORDER BY id')).rows;
  let otherCookie;
  for(const [id,area] of [['1','leadership'],['2','other'],['3','leadership']]){
   const gate=await request('/api/login','POST',{password,entry_type:area});
   const signed=await request('/api/member','POST',{person_id:id,password},gate.cookie);assert.equal(signed.status,200);
   if(id==='2')otherCookie=signed.cookie;
   const read=await request('/api/donation-sheet?start=1&sheetId=0','GET',undefined,signed.cookie);assert.equal(read.status,200);
   assert.equal((await request('/api/donation-sheet','PATCH',edit,signed.cookie)).status,200);
   assert.equal((await request('/api/donation-sheet','PATCH',edit,signed.cookie,{Origin:'https://attacker.example'})).status,403);
  }
  assert.equal(providerCalls.filter(c=>c.method==='read').length,3);assert.equal(providerCalls.filter(c=>c.method==='update').length,3);
  assert.deepEqual((await database.query('SELECT * FROM people ORDER BY id')).rows,peopleBefore);
  assert.equal((await database.query('SELECT count(*)::int AS n FROM activity_log')).rows[0].n,0);
  revokeBeforeWrite=true;assert.equal((await request('/api/donation-sheet','PATCH',edit,otherCookie)).status,401);
  assert.equal(providerCalls.filter(c=>c.method==='update').length,3);
 }finally{await new Promise(resolve=>server.close(resolve));await database.close();}
});

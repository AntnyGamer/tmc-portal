'use strict';
process.env.NODE_ENV='test';process.env.SESSION_KEY='donation-access-session-key';process.env.DATABASE_URL='postgres://unused:unused@localhost/mock';const {test}=require('node:test');
const assert=require('node:assert/strict');
const crypto=require('node:crypto');
const pg=require('pg');
const {PGlite}=require('@electric-sql/pglite');
const salt=crypto.randomBytes(16).toString('hex');
const password='SYNTHETIC_PASSWORD';
const hash=salt+':'+crypto.scryptSync(password,salt,64).toString('hex');
const providerCalls=[];
require('../src/data/donation-sheet').createDonationSheet=()=>({read:async args=>{providerCalls.push({method:'read',args});return {title:'Donator List Log',rows:[]};},update:async args=>{providerCalls.push({method:'update',args});return {ok:true};}});
let database,revokeBeforeWrite=false,deactivateBeforeWrite=false,clearPasswordBeforeWrite=false;
pg.Pool.prototype.query=async function(sql,params=[]){
 if(String(sql).trim().startsWith('CREATE TABLE IF NOT EXISTS people')){await database.exec(sql);return {rows:[],rowCount:0};}
 if(String(sql).startsWith('SELECT id FROM people WHERE id=$1 AND credential_version=')){
  if(revokeBeforeWrite){revokeBeforeWrite=false;await database.query('UPDATE people SET credential_version=credential_version+1 WHERE id=$1',[params[0]]);}
  if(deactivateBeforeWrite){deactivateBeforeWrite=false;await database.query('UPDATE people SET is_active=FALSE WHERE id=$1',[params[0]]);}
  if(clearPasswordBeforeWrite){clearPasswordBeforeWrite=false;await database.query('UPDATE people SET password_hash=NULL WHERE id=$1',[params[0]]);}
 }
 const r=await database.query(sql,params);return {...r,rowCount:r.affectedRows||r.rows.length};
};
pg.Pool.prototype.connect=async function(){return {query:this.query.bind(this),release(){}};};
const {app}=require('../server');
test('the sheet relay requires a personal portal session for every read and edit',async()=>{
 database=await PGlite.create();const server=app.listen(0),base='http://127.0.0.1:'+server.address().port;
 async function request(path,method='GET',body,cookie,extra={}){const r=await fetch(base+path,{method,headers:{'Content-Type':'application/json',...(cookie?{Cookie:cookie}:{}),...extra},body:body===undefined?undefined:JSON.stringify(body)});return {status:r.status,body:await r.json(),cookie:r.headers.get('set-cookie')?.split(';')[0]};}
 try{
  assert.equal((await request('/api/people-options?entry_type=leadership')).status,200);
  for(const method of ['GET','PATCH'])assert.equal((await request('/api/donation-sheet',method,method==='PATCH'?{address:'A1'}:undefined)).status,401);
  assert.equal(providerCalls.length,0);
  await database.query("INSERT INTO people(name,rank,roles,password_hash,portal_type,is_admin) VALUES('Leader','President',ARRAY['President'],$1,'leadership',FALSE),('Other','Other','{}',$1,'other',FALSE),('Admin','Secretary',ARRAY['Secretary'],$1,'leadership',TRUE)",[hash]);
  const edit={sheetId:0,address:'B2',value:'Synthetic edit',revision:'a'.repeat(64)};
  let otherCookie,leaderCookie,adminCookie;
  for(const [id,area] of [['1','leadership'],['2','other'],['3','leadership']]){
   const signed=await request('/api/member','POST',{entry_type:area,person_id:id,password});assert.equal(signed.status,200);
   if(id==='2')otherCookie=signed.cookie;
   if(id==='1')leaderCookie=signed.cookie;
   if(id==='3')adminCookie=signed.cookie;
  }
  const peopleBefore=(await database.query('SELECT * FROM people ORDER BY id')).rows;
  for(const cookie of [leaderCookie,otherCookie,adminCookie]){
   const read=await request('/api/donation-sheet?start=1&sheetId=0','GET',undefined,cookie);assert.equal(read.status,200);
   assert.equal((await request('/api/donation-sheet','PATCH',edit,cookie)).status,200);
   assert.equal((await request('/api/donation-sheet','PATCH',edit,cookie,{Origin:'https://attacker.example'})).status,403);
  }
  assert.equal(providerCalls.filter(c=>c.method==='read').length,3);assert.equal(providerCalls.filter(c=>c.method==='update').length,3);
  assert.deepEqual((await database.query('SELECT * FROM people ORDER BY id')).rows,peopleBefore);
  assert.equal((await database.query('SELECT count(*)::int AS n FROM activity_log')).rows[0].n,0);
  revokeBeforeWrite=true;assert.equal((await request('/api/donation-sheet','PATCH',edit,otherCookie)).status,401);
  deactivateBeforeWrite=true;assert.equal((await request('/api/donation-sheet','PATCH',edit,leaderCookie)).status,401);
  clearPasswordBeforeWrite=true;assert.equal((await request('/api/donation-sheet','PATCH',edit,adminCookie)).status,401);
  assert.equal(providerCalls.filter(c=>c.method==='update').length,3);
 }finally{await new Promise(resolve=>server.close(resolve));await database.close();}
});

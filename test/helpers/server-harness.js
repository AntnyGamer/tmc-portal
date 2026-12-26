'use strict';
const assert=require('node:assert/strict');
const {once}=require('node:events');
const {createHmac}=require('node:crypto');
const {readFileSync}=require('node:fs');
const {join}=require('node:path');
const {runInNewContext}=require('node:vm');
const pg=require('pg');
const {PGlite}=require('@electric-sql/pglite');

// Patch pg.Pool once so server.js runs against an in-memory PGlite instance per test.
function patchPgPool(getDb,{beforeQuery,afterQuery}={}){
 pg.Pool.prototype.query=async function(sql,params=[]){
  const db=getDb();
  if(String(sql).trim().startsWith('CREATE TABLE IF NOT EXISTS people')){
   await db.exec(sql);return {rows:[],rowCount:0};
  }
  if(beforeQuery)await beforeQuery(db,sql,params);
  const result=await pgQuery(db,sql,params);
  if(afterQuery)await afterQuery(db,sql,params,result);
  return result;
 };
 pg.Pool.prototype.connect=async function(){
  return {query:this.query.bind(this),release(){}};
 };
}

function createJsonClient(base){
 return async function request(url,method='GET',body,cookie,extraHeaders={}){
  const response=await fetch(base+url,{
   method,
   headers:{'Content-Type':'application/json',...(cookie?{Cookie:cookie}:{}),...extraHeaders},
   body:body===undefined?undefined:JSON.stringify(body)
  });
  const text=await response.text();
  let data=text;
  try{data=JSON.parse(text);}catch{}
  return {status:response.status,body:data,cookie:response.headers.get('set-cookie')?.split(';')[0],headers:response.headers};
 };
}

const closeServer=server=>new Promise(resolve=>server.close(resolve));

async function pgQuery(db,sql,params=[]){
 const result=await db.query(sql,params);
 return {...result,rowCount:result.affectedRows||result.rows.length};
}
function createPool(db){
 const query=(sql,params)=>pgQuery(db,sql,params);
 return {query,connect:async()=>({query,release(){}})};
}

async function withServer(t,app){
 const server=app.listen(0,'127.0.0.1');
 t.after(()=>closeServer(server));
 await once(server,'listening');
 return 'http://127.0.0.1:'+server.address().port;
}

async function withPgApp(t,app){
 const db=await PGlite.create();
 const base=await withServer(t,app);
 t.after(()=>db.close());
 return {db,base,request:createJsonClient(base)};
}

function withEnv(t,vars){
 const previous=Object.entries(vars).map(([key])=>[key,process.env[key]]);
 t.after(()=>{
  for(const [key,value] of previous){
   if(value===undefined)delete process.env[key];
   else process.env[key]=value;
  }
 });
 for(const [key,value] of Object.entries(vars)){
  if(value===undefined)delete process.env[key];
  else process.env[key]=value;
 }
}

function mockResend(t,handler){
 const original=global.fetch;
 t.mock.method(global,'fetch',(url,options)=>
  url==='https://api.resend.com/emails'?handler(url,options):original(url,options));
}

function signSvixWebhook(key,body,{message='msg_fixture',age=0}={}){
 const seconds=String(Math.floor(Date.now()/1000)-age);
 const signature=createHmac('sha256',key).update(message+'.'+seconds+'.'+body).digest('base64');
 return {'content-type':'application/json','svix-id':message,'svix-timestamp':seconds,'svix-signature':'v1,'+signature};
}

function loadServiceWorker(self){
 const handlers=new Map();
 runInNewContext(readFileSync(join(__dirname,'../../public/sw.js'),'utf8'),{
  URL,self:{...self,addEventListener:(name,fn)=>handlers.set(name,fn)}
 });
 return handlers;
}

async function assertActivityPagination(db,request,{actor,action,resource=false}){
 const path=resource?'/api/resources/activity':'/api/activity';
 for(const tied of [false,true]){
  const prefix=(tied?'Tied ':'Chronological ')+(resource?'resource ':'event ');
  const time=tied?"TIMESTAMPTZ '2100-01-01T00:00:00Z'":"TIMESTAMPTZ '2099-01-01T00:00:00Z' - i*INTERVAL '1 microsecond'";
  await db.query("INSERT INTO activity_log(actor_id,actor_name,action,subject,detail,created_at) "+
   "SELECT 1,$1,$2,$3::text||i,'',"+time+" FROM generate_series(1,35) AS i",[actor,action,prefix]);
  const ids=items=>items.map(x=>x.id);
  const expected=ids((await db.query('SELECT id::text FROM activity_log WHERE subject LIKE $1 ORDER BY created_at DESC,id DESC',[prefix+'%'])).rows);
  const first=await request(path);
  assert.equal(first.status,200);
  assert.deepEqual(ids(first.body.items),expected.slice(0,30));
  assert.ok(first.body.items.every(x=>!Object.hasOwn(x,'cursor_at')));
  assert.ok(first.body.nextCursor);
  const second=await request(path+'?before='+encodeURIComponent(first.body.nextCursor));
  assert.equal(second.status,200);
  assert.deepEqual(ids(second.body.items.slice(0,5)),expected.slice(30));
  const combined=ids([...first.body.items,...second.body.items]);
  assert.equal(new Set(combined).size,combined.length);
  if(resource&&!tied){
   assert.equal(second.body.items.length,5);
   assert.equal(second.body.nextCursor,null);
  }
 }
 assert.equal((await request(path+'?before=not-a-cursor')).status,400);
}

module.exports={
 PGlite,patchPgPool,createPool,createJsonClient,withServer,withPgApp,withEnv,
 mockResend,signSvixWebhook,loadServiceWorker,assertActivityPagination
};

'use strict';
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
  const result=await db.query(sql,params);
  if(afterQuery)await afterQuery(db,sql,params,result);
  return {...result,rowCount:result.affectedRows||result.rows.length};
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

module.exports={PGlite,patchPgPool,createJsonClient,closeServer};

'use strict';

const assert=require('node:assert/strict');
const {once}=require('node:events');
const {test}=require('node:test');
const express=require('express');
const {PGlite}=require('@electric-sql/pglite');
const {registerWebsiteManagement}=require('../src/portal/website-management');
const {schema,recordApplicationConsent}=require('../src/portal/newsletter-consent');

test('management routes reuse administrator authorization and the production service target',async()=>{
 const app=express(), calls=[];
 let uploaded;
 app.use(express.json());
 const serviceKey='website-preview-only-secret-example-56';
 registerWebsiteManagement(app,{
  session:(req,_res,next)=>{req.user=req.get('x-test-role')?{level:req.get('x-test-role'),personId:'12'}:null;next();},
  requireMember:(req,res,next)=>req.user?next():res.sendStatus(401),
  requireAdmin:(req,res,next)=>req.user.level==='admin'?next():res.sendStatus(403),
  env:{TMC_WEBSITE_EDITOR_KEY:serviceKey,TMC_WEBSITE_EDITOR_PORT:'4174'},
  request:async(url,options)=>{
   calls.push([url.href,options]);
   if(url.pathname==='/_manage/ready')return new Response(null,{status:204});
   if(url.pathname==='/_manage/upload'){
    const chunks=[];
    for await(const chunk of options.body) chunks.push(chunk);
    uploaded=Buffer.concat(chunks);
    assert.equal(options.duplex,'half');
    return Response.json({received:uploaded.length},{status:201});
   }
   return Response.json({picked:url.pathname},{headers:{'X-Frame-Options':'SAMEORIGIN'}});
  }
 });
 const server=app.listen(0,'127.0.0.1'); await once(server,'listening');
 const origin='http://127.0.0.1:'+server.address().port;
 const headers={'x-test-role':'admin'};
 try{
  assert.equal((await fetch(origin+'/api/website/draft?path=%2F')).status,401);
  assert.equal((await fetch(origin+'/api/website/draft?path=%2F',{headers:{'x-test-role':'member'}})).status,403);
  assert.equal((await fetch(origin+'/api/website/anything',{headers})).status,404);
  let response=await fetch(origin+'/api/website/canvas?path=%2F',{headers});
  assert.equal(response.status,200);
  assert.equal(response.headers.get('cache-control'),'no-store');
  assert.equal(response.headers.get('x-frame-options'),'SAMEORIGIN');
  assert.equal((await response.json()).picked,'/_manage/canvas');
  assert.equal(calls[0][0],'http://127.0.0.1:4174/_manage/canvas?path=%2F');
  assert.equal(calls[0][1].headers.Authorization,'Bearer '+serviceKey);
  assert.equal(calls[0][1].headers['X-TMC-Actor'],'12');
  response=await fetch(origin+'/api/website/publish',{method:'POST',headers:{...headers,'content-type':'application/json'},body:'{}'});
  assert.equal(response.status,403);
  assert.equal(calls.length,1);
  const crossOrigin=await fetch(origin+'/api/website/publish',{method:'POST',headers:{
   ...headers,Origin:'https://elsewhere.example','content-type':'application/json'},body:'{}'});
  assert.equal(crossOrigin.status,403);
  assert.equal(calls.length,1);
  const file=Buffer.from([0,1,0,255,20,24,85,114]);
  const mediaHeaders={...headers,Origin:origin,'Content-Type':'image/png','X-TMC-Media-Name':'sample.png'};
  const unauthorized=await fetch(origin+'/api/website/upload',{method:'POST',headers:{...mediaHeaders,'x-test-role':'member'},body:file});
  assert.equal(unauthorized.status,403);
  const accepted=await fetch(origin+'/api/website/upload',{method:'POST',headers:mediaHeaders,body:file});
  assert.equal(accepted.status,201);
  assert.deepEqual(uploaded,file);
  assert.equal(calls[1][1].headers['X-TMC-Media-Name'],'sample.png');
  const protectedAsset='/api/website/assets/uploads/'+'a'.repeat(64)+'.webp';
  assert.equal((await fetch(origin+protectedAsset)).status,401);
  assert.equal((await fetch(origin+protectedAsset,{headers:{...headers,Range:'bytes=0-3'}})).status,200);
  assert.equal(calls[2][1].headers.Range,'bytes=0-3');
  assert.match(calls[2][0],/\/_manage\/assets\/uploads\//);
  assert.equal((await fetch(origin+'/api/website/status')).status,401);
  assert.equal((await fetch(origin+'/api/website/status',{headers:{'x-test-role':'member'}})).status,403);
  assert.equal((await fetch(origin+'/api/website/status',{headers})).status,204);
  assert.match(calls[3][0],/\/_manage\/ready$/);
  for(const asset of ['/crops/6f5dcbb9c724a77c25c7d295.webp','/crops/peaceful-advocacy-dd68d861cef1e740.jpg','/crops/peaceful-advocacy-dd68d861cef1e740.480.webp','/posters/example.webp','/posters/by9vO9rA0Pg.jpg','/apply/example.svg']){
   const path='/api/website/assets'+asset;
   assert.equal((await fetch(origin+path)).status,401);
   assert.equal((await fetch(origin+path,{headers:{'x-test-role':'member'}})).status,403);
   assert.equal((await fetch(origin+path,{headers})).status,200);
   assert.equal(new URL(calls.at(-1)[0]).pathname,asset);
  }
  assert.equal((await fetch(origin+'/api/website/assets/crops/example.js',{headers})).status,404);
  assert.equal((await fetch(origin+'/api/website/assets/crops/..secret.webp',{headers})).status,404);
  for (const route of ['components.js','templates','form-inbox','section-source','assets/blocks.js','assets/uploads/'+'b'.repeat(64)+'.woff2']) {
   const path=origin+'/api/website/'+route;
   assert.equal((await fetch(path)).status,401);
   assert.equal((await fetch(path,{headers:{'x-test-role':'member'}})).status,403);
   assert.equal((await fetch(path,{headers})).status,200);
   if(route.startsWith('assets/uploads/'))assert.match(calls.at(-1)[0],/\/_manage\/assets\/uploads\//);
  }
  for (const route of ['templates','media-batch','crop']) {
   const body={sample:'fixture'};
   const submit=(role,Origin)=>fetch(origin+'/api/website/'+route,{method:'POST',
    headers:{Origin,'Content-Type':'application/json','x-test-role':role},body:JSON.stringify(body)});
   assert.equal((await submit('member',origin)).status,403);
   assert.equal((await submit('admin','https://elsewhere.example')).status,403);
   assert.equal((await submit('admin',origin)).status,200);
   assert.deepEqual(JSON.parse(calls.at(-1)[1].body),body);
  }
 }finally{await new Promise(resolve=>server.close(resolve));}
});

test('recording verified newsletter consent preserves suppression and requires affirmative opt-in',async()=>{
 const db=new PGlite();
 try{
  await db.exec('CREATE TABLE membership_applications(id UUID PRIMARY KEY);'+schema);
  const id='605a71a3-9bd3-46b0-b61c-3f1bde21f954';
  await db.query('INSERT INTO membership_applications VALUES($1)',[id]);
  const application={id,email:'person@example.test',submitted_at:'2026-12-07T00:00:00Z',details:{newsletter:false}};
  await recordApplicationConsent(db,application);
  assert.equal((await db.query('SELECT * FROM newsletter_consent')).rows.length,0);
  application.details.newsletter=true;
  await recordApplicationConsent(db,application);
  assert.equal((await db.query('SELECT status FROM newsletter_consent')).rows[0].status,'subscribed');
  await db.query("UPDATE newsletter_consent SET status='suppressed'");
  await recordApplicationConsent(db,{...application,submitted_at:'2026-12-08T00:00:00Z'});
  assert.equal((await db.query('SELECT status FROM newsletter_consent')).rows[0].status,'suppressed');
 }finally{await db.close();}
});

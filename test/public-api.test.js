'use strict';
process.env.NODE_ENV='test';
process.env.SESSION_KEY='synthetic-public-api-testing-key';
process.env.DATABASE_URL='postgres://unused:unused@localhost/mock';

const assert=require('node:assert/strict');
const {test}=require('node:test');
const express=require('express');
const {PGlite}=require('@electric-sql/pglite');
const {createPool,withServer}=require('./helpers/server-harness');
const {registerPublicApi}=require('../src/portal/public-api');

test('public read-only API exposes CORS-enabled non-PII data and OpenAPI 3.1 schema',async t=>{
 const db=await PGlite.create();
 t.after(()=>db.close());
 await db.exec(`
  CREATE TABLE people(id BIGSERIAL PRIMARY KEY,name TEXT NOT NULL,portal_type TEXT NOT NULL,other_label TEXT,is_active BOOLEAN NOT NULL DEFAULT TRUE);
  CREATE TABLE hub_activities(id BIGSERIAL PRIMARY KEY,kind TEXT NOT NULL,audience TEXT NOT NULL,published BOOLEAN NOT NULL,review_status TEXT NOT NULL,archived_at TIMESTAMPTZ,starts_at TIMESTAMPTZ,ends_at TIMESTAMPTZ);
 `);
 const pool=createPool(db);
 await pool.query("INSERT INTO people(name,portal_type,other_label) VALUES('Private Name','leadership',NULL),('Another Private','other','member'),('Volunteer Only','other','volunteer')");
 const now=Date.parse('2026-12-27T18:00:00Z');
 const past=new Date(now-48*3600_000),future=new Date(now+48*3600_000);
 await pool.query("INSERT INTO hub_activities(kind,audience,published,review_status,starts_at) VALUES('event','all',TRUE,'approved',$1),('event','all',TRUE,'approved',$2),('event','leadership',FALSE,'approved',$2)",[past,future]);

 let statsQueries=0,initCalls=0;
 const query=pool.query.bind(pool);
 pool.query=(...args)=>{statsQueries++;return query(...args);};
 const app=express();
 registerPublicApi(app,{
  getPool:()=>pool,
  initDb:async()=>{initCalls++;},
  clock:()=>new Date(now),
  fetcher:async()=>({ok:true,json:async()=>({events:[{year:1950,text:'A university opened for public education.'}]})})
 });
 const base=await withServer(t,app);

 const specRes=await fetch(base+'/api/public/openapi.json');
 assert.equal(specRes.status,200);
 assert.equal(specRes.headers.get('access-control-allow-origin'),'*');
 const spec=await specRes.json();
 assert.equal(spec.openapi,'3.1.0');
 assert.equal(JSON.stringify(spec).includes('"nullable"'),false,'OpenAPI 3.1 uses type arrays instead of nullable');
 assert.ok(spec.paths['/api/public/stats']);
 assert.ok(spec.paths['/tmc-events.json']);

 const statsRes=await fetch(base+'/api/public/stats');
 assert.equal(statsRes.status,200);
 assert.equal(statsRes.headers.get('access-control-allow-origin'),'*');
 assert.equal(statsRes.headers.get('cache-control'),'public, max-age=60, stale-while-revalidate=30');
 const stats=await statsRes.json();
 assert.equal(stats.active_members,2);
 assert.equal(stats.past_events,1);
 assert.equal(stats.upcoming_events,1);
 assert.equal('Private Name' in stats,false);
 assert.equal(statsQueries,1);
 assert.equal(initCalls,1);
 const cachedStatsRes=await fetch(base+'/api/public/stats');
 assert.equal(cachedStatsRes.status,200);
 assert.deepEqual(await cachedStatsRes.json(),stats);
 assert.equal(statsQueries,1,'fresh statistics requests reuse the in-process cache');
 assert.equal(initCalls,1,'cached requests do not initialize the database again');

 const rolesRes=await fetch(base+'/api/public/roles');
 assert.equal(rolesRes.status,200);
 const roles=await rolesRes.json();
 assert.ok(Array.isArray(roles.roles)&&roles.roles.length>0);
 assert.equal('sourceUrl' in roles,false,'internal Google Docs URL must not be exposed');

 const linksRes=await fetch(base+'/api/public/links');
 assert.equal(linksRes.status,200);
 const links=await linksRes.json();
 assert.equal(links.portal,'https://portal.themoralcoalition.org');
 assert.ok(Array.isArray(links.socials)&&links.socials.length>0);

 const dailyRes=await fetch(base+'/api/public/daily?history=1');
 assert.equal(dailyRes.status,200);
 const daily=await dailyRes.json();
 assert.equal(daily.date,'2026-12-27');
 assert.ok(daily.verse.reference&&daily.verse.text);
 assert.ok(daily.prayer);
 assert.match(daily.history.message,/1950/);
});

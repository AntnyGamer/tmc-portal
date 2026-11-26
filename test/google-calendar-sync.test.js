'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {config,eventId,eventData,syncEvent}=require('../src/portal/google-calendar-sync');
const calendar='example@group.calendar.google.com';
const row={item_id:'42',publication_revision:1,desired_revision:1,active:true,title:'Trivia night',
 starts_at:'2026-12-01T23:30:00Z',ends_at:'2026-12-02T01:00:00Z',description:'PRIVATE',meeting_url:'PRIVATE'};
const error=status=>Object.assign(Error('synthetic API error'),{response:{status}});

test('calendar configuration accepts trailing whitespace and requires dedicated service credentials',()=>{
 assert.equal(config({}),null);
 assert.throws(()=>config({GOOGLE_CALENDAR_ID:calendar}),/incomplete/);
 assert.throws(()=>config({GOOGLE_CALENDAR_ID:'primary@example.com',GOOGLE_CALENDAR_CREDENTIALS:'{}'}),/secondary/);
 const raw=JSON.stringify({type:'service_account',client_email:'test@example.com',private_key:'fake'})+'\n';
 assert.equal(config({GOOGLE_CALENDAR_ID:calendar,GOOGLE_CALENDAR_CREDENTIALS:raw}).id,calendar);
 assert.throws(()=>config({GOOGLE_CALENDAR_ID:calendar,GOOGLE_CALENDAR_CREDENTIALS:'{}'}),/credentials/);
});
test('deterministic Google IDs and public-only payload',()=>{
 const id=eventId(calendar,row);
 assert.match(id,/^[a-v0-9]{5,1024}$/);
 assert.equal(eventId(calendar,{...row,desired_revision:2}),id);
 assert.notEqual(eventId(calendar,{...row,publication_revision:3}),id);
 const body=eventData(id,row);
 assert.deepEqual(body.start,{dateTime:'2026-12-01T23:30:00.000Z'});
 assert.equal(body.summary,'Trivia night');
 assert.doesNotMatch(JSON.stringify(body),/PRIVATE/);
});
test('creates, updates and cancels only portal-owned Google events',async()=>{
 let stored;
 const calls=[];
 const request=async(method,id,body,etag)=>{
  calls.push(method);
  if(method==='GET'){if(!stored)throw error(404);return stored;}
  if(method==='POST'){stored={...body,etag:'v1'};return stored;}
  assert.equal(id,stored.id);assert.equal(etag,stored.etag);
  if(method==='PATCH'){stored={...stored,...body,etag:'v2'};return stored;}
  if(method==='DELETE'){stored=null;return;}
 };
 await syncEvent(request,calendar,row);
 assert.deepEqual(calls,['GET','POST']);
 await syncEvent(request,calendar,{...row,title:'Updated event',desired_revision:2});
 assert.equal(stored.summary,'Updated event');
 assert.deepEqual(calls.slice(-2),['GET','PATCH']);
 await syncEvent(request,calendar,{...row,active:false,desired_revision:3,title:'Private'});
 assert.equal(stored,null);
 assert.deepEqual(calls.slice(-2),['GET','DELETE']);
 await syncEvent(request,calendar,{...row,active:false});
 assert.equal(calls.at(-1),'GET');
});
test('an ambiguous insert retry recovers owned event without duplicates',async()=>{
 const id=eventId(calendar,row);
 let gets=0;
 const methods=[];
 await syncEvent(async(method,remoteId,data)=>{
  methods.push(method);
  if(method==='GET'){if(!gets++)throw error(404);return {...eventData(id,row),etag:'v1'};}
  if(method==='POST')throw error(409);
  assert.equal(remoteId,id);assert.equal(data.summary,row.title);
 },calendar,row);
 assert.deepEqual(methods,['GET','POST','GET','PATCH']);
});
test('unrelated entries are never overwritten or deleted and API errors are retriable',async()=>{
 for(const active of [true,false]){
  const calls=[];
  await assert.rejects(syncEvent(async(method,id)=>{calls.push(method);return {id,summary:'Unrelated'};},calendar,{...row,active}),/ownership/);
  assert.deepEqual(calls,['GET']);
 }
 await assert.rejects(syncEvent(async()=>{throw error(403);},calendar,row),/synthetic API error/);
});

'use strict';
const rolesData=require('../../content/roles.json');
const socialLinks=require('./social-links');
const {PORTAL_ORIGIN,APPLY_URL,DONATE_URL,orgStats,verseParts,prayerOfDay,history,dayOf}=require('./bot-commands');
const {publicCalendarFeed}=require('./member-hub-common');

const publicLinks=Object.freeze({
 portal:PORTAL_ORIGIN,
 apply:APPLY_URL,
 donate:DONATE_URL,
 socials:socialLinks.map(([name,url,label])=>({name,url,label}))
});
const publicRoles=Object.freeze({
 title:rolesData.title,
 authorityTitle:rolesData.authorityTitle,
 authority:rolesData.authority,
 roles:rolesData.roles.map(({name,slug,description,duties})=>({name,slug,description,duties}))
});

const openApiSpec=Object.freeze({
 openapi:'3.1.0',
 info:{
  title:'The Moral Coalition Public API',
  version:'1.0.0',
  description:'Read-only, unauthenticated public data for The Moral Coalition. No member personal data, assignments, or administrative records are exposed.'
 },
 servers:[{url:PORTAL_ORIGIN}],
 paths:{
  '/api/public/fundraising':{
   get:{operationId:'getFundraising',summary:'Rounded fundraising milestone in whole USD',
    responses:{'200':{description:'Verified proceeds, rounded for display',content:{'application/json':{
     schema:{type:'object',additionalProperties:false,required:['total_raised'],
      properties:{total_raised:{type:'integer',minimum:0,multipleOf:50}}}
    }}},'503':{description:'Verified total unavailable'}}}
  },
  '/api/public/stats':{
   get:{
    operationId:'getPublicStats',
    summary:'Get public organization statistics',
    responses:{'200':{description:'Public counts and milestones',content:{'application/json':{schema:{type:'object',properties:{
     days_since_founding:{type:'integer'},
     days_as_501c3:{type:'integer'},
     active_members:{type:'integer'},
     past_events:{type:'integer'},
     upcoming_events:{type:'integer'},
     as_of:{type:'string',format:'date'}
    }}}}}}
   }
  },
  '/api/public/roles':{
   get:{
    operationId:'getLeadershipRoles',
    summary:'List public leadership position descriptions',
    responses:{'200':{description:'Leadership hierarchy and role descriptions',content:{'application/json':{schema:{type:'object',properties:{
     title:{type:'string'},
     authorityTitle:{type:'string'},
     authority:{type:'string'},
     roles:{type:'array',items:{type:'object',properties:{
      name:{type:'string'},slug:{type:'string'},description:{type:'string'},duties:{type:'array',items:{type:'string'}}
     }}}
    }}}}}}
   }
  },
  '/api/public/links':{
   get:{
    operationId:'getOfficialLinks',
    summary:'Get official website, application, donation, and social links',
    responses:{'200':{description:'Official public links',content:{'application/json':{schema:{type:'object',properties:{
     portal:{type:'string',format:'uri'},
     apply:{type:'string',format:'uri'},
     donate:{type:'string',format:'uri'},
     socials:{type:'array',items:{type:'object',properties:{name:{type:'string'},url:{type:'string',format:'uri'},label:{type:'string'}}}}
    }}}}}}
   }
  },
  '/api/public/daily':{
   get:{
    operationId:'getDailyContent',
    summary:'Get today’s Bible verse (KJV), prayer, and optional historical fact',
    parameters:[{name:'history',in:'query',required:false,description:'Set to 1 to include this day in history',schema:{type:'string',enum:['1']}}],
    responses:{'200':{description:'Daily devotional content (Eastern date)',content:{'application/json':{schema:{type:'object',properties:{
     date:{type:'string',format:'date'},
     verse:{type:'object',properties:{reference:{type:'string'},translation:{type:'string'},text:{type:'string'}}},
     prayer:{type:'string'},
     history:{type:['object','null'],properties:{message:{type:'string'},url:{type:['string','null'],format:'uri'}}}
    }}}}}}
   }
  },
  '/tmc-events.json':{
   get:{
    operationId:'getPublicEvents',
    summary:'List published public TMC events (no private events or meeting links)',
    responses:{'200':{description:'Published Everyone events',content:{'application/json':{schema:{type:'object',properties:{
     items:{type:'array',items:{type:'object',properties:{
      id:{type:'string'},title:{type:'string'},description:{type:'string'},location:{type:'string'},mode:{type:'string'},
      time_zone:{type:'string'},starts_at:{type:'string',format:'date-time'},ends_at:{type:['string','null'],format:'date-time'},
      event_tag:{type:['string','null']},photo_url:{type:['string','null']},registration_open:{type:'boolean'},registration_required:{type:'boolean'},
      recap_description:{type:'string'},recap_photo_url:{type:['string','null']}
     }}}
    }}}}}}
   }
  }
 }
});

const STATS_CACHE_TTL=60_000;

function registerPublicApi(app,{getPool,initDb,fetcher=fetch,clock=()=>new Date()}){
 let statsCache=null,statsCacheUntil=0,statsRefresh=null;
 const refreshStats=()=>{
  if(statsRefresh)return statsRefresh;
  statsRefresh=(async()=>{
   await initDb();
   const stats=await orgStats(getPool(),clock());
   if(!publicCalendarFeed()){delete stats.past_events;delete stats.upcoming_events;}
   statsCache=stats;
   statsCacheUntil=Date.now()+STATS_CACHE_TTL;
   return stats;
  })().finally(()=>{statsRefresh=null;});
  return statsRefresh;
 };
 const cors=(_req,res,next)=>{
  res.set('Access-Control-Allow-Origin','*');
  next();
 };
 app.get('/api/public/openapi.json',cors,(_req,res)=>{
  res.set('Cache-Control','public, max-age=300').json(openApiSpec);
 });
 app.get('/api/public/roles',cors,(_req,res)=>{
  res.set('Cache-Control','public, max-age=300').json(publicRoles);
 });
 app.get('/api/public/links',cors,(_req,res)=>{
  res.set('Cache-Control','public, max-age=300').json(publicLinks);
 });
 app.get('/api/public/daily',cors,async(req,res)=>{
  const now=clock();
  const payload={date:dayOf(now),verse:verseParts(now),prayer:prayerOfDay(now)};
  if(req.query.history==='1'){
   const item=await history(now,fetcher);
   payload.history={message:item.message,url:item.links[0]?.url||null};
  }
  res.json(payload);
 });
 app.get('/api/public/fundraising',cors,async(_req,res)=>{
  res.set('Cache-Control','no-store');
  if(!process.env.GOOGLE_SHEETS_CREDENTIALS_JSON||!process.env.TMC_FINANCIAL_LEDGER_ID||!process.env.TMC_HISTORICAL_LEDGER_ID)
   return res.status(503).end();
  try{
   await initDb();
   // Never serialize the financial report, even on errors.
   const {rows:[row]}=await getPool().query(`SELECT report->'fundraising'->'total_raised' AS cents
    FROM pos_financial_review WHERE source='Current ledger' AND NOT unavailable
     AND checked_at>NOW()-interval '45 minutes'`);
   if(!Number.isSafeInteger(row?.cents)||row.cents<0)return res.status(503).end();
   const total_raised=row.cents/100;
   res.set('Cache-Control','public, max-age=300, stale-while-revalidate=60')
    .json({total_raised:Math.floor((total_raised+15)/50)*50});
  }catch{return res.status(503).end();}
 });
 app.get('/api/public/stats',cors,async(_req,res)=>{
  res.set('Cache-Control','public, max-age=60, stale-while-revalidate=30');
  const now=Date.now();
  if(statsCache&&now<statsCacheUntil)return res.json(statsCache);
  res.json(await refreshStats());
 });
}

module.exports={registerPublicApi,openApiSpec};

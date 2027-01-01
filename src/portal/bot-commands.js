'use strict';
const {activeAccountSql}=require('./permissions');
const express=require('express');
const {randomBytes}=require('node:crypto');
const {withTransaction}=require('../data/transaction');
const {problem,canManage}=require('./member-hub-common');
const {OWNER_EMAIL}=require('../data/google-auth');

const origin='https://portal.themoralcoalition.org';
const memberLists={events:listMemberEvents,tasks:listMemberTasks,volunteer:listMemberOpportunities,polls:listMemberPolls};
const personalCommands=new Set(['profile',...Object.keys(memberLists)]);
const integrationSchema=`
 CREATE TABLE IF NOT EXISTS bot_integration_settings (
  platform TEXT PRIMARY KEY CHECK(platform IN ('discord','whatsapp')),
  enabled BOOLEAN NOT NULL DEFAULT TRUE
 );
`;
async function integrationEnabled(db,platform){
 const {rows:[row]}=await db.query('SELECT enabled FROM bot_integration_settings WHERE platform=$1',[platform]);
 return row?.enabled!==false;
}
async function requireIntegrationEnabled(db,platform){
 if(!await integrationEnabled(db,platform))throw problem('This bot is paused. Try again after an administrator enables it.',409);
}
async function lockActiveSession(db,user,{admin,lock}){
 const {rows:[actor]}=await db.query(`SELECT p.id FROM people p JOIN portal_sessions s ON s.person_id=p.id
  WHERE p.id=$1 AND p.credential_version=$2 AND ${activeAccountSql('p')}
  ${admin?'AND p.is_admin ':''}AND s.id=$3 AND s.expires_at>NOW()${lock}`,[user.personId,user.version,user.sid]);
 if(!actor)throw admin?problem('Administrator access required.',403):problem('Please sign in again.',401);
 return actor;
}
function lockBotAdminSession(db,user,{forShare=false}={}){
 return lockActiveSession(db,user,{admin:true,lock:forShare?' FOR SHARE OF p,s':''});
}
// Mutating a link requires exclusive locks on both the member and the session.
const lockBotMemberSession=(db,user)=>lockActiveSession(db,user,{admin:false,lock:' FOR UPDATE OF p,s'});
function registerBotIntegrations(app,{getPool,session,requireMember,requireAdmin,configured}){
 const route='/api/admin/bot-integrations';
 const status=async db=>{
  const {rows}=await db.query('SELECT platform,enabled FROM bot_integration_settings');
  const saved=new Map(rows.map(row=>[row.platform,row.enabled]));
  return Object.fromEntries(['discord','whatsapp'].map(platform=>[platform,{configured:configured[platform]===true,enabled:configured[platform]===true&&saved.get(platform)!==false}]));
 };
 app.get(route,session,requireMember,requireAdmin,async(req,res)=>res.json(await status(getPool())));
 app.patch(route,express.json({limit:'2kb'}),session,requireMember,requireAdmin,async(req,res)=>{
  const {platform,enabled}=req.body||{};
  if(!['discord','whatsapp'].includes(platform)||typeof enabled!=='boolean')throw problem('Invalid bot setting.');
  res.json(await withTransaction(getPool(),async db=>{
   await lockBotAdminSession(db,req.user,{forShare:true});
   if(configured[platform]!==true)throw problem('This bot is not configured.',409);
   await db.query('INSERT INTO bot_integration_settings(platform,enabled) VALUES($1,$2) ON CONFLICT(platform) DO UPDATE SET enabled=EXCLUDED.enabled',[platform,enabled]);
   return status(db);
  }));
 });
}
function createPhoneBotLinks({linksTable,challengesTable,scopeColumn}){
 // Fixed internal identifiers only; never interpolate caller input.
 const schema=`
 CREATE TABLE IF NOT EXISTS ${linksTable} (
  person_id BIGINT PRIMARY KEY REFERENCES people(id) ON DELETE CASCADE,
  ${scopeColumn} TEXT NOT NULL,
  sender_key TEXT NOT NULL,
  credential_version INTEGER NOT NULL,
  linked_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE(${scopeColumn},sender_key)
 );
 CREATE TABLE IF NOT EXISTS ${challengesTable} (
  digest TEXT PRIMARY KEY,
  person_id BIGINT NOT NULL UNIQUE REFERENCES people(id) ON DELETE CASCADE,
  session_id TEXT NOT NULL,
  credential_version INTEGER NOT NULL,
  ${scopeColumn} TEXT NOT NULL,
  sender_key TEXT,
  sender_hint TEXT,
  expires_at TIMESTAMPTZ NOT NULL
 );
`;
 async function linkedPerson(db,scopeValue,senderKey){
  if(!senderKey)return null;
  return (await db.query(`SELECT p.id,p.name,p.roles,p.portal_type,p.other_label,p.is_admin,p.extra_permissions,p.ui_preferences->>'timeZone' AS time_zone,p.credential_version FROM ${linksTable} l JOIN people p ON p.id=l.person_id WHERE l.${scopeColumn}=$1 AND l.sender_key=$2 AND ${activeAccountSql('p')} AND p.credential_version=l.credential_version`,[scopeValue,senderKey])).rows[0]||null;
 }
 async function unlinkSender(db,scopeValue,senderKey){
  return withTransaction(db,async tx=>{
   const {rows:[link]}=await tx.query(`SELECT person_id FROM ${linksTable} WHERE ${scopeColumn}=$1 AND sender_key=$2`,[scopeValue,senderKey]);
   if(!link)return !!(await tx.query(`DELETE FROM ${challengesTable} WHERE ${scopeColumn}=$1 AND sender_key=$2`,[scopeValue,senderKey])).rowCount;
   await tx.query('SELECT id FROM people WHERE id=$1 FOR UPDATE',[link.person_id]);
   await tx.query(`DELETE FROM ${challengesTable} WHERE person_id=$1`,[link.person_id]);
   return !!(await tx.query(`DELETE FROM ${linksTable} WHERE person_id=$1 AND ${scopeColumn}=$2 AND sender_key=$3`,[link.person_id,scopeValue,senderKey])).rowCount;
  });
 }
 async function linkChallenge(db,scopeValue,challengeDigest,senderKey,senderHint){
  const {rows}=await db.query(`UPDATE ${challengesTable} c SET sender_key=$1,sender_hint=$4 FROM people p,portal_sessions s WHERE c.digest=$2 AND c.${scopeColumn}=$3 AND c.sender_key IS NULL AND c.expires_at>NOW() AND p.id=c.person_id AND ${activeAccountSql('p')} AND p.credential_version=c.credential_version AND s.id=c.session_id AND s.person_id=p.id AND s.expires_at>NOW() RETURNING c.person_id`,[senderKey,challengeDigest,scopeValue,senderHint]);
  return rows.length;
 }
 function registerAccountRoutes(app,{path,getPool,session,requireMember,getContext,hashChallenge,beforeWrite,statusExtras,offlineStatus,unavailableError}){
  app.get(path,session,requireMember,async(req,res)=>{
   const ctx=await getContext();
   if(!ctx)return res.json(offlineStatus?await offlineStatus(getPool(),req.user):{available:false,linked:false});
   const {rows:[row]}=await getPool().query(`SELECT EXISTS(SELECT 1 FROM ${linksTable} l WHERE l.person_id=$1 AND l.${scopeColumn}=$2 AND l.credential_version=$3) AS linked,c.sender_key IS NOT NULL AS confirmed,c.expires_at,c.sender_hint FROM (SELECT 1) seed LEFT JOIN ${challengesTable} c ON c.person_id=$1 AND c.session_id=$4 AND c.${scopeColumn}=$2 AND c.credential_version=$3 AND c.expires_at>NOW()`,[req.user.personId,ctx.scope,req.user.version,req.user.sid]);
   const extras=statusExtras?await statusExtras(getPool(),ctx):{};
   const active=extras.enabled!==false;
   res.json({available:true,...extras,linked:row.linked,linking:!active||row.linked||!row.expires_at?null:row.confirmed?'confirm':'waiting',expiresAt:!active||row.linked?null:row.expires_at,senderHint:!active||row.linked?null:row.sender_hint});
  });
  app.post(path+'/start',express.json({limit:'2kb'}),session,requireMember,async(req,res)=>{
   const ctx=await getContext();
   if(!ctx)throw unavailableError();
   const challenge=randomBytes(8).toString('hex');
   const expiresAt=await withTransaction(getPool(),async db=>{
    if(beforeWrite)await beforeWrite(db,ctx,'start');
    await lockBotMemberSession(db,req.user);
    await db.query(`DELETE FROM ${linksTable} WHERE person_id=$1 AND (${scopeColumn}<>$2 OR credential_version<>$3)`,[req.user.personId,ctx.scope,req.user.version]);
    if((await db.query(`SELECT 1 FROM ${linksTable} WHERE person_id=$1`,[req.user.personId])).rows.length)throw problem('Your WhatsApp account is already connected. Disconnect it first.',409);
    await db.query(`DELETE FROM ${challengesTable} WHERE person_id=$1 OR expires_at<=NOW()`,[req.user.personId]);
    const {rows:[row]}=await db.query(`INSERT INTO ${challengesTable}(digest,person_id,session_id,credential_version,${scopeColumn},expires_at) VALUES($1,$2,$3,$4,$5,NOW()+INTERVAL '10 minutes') RETURNING expires_at`,[hashChallenge(challenge),req.user.personId,req.user.sid,req.user.version,ctx.scope]);
    return row.expires_at;
   });
   res.json({available:true,...(ctx.responseExtras||{}),challenge,expiresAt,phoneNumber:ctx.phoneNumber});
  });
  app.post(path+'/confirm',express.json({limit:'2kb'}),session,requireMember,async(req,res)=>{
   const ctx=await getContext();
   if(!ctx)throw unavailableError();
   try{
    await withTransaction(getPool(),async db=>{
     if(beforeWrite)await beforeWrite(db,ctx,'confirm');
     await lockBotMemberSession(db,req.user);
     const {rows:[challenge]}=await db.query(`DELETE FROM ${challengesTable} WHERE person_id=$1 AND session_id=$2 AND credential_version=$3 AND ${scopeColumn}=$4 AND sender_key IS NOT NULL AND expires_at>NOW() RETURNING sender_key`,[req.user.personId,req.user.sid,req.user.version,ctx.scope]);
     if(!challenge)throw problem('Send the linking code privately from WhatsApp first, or request a new code.',400);
     // Recover only obsolete links; never take a sender from another active, credential-valid account.
     await db.query(`DELETE FROM ${linksTable} l USING people p WHERE l.person_id=p.id AND l.${scopeColumn}=$1 AND l.sender_key=$2 AND (NOT p.is_active OR p.password_hash IS NULL OR p.credential_version<>l.credential_version)`,[ctx.scope,challenge.sender_key]);
     await db.query(`INSERT INTO ${linksTable}(person_id,${scopeColumn},sender_key,credential_version) VALUES($1,$2,$3,$4)`,[req.user.personId,ctx.scope,challenge.sender_key,req.user.version]);
    });
   }catch(error){if(error.code==='23505')throw problem('This WhatsApp or TMC account is already connected. Disconnect it first.',409);throw error;}
   res.json({available:true,...(ctx.responseExtras||{}),linked:true,linking:null});
  });
  app.delete(path,session,requireMember,async(req,res)=>{
   await withTransaction(getPool(),async db=>{
    await lockBotMemberSession(db,req.user);
    await db.query(`DELETE FROM ${challengesTable} WHERE person_id=$1`,[req.user.personId]);
    await db.query(`DELETE FROM ${linksTable} WHERE person_id=$1`,[req.user.personId]);
   });
   const ctx=await getContext();
   const extras=statusExtras?await statusExtras(getPool(),ctx):{};
   res.json({available:!!ctx,...extras,linked:false,linking:null});
  });
 }
 return {schema,linkedPerson,unlinkSender,linkChallenge,registerAccountRoutes};
}
const commandDescriptions={
 link:'Connect your TMC account',unlink:'Disconnect your TMC account',profile:'View your membership information',
 events:'Upcoming TMC events',tasks:'Your assigned tasks',polls:'Open member polls',
 stats:'Organization statistics',recruit:'Membership application',donate:'Support TMC',portal:'Open the TMC portal',
 verse:'Bible verse of the day',trivia:'Play daily trivia',leaderboard:'Trivia rankings',
 volunteer:'Find volunteer opportunities',prayer:'Prayer of the day',history:'This day in history',help:'List available commands'
};
const commandSettingsSchema=`
 CREATE TABLE IF NOT EXISTS bot_command_settings (
  platform TEXT PRIMARY KEY CHECK(platform IN ('discord','whatsapp')),
  disabled TEXT[] NOT NULL DEFAULT '{}'
 );
`;
const requiredCommands=new Set(['link','unlink','help']);
const discordNames=Object.keys(commandDescriptions);
const whatsappNames=discordNames.filter(name=>name!=='trivia'&&name!=='leaderboard');
const platformCommands=platform=>platform==='discord'?discordNames:whatsappNames;
async function enabledCommands(db,platform,{checkPause=false}={}){
 // Admin views and the independently managed linked device ignore the Cloud API pause.
 const {rows:[row]}=await db.query(checkPause
  ?`SELECT (SELECT enabled FROM bot_integration_settings WHERE platform=$1) AS enabled,
          (SELECT disabled FROM bot_command_settings WHERE platform=$1) AS disabled`
  :'SELECT disabled FROM bot_command_settings WHERE platform=$1',[platform]);
 if(row?.enabled===false)return null;
 const names=platformCommands(platform);
 return row?.disabled?.length?names.filter(name=>requiredCommands.has(name)||!row.disabled.includes(name)):names;
}
function commandOptions(platform,enabled){
 return platformCommands(platform).map(name=>({name,description:commandDescriptions[name],enabled:requiredCommands.has(name)||enabled.includes(name),required:requiredCommands.has(name)}));
}
function registerCommandSettings(app,{platform,getPool,session,requireMember,requireAdmin}){
 const path='/api/admin/'+platform+'/commands';
 app.get(path,session,requireMember,requireAdmin,async(req,res)=>{
  res.json({commands:commandOptions(platform,await enabledCommands(getPool(),platform))});
 });
 app.patch(path,express.json({limit:'4kb'}),session,requireMember,requireAdmin,async(req,res)=>{
  const {name,enabled}=req.body||{},names=platformCommands(platform);
  if(!names.includes(name)||requiredCommands.has(name)||typeof enabled!=='boolean')throw problem('Invalid bot command selection.');
  const disabled=await withTransaction(getPool(),async db=>{
   await lockBotAdminSession(db,req.user,{forShare:true});
   const {rows:[row]}=await db.query("INSERT INTO bot_command_settings(platform,disabled) VALUES($1,CASE WHEN $3 THEN '{}'::text[] ELSE ARRAY[$2]::text[] END) ON CONFLICT(platform) DO UPDATE SET disabled=CASE WHEN $3 THEN array_remove(bot_command_settings.disabled,$2) WHEN $2=ANY(bot_command_settings.disabled) THEN bot_command_settings.disabled ELSE array_append(bot_command_settings.disabled,$2) END RETURNING disabled",[platform,name,enabled]);
   return row.disabled;
  });
  res.json({commands:commandOptions(platform,names.filter(name=>!disabled.includes(name)))});
 });
}
const verses=[
 ['Psalm 118:24','This is the day which the LORD hath made; we will rejoice and be glad in it.'],
 ['Micah 6:8','He hath shewed thee, O man, what is good; and what doth the LORD require of thee, but to do justly, and to love mercy, and to walk humbly with thy God?'],
 ['Proverbs 3:5','Trust in the LORD with all thine heart; and lean not unto thine own understanding.'],
 ['Matthew 5:9','Blessed are the peacemakers: for they shall be called the children of God.'],
 ['Romans 12:21','Be not overcome of evil, but overcome evil with good.'],
 ['Galatians 6:9','And let us not be weary in well doing: for in due season we shall reap, if we faint not.'],
 ['Philippians 4:13','I can do all things through Christ which strengtheneth me.'],
 ['1 John 4:19','We love him, because he first loved us.'],
 ['Psalm 46:1','God is our refuge and strength, a very present help in trouble.'],
 ['Proverbs 16:3','Commit thy works unto the LORD, and thy thoughts shall be established.'],
 ['Matthew 5:16','Let your light so shine before men, that they may see your good works, and glorify your Father which is in heaven.'],
 ['Romans 12:12','Rejoicing in hope; patient in tribulation; continuing instant in prayer.'],
 ['James 1:5','If any of you lack wisdom, let him ask of God, that giveth to all men liberally, and upbraideth not; and it shall be given him.'],
 ['Psalm 34:14','Depart from evil, and do good; seek peace, and pursue it.'],
 ['1 Corinthians 16:14','Let all your things be done with charity.'],
 ['Psalm 119:105','Thy word is a lamp unto my feet, and a light unto my path.'],
 ['Ephesians 4:32','And be ye kind one to another, tenderhearted, forgiving one another, even as God for Christ’s sake hath forgiven you.'],
 ['Proverbs 15:1','A soft answer turneth away wrath: but grievous words stir up anger.'],
 ['Colossians 3:23','And whatsoever ye do, do it heartily, as to the Lord, and not unto men;'],
 ['Psalm 37:5','Commit thy way unto the LORD; trust also in him; and he shall bring it to pass.'],
 ['Romans 15:13','Now the God of hope fill you with all joy and peace in believing, that ye may abound in hope, through the power of the Holy Ghost.'],
 ['Matthew 22:39','And the second is like unto it, Thou shalt love thy neighbour as thyself.'],
 ['Psalm 100:2','Serve the LORD with gladness: come before his presence with singing.'],
 ['1 Thessalonians 5:18','In every thing give thanks: for this is the will of God in Christ Jesus concerning you.'],
 ['Hebrews 13:16','But to do good and to communicate forget not: for with such sacrifices God is well pleased.'],
 ['Proverbs 17:17','A friend loveth at all times, and a brother is born for adversity.'],
 ['Psalm 90:12','So teach us to number our days, that we may apply our hearts unto wisdom.'],
 ['Luke 6:31','And as ye would that men should do to you, do ye also to them likewise.'],
 ['2 Timothy 1:7','For God hath not given us the spirit of fear; but of power, and of love, and of a sound mind.'],
 ['Psalm 121:2','My help cometh from the LORD, which made heaven and earth.'],
 ['Proverbs 21:3','To do justice and judgment is more acceptable to the LORD than sacrifice.']
];
const prayers=[
 'Lord, guide our words and actions today. Help us serve others with humility and love. Amen.',
 'Heavenly Father, give us wisdom to choose what is right and courage to stand for it. Amen.',
 'Lord, comfort those who are suffering and show us how to help them. Amen.',
 'Father, teach us patience, forgiveness and compassion toward our neighbors. Amen.',
 'Lord, bless our community and help us work together for the common good. Amen.',
 'Heavenly Father, thank You for the gifts You have given us. Help us use them generously. Amen.',
 'Lord, make us instruments of peace and help us treat every person with dignity. Amen.',
 'Lord, give us strength to finish the good work before us today with gratitude and care. Amen.',
 'Heavenly Father, guard our homes, families, and neighbors, and fill them with peace. Amen.',
 'Lord, help us listen well, speak truthfully, and act with gentleness toward everyone we meet. Amen.',
 'Father, guide our leaders to pursue justice, honesty, and the welfare of the people they serve. Amen.',
 'Lord, teach us to be quick to forgive and slow to judge those around us. Amen.',
 'Heavenly Father, provide for those facing financial hardship, illness, or loneliness today. Amen.',
 'Lord, keep us humble in success and steady when things are difficult. Amen.',
 'Father, bless the volunteers and donors who give their time and resources to help others. Amen.',
 'Lord, give clarity to anyone facing a hard decision today and lead them in the right path. Amen.',
 'Heavenly Father, renew our hope and remind us that small acts of kindness matter. Amen.',
 'Lord, help us use our time wisely and be present for the people who need us. Amen.',
 'Father, strengthen marriages and friendships, and help us encourage one another faithfully. Amen.',
 'Lord, protect the vulnerable and move our hearts to care for them in practical ways. Amen.',
 'Heavenly Father, thank You for a new day. May our work today honor You and bless our community. Amen.'
];

const eastern=new Intl.DateTimeFormat('sv-SE',{timeZone:'America/New_York',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit'});
const easternDate=new Intl.DateTimeFormat('en-US',{timeZone:'America/New_York',dateStyle:'medium',timeStyle:'short'});
const utcDate=new Intl.DateTimeFormat('en-US',{timeZone:'UTC',dateStyle:'medium'});
const monthDay=new Intl.DateTimeFormat('en-US',{month:'long',day:'numeric',timeZone:'UTC'});
const zoneFormatters=new Map();
const localTime=now=>eastern.format(now);
const dayOf=now=>localTime(now).slice(0,10);
const dayIndex=now=>Math.floor(Date.parse(dayOf(now)+'T00:00:00Z')/86400000);
function verseParts(now=new Date()){
 const [reference,text]=verses[dayIndex(now)%verses.length];
 return {reference,translation:'KJV',text};
}
function verse(now=new Date()){
 const {reference,text:words,translation}=verseParts(now);
 return 'Verse of the day:\n"'+words+'"\n- '+reference+' ('+translation+')';
}
const prayerOfDay=(now=new Date())=>prayers[dayIndex(now)%prayers.length];
const APPLY_URL='https://www.themoralcoalition.org/apply';
const DONATE_URL='https://www.gofundme.com/f/support-the-moral-coalitions-mission';
async function orgStats(db,now=new Date()){
 const {rows:[row]}=await db.query(`SELECT
  (SELECT count(*)::int FROM people WHERE is_active AND (portal_type='leadership' OR other_label='member')) AS members,
  count(*) FILTER (WHERE starts_at>$1)::int AS upcoming,
  count(*) FILTER (WHERE COALESCE(ends_at,starts_at)<=$1)::int AS past
  FROM hub_activities
  WHERE kind='event' AND review_status='approved' AND published AND archived_at IS NULL AND audience='all'`,[now]);
 const today=dayIndex(now);
 const daysSince=date=>Math.max(0,today-Date.parse(date+'T00:00:00Z')/86400000);
 return {
  days_since_founding:daysSince('2026-01-01'),
  days_as_501c3:daysSince('2026-12-16'),
  active_members:row.members,
  past_events:row.past,
  upcoming_events:row.upcoming,
  as_of:dayOf(now)
 };
}
const plain=(value,max=180,{keepBrackets=false}={})=>String(value??'').replace(keepBrackets?/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}@*_~|<>\x60\\]/gu:/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}@*_~|<>\x60\\\[\]()]/gu,' ').replace(/\s+/g,' ').trim().slice(0,max);
const dateTextDefault=value=>easternDate.format(new Date(value))+' ET';
function dateTextForZone(timeZone){
 if(typeof timeZone!=='string'||!timeZone||timeZone==='auto'||timeZone.length>80||!/^[A-Za-z_][A-Za-z0-9_+./-]*$/.test(timeZone))return dateTextDefault;
 let formatter=zoneFormatters.get(timeZone);
 if(!formatter){
  try{formatter=new Intl.DateTimeFormat('en-US',{timeZone,month:'short',day:'numeric',year:'numeric',hour:'numeric',minute:'2-digit',timeZoneName:'short'});}
  catch{return dateTextDefault;}
  if(zoneFormatters.size>=64)zoneFormatters.delete(zoneFormatters.keys().next().value);
  zoneFormatters.set(timeZone,formatter);
 }
 return value=>formatter.format(new Date(value));
}
const calendarDate=value=>utcDate.format(new Date(String(value).slice(0,10)+'T12:00:00Z'));
const result=(message,links=[])=>({message,links});
const link=(label,url)=>[{label,url}];
function listMessage(rows,heading,empty,format){
 if(!rows.length)return empty;
 const remaining=Number(rows[0].total)-rows.length;
 const more=remaining>0?'\n…and '+remaining+' more in the portal.':'';
 return heading+'\n'+rows.map(row=>'• '+format(row)).join('\n')+more;
}
const modeLabel=mode=>mode==='remote'?'Online':mode==='hybrid'?'Hybrid':'In person';
const eventLocation=(row,clean,max=80)=>row.mode==='remote'?modeLabel(row.mode):[modeLabel(row.mode),clean(row.location,max)].filter(Boolean).join(' · ');
const rsvpLabels={going:'Going',maybe:'Maybe',declined:'Declined'};
const makeCleaner=keepBrackets=>(value,max=180)=>plain(value,max,{keepBrackets});
function botActor(person){
 return {personId:String(person.id),gateType:person.portal_type,is_admin:person.is_admin===true,roles:person.roles,extra_permissions:person.extra_permissions};
}
async function listMemberTasks(db,person,{dateText=dateTextDefault,keepBrackets=false}={}){
 const clean=makeCleaner(keepBrackets);
 const {rows}=await db.query("SELECT id::text,title,due_at,due_date::text AS due_date,blocked_at IS NOT NULL AS blocked,goal_count,progress_count,count(*) OVER()::int AS total FROM tasks WHERE person_id=$1 AND status='current' AND deleted_at IS NULL ORDER BY blocked_at IS NOT NULL,due_at NULLS LAST,due_date NULLS LAST,id LIMIT 8",[person.id]);
 const message=listMessage(rows,'Your current assignments:',"You're all caught up with your assignments!",row=>{
  const progress=row.goal_count!=null?' ('+row.progress_count+'/'+row.goal_count+')':'';
  const due=row.due_at?dateText(row.due_at):row.due_date?calendarDate(row.due_date):'';
  return (row.blocked?'[Blocked] ':'')+clean(row.title)+progress+(due?' — '+due:'');
 });
 return {message,links:link('View assignments',origin+'/assignments'),rows};
}
async function listMemberEvents(db,person,{dateText=dateTextDefault,keepBrackets=false,publicOnly=false}={}){
 const clean=makeCleaner(keepBrackets),audienceAll=publicOnly===true;
 const manages=!audienceAll&&canManage(botActor(person),'events');
 const {rows}=await db.query("SELECT a.id::text,a.title,a.starts_at,a.schedule_revision,a.mode,a.location,p.response,count(*) OVER()::int AS total FROM hub_activities a LEFT JOIN hub_participation p ON p.item_id=a.id AND p.person_id=$4 WHERE a.kind='event' AND a.review_status='approved' AND a.archived_at IS NULL AND a.starts_at>NOW() AND (NOT $3::boolean OR a.published) AND (a.audience='all' OR (NOT $3::boolean AND ($2::boolean OR a.audience=$1))) ORDER BY a.starts_at,a.id LIMIT 8",[person.portal_type,manages,audienceAll,person.id]);
 const message=listMessage(rows,'Upcoming events:','No upcoming events right now. Check back soon!',row=>{
  const where=eventLocation(row,clean);
  const status=!audienceAll&&rsvpLabels[row.response]?' — '+rsvpLabels[row.response]:'';
  return clean(row.title)+' — '+dateText(row.starts_at)+(where?' ('+where+')':'')+status;
 });
 return {message,links:link('View events',origin+'/events'),rows};
}
async function listMemberPolls(db,person,{keepBrackets=false,publicOnly=false}={}){
 const clean=makeCleaner(keepBrackets),audienceAll=publicOnly===true;
 const manages=!audienceAll&&canManage(botActor(person),'engagement');
 const {rows}=await db.query("SELECT p.id::text,p.question,p.options,v.option_index,count(*) OVER()::int AS total FROM hub_polls p LEFT JOIN hub_poll_votes v ON v.poll_id=p.id AND v.person_id=$3 WHERE p.closed_at IS NULL AND COALESCE(p.closes_at>NOW(),TRUE) AND (p.audience='all' OR (NOT $4::boolean AND ($2::boolean OR p.audience=$1))) ORDER BY p.id DESC LIMIT 5",[person.portal_type,manages,person.id,audienceAll]);
 const message=listMessage(rows,'Open polls:','No open polls right now.',row=>(row.option_index!=null?'[Voted] ':'[Open] ')+clean(row.question));
 return {message,links:link('View polls',origin+'/polls-feedback'),rows};
}
async function listMemberOpportunities(db,person,{dateText,keepBrackets,publicOnly}){
 const clean=makeCleaner(keepBrackets),audienceAll=publicOnly===true;
 const manages=!audienceAll&&canManage(botActor(person),'opportunities');
 const {rows}=await db.query("SELECT title,deadline,count(*) OVER()::int AS total FROM hub_activities WHERE kind='opportunity' AND review_status='approved' AND archived_at IS NULL AND (deadline IS NULL OR deadline>=NOW()) AND (audience='all' OR (NOT $3::boolean AND ($2::boolean OR audience=$1))) ORDER BY deadline NULLS LAST,id LIMIT 8",[person.portal_type,manages,audienceAll]);
 const message=listMessage(rows,'Volunteer opportunities:','No volunteer opportunities right now. Check back soon!',
  row=>clean(row.title)+(row.deadline?' — '+dateText(row.deadline):''));
 return {message,links:link('View opportunities',origin+'/opportunities'),rows};
}
const historyCache=new WeakMap();
async function history(now,fetcher){
 const day=dayOf(now),[year,month,date]=day.split('-');
 const readableDate=monthDay.format(new Date(day+'T12:00:00Z'));
 const source='https://en.wikipedia.org/wiki/'+readableDate.replace(' ','_');
 const cached=historyCache.get(fetcher);
 if(cached?.day===day&&cached.expires>Date.now())return cached.work;
 const record={day,expires:Infinity,work:null};
 record.work=(async()=>{
  try{
   // Wikimedia's Wikifeeds endpoint is experimental; degrade to the date article if unavailable.
   const response=await fetcher('https://en.wikipedia.org/api/rest_v1/feed/onthisday/events/'+month+'/'+date,{
    headers:{'User-Agent':'TMC-Portal/1.0 (https://themoralcoalition.org)','Accept':'application/json'},
    signal:AbortSignal.timeout(2500),redirect:'error'
   });
   if(!response.ok)throw Error('History unavailable');
   const {events}=await response.json();
   const safe=Array.isArray(events)?events.filter(event=>Number.isInteger(event?.year)&&event.year<=Number(year)&&typeof event.text==='string'&&event.text.trim()&&!/\b(?:wars?|warfare|military|battle\w*|troop\w*|attack\w*|massacr\w*|murder\w*|kill\w*|shoot\w*|shot|bomb\w*|terror\w*|assassin\w*|genocid\w*|execut\w*|hijack\w*|victim\w*|casualt\w*|death\w*|dead|crash\w*|disaster\w*|injur\w*|wound\w*|firearm\w*|guns?|weapon\w*|hostage\w*|riot\w*|explos\w*|slaughter\w*)\b/i.test(event.text)):[];
   const choices=safe.filter(event=>/\b(?:church|christian|charity|peace|abolition|philosoph\w*|educat\w*|constitution|human rights|civil rights|university|museum|discover\w*|invent\w*|science|literature|arts?|music|theatre|research|school|spacecraft|Olympics|award|election|treaty)\b/i.test(event.text));
   if(!choices.length)return result('This day in history — '+readableDate+'\nExplore today’s historical events on Wikipedia.',link('This day in history',source));
   // Stabilize the daily choice even when the provider changes the order.
   choices.sort((a,b)=>a.year-b.year||a.text.localeCompare(b.text,'en'));
   const event=choices[dayIndex(now)%choices.length],words=plain(event.text,500).split(' ');
   const excerpt=words.slice(0,25).join(' ')+(words.length>25?'…':'');
   return result('This day in history — '+readableDate+'\n'+event.year+': '+excerpt+'\nSource: Wikipedia contributors (CC BY-SA).',link('Read more on Wikipedia',source));
  }catch{
   record.expires=Date.now()+60_000;
   return result('This day in history — '+readableDate+'\nCouldn\'t load today\'s fact. Explore the date on Wikipedia instead.',link('This day in history',source));
  }
 })();
 historyCache.set(fetcher,record);
 return record.work;
}

async function sharedCommand(db,{name,now=new Date(),person=null,linkUrl=origin+'/settings',commandPrefix='/',dateText=dateTextDefault,availableNames=discordNames,fetcher=fetch,keepBrackets=false,publicOnly=false}){
 const clean=makeCleaner(keepBrackets);
 switch(name){
 case 'link':return person
  ?result('You\'re already connected! Manage your account in Settings.',link('Portal settings',origin+'/settings'))
  :result('Connect your TMC account to see your assignments, upcoming events and more.',link('Connect account',linkUrl));
 case 'portal':return result('Here\'s your TMC portal link:',link('Open portal',origin));
 case 'recruit':return result('Know someone who would like to join TMC? Share our membership application!',link('Apply to join',APPLY_URL));
 case 'donate':return result('Support TMC\'s mission through our fundraiser!',link('Donate',DONATE_URL));
 case 'verse':return result(verse(now));
 case 'prayer':return result('Prayer of the day:\n'+prayerOfDay(now));
 case 'history':return history(now,fetcher);
 case 'help':return result('TMC commands:\n'+availableNames.map(key=>commandPrefix+key+' — '+commandDescriptions[key]).join('\n'));
 case 'stats':{
  const s=await orgStats(db,now);
  return result(['TMC statistics:','Days since founding: '+s.days_since_founding,'Active members: '+s.active_members,'Past published events: '+s.past_events,'Upcoming published events: '+s.upcoming_events,'Days as a 501(c)(3): '+s.days_as_501c3].join('\n'));
 }
 }
 if(!personalCommands.has(name))return null;
 // Only the adapter may resolve an authenticated, active linked portal identity.
 if(!person)return result('To use this command, connect your TMC account with '+commandPrefix+'link.');
 if(name==='profile')return result('Your TMC profile:\n'+clean(person.name)+'\n'+((person.roles||[]).map(role=>clean(role)).filter(Boolean).join(', ')||clean(person.other_label).replace(/^./,letter=>letter.toUpperCase())||'Member'),link('View portal',origin));
 const {message,links}=await memberLists[name](db,person,{dateText,keepBrackets,publicOnly});
 return result(message,links);
}

function createRateLimiter({perSender=4,globalLimit=30,windowMs=60_000}={}){
 const rates=new Map();let globalStart=0,globalCount=0;
 return (sender,now=Date.now())=>{
  if(now-globalStart>=windowMs){globalStart=now;globalCount=0;for(const [id,entry] of rates)if(now-entry.start>=windowMs)rates.delete(id);}
  if(globalCount>=globalLimit)return false;
  let state=rates.get(sender);
  if(!state||now-state.start>=windowMs){state={start:now,count:0};rates.set(sender,state);}
  if(state.count>=perSender)return false;
  globalCount++;state.count++;return true;
 };
}

module.exports={PORTAL_ORIGIN:origin,OWNER_EMAIL,APPLY_URL,DONATE_URL,botActor,personalCommands,integrationSchema,integrationEnabled,requireIntegrationEnabled,registerBotIntegrations,lockBotAdminSession,lockBotMemberSession,createPhoneBotLinks,commandDescriptions,sharedCommand,listMemberTasks,listMemberEvents,listMemberPolls,verse,verseParts,prayerOfDay,history,orgStats,dayOf,localTime,plain,calendarDate,dateTextForZone,modeLabel,eventLocation,rsvpLabels,createRateLimiter,commandSettingsSchema,platformCommands,enabledCommands,registerCommandSettings};

'use strict';
const {randomBytes,createHash,createPublicKey,verify}=require('node:crypto');
const express=require('express');
const {withTransaction}=require('../data/transaction');
const {problem}=require('./member-hub-common');
const {integrationEnabled,requireIntegrationEnabled}=require('./bot-integration-controls');

const schema=`
 CREATE TABLE IF NOT EXISTS discord_links (
  discord_id TEXT PRIMARY KEY,
  person_id BIGINT UNIQUE REFERENCES people(id) ON DELETE SET NULL,
  linked_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  managed_roles TEXT[] NOT NULL DEFAULT '{}',
  checked_at TIMESTAMPTZ
 );
 CREATE TABLE IF NOT EXISTS discord_oauth_states (
  digest TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL
 );
 CREATE TABLE IF NOT EXISTS discord_settings (
  singleton BOOLEAN PRIMARY KEY DEFAULT TRUE CHECK(singleton),
  config JSONB NOT NULL DEFAULT '{}'
 );
 CREATE TABLE IF NOT EXISTS discord_deliveries (
  key TEXT PRIMARY KEY,
  claimed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
 );
 CREATE TABLE IF NOT EXISTS discord_trivia (
  discord_id TEXT NOT NULL,
  day DATE NOT NULL,
  question INTEGER NOT NULL,
  round_id TEXT UNIQUE NOT NULL,
  correct BOOLEAN,
  PRIMARY KEY(discord_id,day)
 );
`;
const origin='https://portal.themoralcoalition.org';
const redirect=origin+'/settings';
const {discordRequest,syncCommands,snowflake}=require('./discord-api');
const {commandDescriptions,sharedCommand,verse,dayOf,localTime,plain,enabledCommands,registerCommandSettings}=require('./bot-commands');
const apiOrigin='https://discord.com/api/v10';
const hash=value=>createHash('sha256').update(value).digest('hex');
const commands=Object.entries(commandDescriptions).map(([name,description])=>({name,description,type:1}));
const cooldowns={};
let commandSync=null;
function syncDiscordCommands(config,request){
 if(!commandSync)commandSync=syncCommands(config,commands,request).finally(()=>{commandSync=null;});
 return commandSync;
}
const questions=[
 ['Bible: How many books are in the New Testament?',['27','39','46'],0],
 ['History: Who wrote The Republic?',['Aristotle','Plato','Socrates'],1],
 ['Morality: Which virtue means giving others their due?',['Temperance','Courage','Justice'],2],
 ['History: Who was the first US president?',['George Washington','John Adams','Thomas Jefferson'],0],
 ['Bible: Who built an ark?',['Moses','Noah','David'],1],
 ['General knowledge: What is the largest ocean?',['Atlantic','Indian','Pacific'],2],
 ['History: In which year was the US Declaration of Independence adopted?',['1776','1787','1812'],0],
 ['Bible: Which book follows the four Gospels?',['Romans','Acts','Hebrews'],1],
 ['General knowledge: Which planet is closest to the Sun?',['Venus','Mars','Mercury'],2],
 ['Morality: Which virtue concerns moderation?',['Temperance','Justice','Fortitude'],0],
 ['Bible: Who succeeded Moses as leader of Israel?',['Aaron','Joshua','Samuel'],1],
 ['History: Which civilization built the Colosseum?',['Greek','Egyptian','Roman'],2],
 ['General knowledge: Which organ pumps blood?',['Heart','Liver','Lungs'],0],
 ['Morality: Which virtue helps us face fear rightly?',['Prudence','Courage','Temperance'],1],
 ['Bible: Who was swallowed by a great fish?',['Elijah','Daniel','Jonah'],2],
 ['General knowledge: How many sides does a hexagon have?',['Six','Five','Eight'],0]
];
const positionRoles=require('../../content/roles.json').roles;
const positionFields=Object.fromEntries(positionRoles.map(role=>['positionRole_'+role.slug,'']));
const defaults={...positionFields,verseEnabled:false,verseChannel:'',verseTime:'09:00',eventsEnabled:false,eventsChannel:'',remindersEnabled:false,memberRole:'',leaderRole:''};
function validatedConfig(input){
 const out={};
 for(const [key,defaultValue] of Object.entries(defaults)){
  const value=input?.[key]??(Object.hasOwn(positionFields,key)?'':undefined);
  if(typeof defaultValue==='boolean'){if(typeof value!=='boolean')throw problem('Invalid Discord setting.');}
  else if(key==='verseTime'){if(typeof value!=='string'||!/^([01]\d|2[0-3]):[0-5]\d$/.test(value))throw problem('Choose a valid Eastern posting time.');}
  else if(value!==''&&!snowflake(value))throw problem('Enter a valid Discord channel or role ID.');
  out[key]=value;
 }
 if(out.verseEnabled&&!out.verseChannel||(out.eventsEnabled||out.remindersEnabled)&&!out.eventsChannel)throw problem('Choose a channel for enabled posts.');
 if(out.memberRole&&out.memberRole===out.leaderRole)throw problem('Choose distinct member and leadership roles.');
 return out;
}
async function settings(db){
 const {rows:[row]}=await db.query('SELECT config FROM discord_settings WHERE singleton');
 return {...defaults,...row?.config};
}
function configuration(env=process.env){
 const {DISCORD_PUBLIC_KEY:key,DISCORD_GUILD_ID:guild,DISCORD_APPLICATION_ID:application,DISCORD_BOT_TOKEN:token,DISCORD_CLIENT_SECRET:secret}=env;
 if(!/^[a-f0-9]{64}$/i.test(key||'')||!snowflake(guild)||!snowflake(application)||!token||!secret)return null;
 return {guild,application,token,secret,key:createPublicKey({key:Buffer.concat([Buffer.from('302a300506032b6570032100','hex'),Buffer.from(key,'hex')]),format:'der',type:'spki'})};
}
const content=(message,components=[])=>({content:message.slice(0,1900),components,allowed_mentions:{parse:[]}});
const button=(label,url)=>[{type:1,components:[{type:2,style:5,label,url}]}];
const dateTag=value=>'<t:'+Math.floor(new Date(value).getTime()/1000)+':f>';
const linkedPerson=async(db,id)=>(await db.query('SELECT p.id,p.name,p.roles,p.portal_type,p.other_label FROM discord_links d JOIN people p ON p.id=d.person_id WHERE d.discord_id=$1 AND p.is_active AND p.password_hash IS NOT NULL',[id])).rows[0];
async function trivia(db,id,round,now){
 const day=dayOf(now),index=(Math.floor(Date.parse(day+'T00:00:00Z')/86400000)+parseInt(hash(id).slice(0,8),16))%questions.length;
 await db.query('INSERT INTO discord_trivia(discord_id,day,question,round_id) VALUES($1,$2,$3,$4) ON CONFLICT(discord_id,day) DO NOTHING',[id,day,index,round]);
 const {rows:[row]}=await db.query('SELECT question,round_id,correct FROM discord_trivia WHERE discord_id=$1 AND day=$2',[id,day]);
 if(row.correct!==null)return content('You already answered today’s question. Try again tomorrow.');
 const [question,answers]=questions[row.question];
 return content('Daily trivia:\n'+question,[{type:1,components:answers.map((answer,index)=>({type:2,style:2,label:answer,custom_id:'quiz:'+row.round_id+':'+index}))}]);
}
async function answerTrivia(db,id,customId,now){
 const match=/^quiz:([1-9]\d{16,19}):([0-2])$/.exec(customId||'');
 if(!match)return content('That trivia question is no longer available. Try /trivia for today\'s question.');
 const {rows:[row]}=await db.query('SELECT question FROM discord_trivia WHERE discord_id=$1 AND day=$2 AND round_id=$3 AND correct IS NULL',[id,dayOf(now),match[1]]);
 if(!row)return content('This question has expired or you\'ve already answered it. Try /trivia.');
 const [,answers,correct]=questions[row.question],right=Number(match[2])===correct;
 const result=await db.query('UPDATE discord_trivia SET correct=$4 WHERE discord_id=$1 AND day=$2 AND round_id=$3 AND correct IS NULL',[id,dayOf(now),match[1],right]);
 return content(!result.rowCount?'You\'ve already answered this question.':right?'Correct! You earned 1 point.':'Good try! The correct answer is '+answers[correct]+'.');
}
const personalCommands=new Set(['profile','events','tasks','volunteer']);
async function command(db,i,now=new Date(),fetcher=fetch){
 const id=i.member.user.id,name=i.type===3?'trivia':i.data?.name;
 const availableNames=await enabledCommands(db,'discord');
 if(!Object.hasOwn(commandDescriptions,name))return content('I don\'t recognize that command. Use /help to see what\'s available.');
 if(!availableNames.includes(name))return content('That command is currently disabled. Use /help for available commands.');
 if(i.type===3)return answerTrivia(db,id,i.data?.custom_id,now);
 if(name==='trivia')return trivia(db,id,i.id,now);
 if(name==='leaderboard'){
  const {rows}=await db.query('SELECT discord_id,count(*)::int AS score FROM discord_trivia WHERE correct GROUP BY discord_id ORDER BY score DESC,discord_id LIMIT 10');
  return content(rows.length?'**Trivia leaderboard:**\n'+rows.map((row,index)=>(index+1)+'. <@'+row.discord_id+'> — '+row.score).join('\n'):'No trivia scores yet. Be the first! Try /trivia.');
 }
 if(name==='unlink'){
  let removed=false;
  await withTransaction(db,async tx=>{
   const claim=await tx.query('INSERT INTO discord_deliveries(key) VALUES($1) ON CONFLICT DO NOTHING',['unlink:'+i.id]);
   if(claim.rowCount){
    await tx.query('DELETE FROM discord_oauth_states WHERE session_id IN (SELECT s.id FROM portal_sessions s JOIN discord_links d ON d.person_id=s.person_id WHERE d.discord_id=$1)',[id]);
    const result=await tx.query('UPDATE discord_links SET person_id=NULL,checked_at=NULL WHERE discord_id=$1 AND person_id IS NOT NULL',[id]);
    removed=!!result.rowCount;
   }
  });
  return content(removed?'Your Discord account is disconnected. Your TMC-assigned roles will be removed shortly.':'Your Discord account isn\'t currently connected.');
 }
 const person=personalCommands.has(name)||name==='link'?await linkedPerson(db,id):null;
 const result=await sharedCommand(db,{name,now,person,linkUrl:redirect+'?discord=connect',commandPrefix:'/',dateText:dateTag,availableNames,fetcher});
 return result?content(result.message,result.links.flatMap(link=>button(link.label,link.url))):content('I don\'t recognize that command. Use /help to see what\'s available.');
}
function limitWork(work,ms,fallback){
 let timer;
 return Promise.race([work,new Promise(resolve=>{timer=setTimeout(()=>resolve(fallback),ms);})]).finally(()=>clearTimeout(timer));
}
async function completeDeferred(request,application,token,result){
 const path='/webhooks/'+application+'/'+encodeURIComponent(token)+'/messages/@original';
 for(let attempt=0;;attempt++){
  try{return await request(path,{method:'PATCH',body:result,authorization:null,maxWait:30000});}
  catch(error){
   // An acknowledged response may not yet be visible. Never retry an invalid webhook/interaction token.
   if(error.status!==404||error.discordCode!==10008||attempt>=2)throw error;
   await new Promise(resolve=>setTimeout(resolve,200*2**attempt));
  }
 }
}
function registerDiscord(app,{getPool,session,requireMember,requireAdmin,initDb,config=configuration(),fetcher=fetch}){
 registerCommandSettings(app,{platform:'discord',getPool,session,requireMember,requireAdmin});
 app.get('/api/account/discord',session,requireMember,async(req,res)=>{
  if(!config)return res.json({available:false,linked:false});
  const {rows}=await getPool().query('SELECT 1 FROM discord_links WHERE person_id=$1',[req.user.personId]);
  res.json({available:true,enabled:await integrationEnabled(getPool(),'discord'),linked:!!rows.length});
 });
 if(!config)return;
 const request=discordRequest(config,fetcher,{cooldowns}),guild='/guilds/'+config.guild,recent=new Map();
 app.post('/discord/interactions',express.raw({type:'application/json',limit:'64kb'}),async(req,res)=>{
  const ts=req.get('x-signature-timestamp')||'',sig=req.get('x-signature-ed25519')||'';
  if(!Buffer.isBuffer(req.body)||!/^\d+$/.test(ts)||Math.abs(Date.now()/1000-Number(ts))>300||!/^[a-f0-9]{128}$/i.test(sig)||!verify(null,Buffer.concat([Buffer.from(ts),req.body]),config.key,Buffer.from(sig,'hex')))return res.sendStatus(401);
  let i;try{i=JSON.parse(req.body);}catch{return res.sendStatus(400);}
  if(!i||typeof i!=='object'||Array.isArray(i))return res.sendStatus(400);
  if(i.type===1)return res.json({type:1});
  if(i.application_id!==config.application||i.guild_id!==config.guild||!snowflake(i.member?.user?.id)||!snowflake(i.id)||![2,3].includes(i.type)||typeof i.token!=='string'||!i.token)return res.sendStatus(400);
  const receivedAt=Date.now();
  for(const [id,entry] of recent)if(entry.expires<=receivedAt)recent.delete(id);
  const interactionKey=i.id+':'+i.member.user.id;
  let entry=recent.get(interactionKey);
  if(!entry){
   const work=(async()=>{
    try{await initDb();if(!await integrationEnabled(getPool(),'discord'))return content('The Discord bot is paused. Please try again later.');return await command(getPool(),i,new Date(receivedAt),fetcher);}
    catch(error){console.error('Discord command failed:',error.code||error.name);return content('I couldn\'t complete that command right now. Please try again shortly.');}
   })();
   entry={expires:receivedAt+300000,work:limitWork(work,20000,content('That command is taking longer than expected. Please try again shortly.'))};
   recent.set(interactionKey,entry);
   if(recent.size>500)recent.delete(recent.keys().next().value);
  }
  const result=await limitWork(entry.work,1000,null);
  if(result)return res.json({type:4,data:{...result,flags:64}});
  const acknowledged=new Promise(resolve=>{
   res.once('finish',()=>resolve(true));
   res.once('close',()=>resolve(res.writableFinished));
  });
  res.json({type:5,data:{flags:64}});
  if(!await acknowledged)return;
  try{const result=await entry.work;await completeDeferred(request,config.application,i.token,await integrationEnabled(getPool(),'discord')?result:content('The Discord bot is paused. Please try again later.'));}
  catch(error){console.error('Discord response failed:',error.status||error.name,error.discordCode||'',Date.now()-receivedAt+'ms');}
 });
 app.post('/api/account/discord/start',express.json({limit:'2kb'}),session,requireMember,async(req,res)=>{
  await requireIntegrationEnabled(getPool(),'discord');
  const state=randomBytes(32).toString('hex');
  await getPool().query('DELETE FROM discord_oauth_states WHERE expires_at<=NOW() OR session_id=$1',[req.user.sid]);
  await getPool().query("INSERT INTO discord_oauth_states VALUES($1,$2,NOW()+INTERVAL '10 minutes')",[hash(state),req.user.sid]);
  const params=new URLSearchParams({client_id:config.application,response_type:'code',scope:'identify',redirect_uri:redirect,state,prompt:'consent'});
  res.json({url:'https://discord.com/oauth2/authorize?'+params});
 });
 app.post('/api/account/discord/finish',express.json({limit:'4kb'}),session,requireMember,async(req,res)=>{
  await requireIntegrationEnabled(getPool(),'discord');
  const {state,code}=req.body||{};
  if(typeof state!=='string'||!/^[a-f0-9]{64}$/.test(state)||typeof code!=='string'||!code||code.length>512)throw problem('That Discord connection request is invalid. Please start again.');
  const digest=hash(state);
  const pending=await getPool().query('SELECT 1 FROM discord_oauth_states WHERE digest=$1 AND session_id=$2 AND expires_at>NOW()',[digest,req.user.sid]);
  if(!pending.rows.length)throw problem('Your Discord connection request expired. Please try connecting again.');
  let user,member;
  try{
   const tokenResponse=await fetcher(apiOrigin+'/oauth2/token',{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams({client_id:config.application,client_secret:config.secret,grant_type:'authorization_code',code,redirect_uri:redirect}),redirect:'error',signal:AbortSignal.timeout(5000)});
   if(!tokenResponse.ok)throw Object.assign(Error('Token exchange failed.'),{status:tokenResponse.status});
   const token=await tokenResponse.json();
   if(typeof token.access_token!=='string'||!token.access_token)throw Error('Invalid token.');
   user=await request('/users/@me',{authorization:'Bearer '+token.access_token});
   if(!snowflake(user?.id))throw Error('Invalid user.');
   member=await request(guild+'/members/'+user.id,{missingCode:10007});
  }catch(error){
   console.error('Discord authorization failed:',error.status||error.name,error.discordCode||'');
   await getPool().query('DELETE FROM discord_oauth_states WHERE digest=$1 AND session_id=$2',[digest,req.user.sid]);
   throw problem('I couldn\'t verify your Discord account right now. Please try connecting again.',503);
  }
  if(!member||!Array.isArray(member.roles)||member.pending||user.bot||member.user?.bot||member.user&&member.user.id!==user.id){
   await getPool().query('DELETE FROM discord_oauth_states WHERE digest=$1 AND session_id=$2',[digest,req.user.sid]);
   throw problem('Please join the official TMC Discord server and complete its membership screening before connecting your account.',403);
  }
  try{
   await withTransaction(getPool(),async db=>{
    const {rows:[person]}=await db.query('SELECT p.id FROM people p JOIN portal_sessions s ON s.person_id=p.id WHERE p.id=$1 AND p.credential_version=$2 AND p.is_active AND p.password_hash IS NOT NULL AND s.id=$3 AND s.expires_at>NOW() FOR UPDATE OF p,s',[req.user.personId,req.user.version,req.user.sid]);
    if(!person)throw problem('Please sign in again.',401);
    await requireIntegrationEnabled(db,'discord');
    const consumed=await db.query('DELETE FROM discord_oauth_states WHERE digest=$1 AND session_id=$2 AND expires_at>NOW()',[digest,req.user.sid]);
    if(!consumed.rowCount)throw problem('Your Discord connection request expired. Please try connecting again.');
    await db.query('INSERT INTO discord_links(discord_id,person_id) VALUES($1,$2)',[user.id,person.id]);
   });
  }catch(error){
   await getPool().query('DELETE FROM discord_oauth_states WHERE digest=$1 AND session_id=$2',[digest,req.user.sid]);
   if(error.code==='23505')throw problem('An account is already connected or being disconnected. Try again once it has been disconnected.',409);
   throw error;
  }
  res.json({available:true,linked:true});
 });
 app.delete('/api/account/discord',session,requireMember,async(req,res)=>{
  await withTransaction(getPool(),async db=>{
   await db.query('SELECT id FROM people WHERE id=$1 FOR UPDATE',[req.user.personId]);
   await db.query('DELETE FROM discord_oauth_states WHERE session_id IN (SELECT id FROM portal_sessions WHERE person_id=$1)',[req.user.personId]);
   await db.query('UPDATE discord_links SET person_id=NULL,checked_at=NULL WHERE person_id=$1',[req.user.personId]);
  });
  res.json({available:true,enabled:await integrationEnabled(getPool(),'discord'),linked:false});
 });
 app.post('/api/admin/discord/sync-commands',session,requireMember,requireAdmin,async(req,res)=>{
  const {rows:[actor]}=await getPool().query('SELECT p.id FROM people p JOIN portal_sessions s ON s.person_id=p.id WHERE p.id=$1 AND p.credential_version=$2 AND p.is_active AND p.is_admin AND p.password_hash IS NOT NULL AND s.id=$3 AND s.expires_at>NOW()',[req.user.personId,req.user.version,req.user.sid]);
  if(!actor)throw problem('Administrator access required.',403);
  try{res.json(await syncDiscordCommands(config,request));}
  catch(error){console.error('Discord command synchronization failed:',error.status||error.name);throw problem('Unable to synchronize commands. Check the Discord setup and try again.',503);}
 });
 app.get('/api/admin/discord',session,requireMember,requireAdmin,async(req,res)=>{
  const [{rows:[count]},configSettings]=await Promise.all([getPool().query('SELECT count(person_id)::int AS linked,count(*) FILTER(WHERE person_id IS NULL)::int AS disconnecting FROM discord_links'),settings(getPool())]);
  let channels=[],roles=[],online=true;
  try{
   const metadata=await guildMetadata(request,config);
   channels=metadata.channels.filter(row=>[0,5].includes(row.type)).map(({id,name})=>({id,name}));
   roles=metadata.roles.map(({id,name,eligible,reason})=>({id,name,eligible,reason}));
  }catch{online=false;}
  res.json({available:true,enabled:await integrationEnabled(getPool(),'discord'),online,...count,settings:configSettings,channels,roles,positions:positionRoles.map(({name,slug})=>({name,key:'positionRole_'+slug}))});
 });
 app.patch('/api/admin/discord',express.json({limit:'4kb'}),session,requireMember,requireAdmin,async(req,res)=>{
  const next=validatedConfig(req.body);
  let metadata;
  try{metadata=await guildMetadata(request,config);}
  catch(error){
   console.error('Discord settings metadata failed:',error.status||error.name,error.discordCode||'');
   // Discord credentials are unrelated to the administrator's portal session.
   throw problem('Unable to reach Discord. Try again later.',503);
  }
  const {channels,roles}=metadata;
  for(const channel of [next.verseChannel,next.eventsChannel].filter(Boolean))if(!channels.some(row=>row.id===channel&&[0,5].includes(row.type)))throw problem('Choose a text channel in the official server.');
  for(const id of [next.memberRole,next.leaderRole,...Object.keys(positionFields).map(key=>next[key])].filter(Boolean)){
   const role=roles.find(row=>row.id===id);
   if(!role?.eligible)throw problem(role?role.name+': '+role.reason:'Choose a role from the official Discord server.');
  }
  await withTransaction(getPool(),async db=>{
   // The remote lookup may have taken time. Recheck authorization immediately before writing.
   const {rows:[actor]}=await db.query('SELECT p.id FROM people p JOIN portal_sessions s ON s.person_id=p.id WHERE p.id=$1 AND p.credential_version=$2 AND p.is_active AND p.is_admin AND p.password_hash IS NOT NULL AND s.id=$3 AND s.expires_at>NOW() FOR SHARE OF p,s',[req.user.personId,req.user.version,req.user.sid]);
   if(!actor)throw problem('Administrator access required.',403);
   await db.query('INSERT INTO discord_settings(config) VALUES($1) ON CONFLICT(singleton) DO UPDATE SET config=EXCLUDED.config',[JSON.stringify(next)]);
  });
  res.json({settings:next});
 });
}
// Allow non-administrative participation and creation of a member's own content.
// Management, moderation, audit/analytics, and unknown permission bits remain blocked.
const participationPermissions=[0,6,8,9,10,11,12,14,15,16,17,18,20,21,25,26,31,32,35,36,37,38,39,42,43,44,45,46,48,49,50]
 .reduce((mask,bit)=>mask|(1n<<BigInt(bit)),0n);
const participationOnly=value=>typeof value==='string'&&/^\d+$/.test(value)&&(BigInt(value)&~participationPermissions)===0n;
function roleEligibility(role,channels,guild,botPosition){
 const reasons=[];
 if(!snowflake(role?.id)||role.id===guild)return {eligible:false,reason:'Default server role cannot be assigned.'};
 if(role.managed)reasons.push('Managed by Discord or another integration');
 if(!Number.isInteger(botPosition)||!Number.isInteger(role.position))reasons.push('Role hierarchy could not be verified');
 else if(role.position>=botPosition)reasons.push('At or above the bot’s highest role');
 if(!participationOnly(role.permissions))reasons.push('Has restricted server permissions');
 if(!channels.every(channel=>(channel.permission_overwrites||[]).every(overwrite=>
  overwrite.type!==0||overwrite.id!==role.id||participationOnly(overwrite.allow))))reasons.push('Has restricted permissions in a channel');
 return {eligible:!reasons.length,reason:reasons.join('; ')};
}
async function guildMetadata(request,config){
 const guild='/guilds/'+config.guild;
 const [channels,roles,bot]=await Promise.all([request(guild+'/channels'),request(guild+'/roles'),request(guild+'/members/'+config.application)]);
 if(!Array.isArray(channels)||!Array.isArray(roles)||!Array.isArray(bot?.roles))throw Error('Discord guild metadata is unavailable.');
 const botPosition=Math.max(0,...roles.filter(role=>bot.roles.includes(role.id)).map(role=>role.position));
 return {channels,roles:roles.filter(role=>role.id!==config.guild).sort((a,b)=>b.position-a.position||a.name.localeCompare(b.name)).map(role=>({...role,...roleEligibility(role,channels,config.guild,botPosition)}))};
}
function desiredRoles(person,config){
 if(!person?.is_active||!person.has_password)return [];
 const member=person.portal_type==='leadership'||person.other_label==='member';
 return [...new Set([member?config.memberRole:'',person.portal_type==='leadership'?config.leaderRole:'',...(person.portal_type==='leadership'?positionRoles.filter(role=>person.roles?.includes(role.name)).map(role=>config['positionRole_'+role.slug]):[])].filter(Boolean))];
}
async function syncRoles(db,request,config,preferences){
 const guild='/guilds/'+config.guild;
 const {rows}=await db.query('SELECT d.discord_id,p.is_active,p.password_hash IS NOT NULL AS has_password,p.portal_type,p.other_label,p.roles FROM discord_links d LEFT JOIN people p ON p.id=d.person_id ORDER BY d.checked_at NULLS FIRST,d.discord_id LIMIT 10');
 if(!rows.length)return;
 let safeRoles=null;
 if(preferences.memberRole||preferences.leaderRole||Object.keys(positionFields).some(key=>preferences[key])){
  try{safeRoles=new Set((await guildMetadata(request,config)).roles.filter(role=>role.eligible).map(role=>role.id));}
  catch(error){console.error('Discord role metadata unavailable:',error.status||error.name);}
 }else safeRoles=new Set();
 for(const row of rows){
  const id=row.discord_id;
  try{
   const candidates=desiredRoles(row,preferences).filter(role=>safeRoles?.has(role));
   // Persist possible grants before the remote mutation so a crash cannot orphan a role.
   await db.query('UPDATE discord_links SET managed_roles=ARRAY(SELECT DISTINCT unnest(managed_roles||$2::text[])),checked_at=NOW() WHERE discord_id=$1',[id,candidates]);
   await withTransaction(db,async tx=>{
    const {rows:[link]}=await tx.query('SELECT * FROM discord_links WHERE discord_id=$1 FOR UPDATE',[id]);
    if(!link)return;
    const {rows:[person]}=link.person_id?await tx.query('SELECT is_active,password_hash IS NOT NULL AS has_password,portal_type,other_label,roles FROM people WHERE id=$1 FOR SHARE',[link.person_id]):{rows:[]};
    const member=await request(guild+'/members/'+id,{missingCode:10007});
    if(!member){await tx.query('DELETE FROM discord_links WHERE discord_id=$1',[id]);return;}
    if(!Array.isArray(member.roles)||member.user&&member.user.id!==id)throw Error('Incomplete Discord member data.');
    const current=new Set(member.roles);
    const wanted=member.pending?[]:desiredRoles(person,preferences);
    // If metadata is temporarily unavailable, keep eligible existing grants but never add new ones.
    // Disconnects/demotions can still revoke known managed roles.
    const desired=wanted.filter(role=>link.managed_roles.includes(role)&&(safeRoles?safeRoles.has(role):current.has(role)));
    for(const role of link.managed_roles)if(current.has(role)&&!desired.includes(role))await request(guild+'/members/'+id+'/roles/'+role,{method:'DELETE'});
    for(const role of desired)if(!current.has(role))await request(guild+'/members/'+id+'/roles/'+role,{method:'PUT'});
    if(!person?.is_active||!person.has_password)await tx.query('DELETE FROM discord_links WHERE discord_id=$1',[id]);
    else await tx.query('UPDATE discord_links SET managed_roles=$2 WHERE discord_id=$1',[id,desired]);
   });
  }catch(error){console.error('Discord role synchronization failed:',error.status||error.code||error.name);}
 }
}
async function postOnce(db,request,channel,key,message){
 if(!await integrationEnabled(db,'discord'))return;
 const claim=await db.query('INSERT INTO discord_deliveries(key) VALUES($1) ON CONFLICT DO NOTHING',[key]);
 if(!claim.rowCount)return;
 if(!await integrationEnabled(db,'discord')){await db.query('DELETE FROM discord_deliveries WHERE key=$1',[key]);return;}
 try{await request('/channels/'+channel+'/messages',{method:'POST',body:{...content(message),nonce:hash(key).slice(0,24),enforce_nonce:true}});}
 catch(error){
  // A definite rejection can be retried. Ambiguous delivery must not be duplicated after a restart.
  if(error.status===429||error.status===403||error.status===404)await db.query('DELETE FROM discord_deliveries WHERE key=$1',[key]);
  throw error;
 }
}
async function tick(db,request,config,now=new Date()){
 const enabled=await integrationEnabled(db,'discord');
 const prefs=await settings(db),day=dayOf(now);
 await db.query('DELETE FROM discord_oauth_states WHERE expires_at<=NOW()');
 await db.query("DELETE FROM discord_deliveries WHERE key LIKE 'unlink:%' AND claimed_at<NOW()-INTERVAL '1 day'");
 if(enabled&&prefs.verseEnabled&&localTime(now).slice(11,16)>=prefs.verseTime){
  try{await postOnce(db,request,prefs.verseChannel,'verse:'+day,verse(now));}catch(error){console.error('Discord verse delivery failed:',error.status||error.name);}
 }
 if(enabled&&(prefs.eventsEnabled||prefs.remindersEnabled)){
  try{
   // Exclude claimed deliveries before limiting the batch so already-posted events cannot starve new ones.
   const {rows}=await db.query("SELECT a.title,a.starts_at,d.key,d.label FROM hub_activities a CROSS JOIN LATERAL (VALUES ('event:'||a.id||':'||a.schedule_revision,'Upcoming TMC event: ',$1::boolean AND a.updated_at>NOW()-INTERVAL '1 day'),('reminder:'||a.id||':'||a.schedule_revision,'TMC event reminder: ',$2::boolean AND a.starts_at<=NOW()+INTERVAL '1 day')) AS d(key,label,due) WHERE a.kind='event' AND a.published AND a.audience='all' AND a.review_status='approved' AND a.archived_at IS NULL AND a.starts_at>NOW() AND d.due AND NOT EXISTS(SELECT 1 FROM discord_deliveries WHERE key=d.key) ORDER BY a.starts_at,d.key LIMIT 30",[prefs.eventsEnabled,prefs.remindersEnabled]);
   for(const event of rows){
    await postOnce(db,request,prefs.eventsChannel,event.key,event.label+plain(event.title)+' — '+dateTag(event.starts_at)+'\nView event details: '+origin+'/events');
   }
  }catch(error){console.error('Discord event delivery failed:',error.status||error.code||error.name);}
 }
 await syncRoles(db,request,config,prefs);
}
function startDiscord(db,config=configuration()){
 if(!config)return ()=>{};
 const request=discordRequest(config,fetch,{cooldowns});
 if(process.env.DISCORD_SYNC_COMMANDS_ON_START==='true')void integrationEnabled(db,'discord').then(enabled=>enabled?syncDiscordCommands(config,request):null).then(result=>{if(result)console.log('Discord commands:',result.changed?'synchronized':'up to date',result.count);}).catch(error=>console.error('Discord command synchronization failed:',error.status||error.name));
 let running=false,stopped=false;
 const run=async()=>{
  if(running||stopped)return;
  running=true;
  try{await tick(db,request,config);}
  catch(error){console.error('Discord synchronization failed:',error.status||error.code||error.name);}
  finally{running=false;}
 };
 const timer=setInterval(run,60_000);timer.unref();
 void run();
 return ()=>{stopped=true;clearInterval(timer);};
}
module.exports={schema,commands,registerDiscord,startDiscord,configuration};

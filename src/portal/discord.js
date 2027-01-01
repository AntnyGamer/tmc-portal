'use strict';
const {activeAccountSql}=require('./permissions');
const {randomBytes,createHash,createPublicKey,verify}=require('node:crypto');
const express=require('express');
const {withTransaction}=require('../data/transaction');
const {problem,canManage}=require('./member-hub-common');
const {startPollingWorker}=require('../process-utils');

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
const {PORTAL_ORIGIN:origin,botActor,personalCommands,integrationEnabled,requireIntegrationEnabled,lockBotAdminSession,commandDescriptions,sharedCommand,listMemberTasks,listMemberEvents,listMemberPolls,verse,dayOf,localTime,plain,eventLocation,rsvpLabels,enabledCommands,registerCommandSettings,lockBotMemberSession}=require('./bot-commands');
const {completeTask}=require('./task-notifications');
const {respondToActivity}=require('./member-activities');
const {voteOnPoll}=require('./member-engagement');
const redirect=origin+'/settings';
const {discordRequest,syncCommands,snowflake}=require('./discord-api');
const {guildMetadata,guildRoles}=require('./discord-role-eligibility');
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
 ['General knowledge: How many sides does a hexagon have?',['Six','Five','Eight'],0],
 // Always append new questions to preserve stored index references in discord_trivia.
 ['Bible: How many books are in the Old Testament (Protestant canon)?',['39','27','50'],0],
 ['History: Which city served as the first capital of the United States under the Constitution?',['Philadelphia','New York City','Washington, D.C.'],1],
 ['General knowledge: Which gas do plants absorb during photosynthesis?',['Oxygen','Nitrogen','Carbon dioxide'],2],
 ['Bible: Which river was Jesus baptized in?',['Jordan','Nile','Euphrates'],0],
 ['Morality: Which cardinal virtue concerns wise judgment and foresight?',['Justice','Prudence','Courage'],1],
 ['History: In what year did the Magna Carta get sealed?',['1066','1492','1215'],2],
 ['General knowledge: What is the chemical symbol for gold?',['Au','Ag','Gd'],0],
 ['Bible: Who wrote the majority of the New Testament epistles?',['Peter','Paul','Luke'],1],
 ['History: Who invented the movable-type printing press in Europe?',['Galileo','Isaac Newton','Johannes Gutenberg'],2],
 ['General knowledge: How many continents are on Earth?',['Seven','Six','Eight'],0],
 ['Bible: Which Old Testament king was known for his wisdom and built the first temple?',['David','Solomon','Saul'],1],
 ['History: Which document begins with "We the People"?',['Declaration of Independence','Mayflower Compact','US Constitution'],2],
 ['General knowledge: What is the boiling point of water at sea level in Fahrenheit?',['212°F','100°F','180°F'],0],
 ['Bible: What was the first miracle recorded in the Gospel of John?',['Healing a blind man','Turning water into wine','Feeding the five thousand'],1],
 ['History: Which ancient wonder stood at the harbor of Alexandria?',['Colossus','Hanging Gardens','Lighthouse'],2],
 ['General knowledge: Which ocean is the smallest?',['Arctic','Indian','Atlantic'],0],
 ['Bible: Which Gospel is the shortest?',['Matthew','Mark','Luke'],1],
 ['History: Which year did the Apollo 11 Moon landing happen?',['1965','1972','1969'],2],
 ['General knowledge: How many degrees are in a right angle?',['90','180','45'],0],
 ['Bible: Which apostle denied Jesus three times before the rooster crowed?',['Thomas','Peter','Andrew'],1]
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
const messageLimit=1900;
const content=(message,components=[])=>({content:message.slice(0,messageLimit),components,allowed_mentions:{parse:[]}});
const button=(label,url)=>[{type:1,components:[{type:2,style:5,label,url}]}];
const dateTag=value=>'<t:'+Math.floor(new Date(value).getTime()/1000)+':f>';
const linkedPerson=async(db,id)=>(await db.query(`SELECT p.id,p.name,p.roles,p.portal_type,p.other_label,p.is_admin,p.extra_permissions FROM discord_links d JOIN people p ON p.id=d.person_id WHERE d.discord_id=$1 AND ${activeAccountSql('p')}`,[id])).rows[0];
const triviaButtons=(roundId,answers,{selected=null,correct=null,disabled=false}={})=>[{type:1,components:answers.map((answer,index)=>({
 type:2,
 style:disabled?(index===correct?3:index===selected?4:2):2,
 label:answer,
 custom_id:'quiz:'+roundId+':'+index,
 ...(disabled?{disabled:true}:{})
}))}];
async function trivia(db,id,round,now){
 const day=dayOf(now),index=(Math.floor(Date.parse(day+'T00:00:00Z')/86400000)+parseInt(hash(id).slice(0,8),16))%questions.length;
 await db.query('INSERT INTO discord_trivia(discord_id,day,question,round_id) VALUES($1,$2,$3,$4) ON CONFLICT(discord_id,day) DO NOTHING',[id,day,index,round]);
 const {rows:[row]}=await db.query('SELECT question,round_id,correct FROM discord_trivia WHERE discord_id=$1 AND day=$2',[id,day]);
 if(row.correct!==null)return content('You already answered today’s question. Try again tomorrow.');
 const [question,answers]=questions[row.question];
 return content('Daily trivia:\n'+question,triviaButtons(row.round_id,answers));
}
async function currentStreak(db,id,day){
 const {rows:[row]}=await db.query(`WITH days AS (
  SELECT DISTINCT day FROM discord_trivia WHERE discord_id=$1 AND correct
 ), runs AS (
  SELECT day,day-(ROW_NUMBER() OVER (ORDER BY day))::int AS grp FROM days
 )
 SELECT COALESCE((SELECT count(*)::int FROM runs WHERE grp=(SELECT grp FROM runs WHERE day IN ($2::date,$2::date-1) ORDER BY day DESC LIMIT 1)),0) AS streak`,[id,day]);
 return row?.streak||0;
}
async function answerTrivia(db,id,customId,now){
 const match=/^quiz:([1-9]\d{16,19}):([0-2])$/.exec(customId||'');
 if(!match)return content('That trivia question is no longer available. Try /trivia for today\'s question.');
 const day=dayOf(now);
 const {rows:[row]}=await db.query('SELECT question FROM discord_trivia WHERE discord_id=$1 AND day=$2 AND round_id=$3 AND correct IS NULL',[id,day,match[1]]);
 if(!row)return content('This question has expired or you\'ve already answered it. Try /trivia.');
 const [question,answers,correct]=questions[row.question],selected=Number(match[2]),right=selected===correct;
 const result=await db.query('UPDATE discord_trivia SET correct=$4 WHERE discord_id=$1 AND day=$2 AND round_id=$3 AND correct IS NULL',[id,day,match[1],right]);
 if(!result.rowCount)return content('You\'ve already answered this question.');
 const streak=right?await currentStreak(db,id,day):0;
 const note=right?'Correct! You earned 1 point.'+(streak>=2?' Streak: '+streak+' days.':''):'Good try! The correct answer is '+answers[correct]+'.';
 return content('Daily trivia:\n'+question+'\n\n'+note,triviaButtons(match[1],answers,{selected,correct,disabled:true}));
}
async function withLinkedActor(db,id,prompt,work){
 const person=await linkedPerson(db,id);
 if(!person)return content(prompt,button('Connect account',redirect+'?discord=connect'));
 return work(person,botActor(person));
}
const linkButtons=links=>links.flatMap(link=>button(link.label,link.url));
function listResponse({message,links},notice,components,prompt=''){
 let body=notice?notice+'\n\n'+message:message;
 // Keep the action and its subject together. List entries are single lines.
 if(body.length+prompt.length>messageLimit){
  const more='\n… See the portal for the full list.';
  const end=body.lastIndexOf('\n',messageLimit-prompt.length-more.length);
  body=body.slice(0,end)+more;
 }
 return content(body+prompt,[...components,...linkButtons(links)]);
}
async function tasksResponse(db,person,notice=''){
 const list=await listMemberTasks(db,person,{dateText:dateTag});
 const completable=list.rows.filter(row=>!row.blocked&&row.goal_count==null).slice(0,5);
 const components=completable.length?[{type:1,components:completable.map(row=>({type:2,style:2,label:('Done: '+plain(row.title,65)).slice(0,80),custom_id:'done:'+row.id}))}]:[];
 return listResponse(list,notice,components);
}
const completeTaskAction=(db,id,customId)=>{
 const match=/^done:([1-9]\d{0,17})$/.exec(customId||'');
 if(!match)return content('That task action is no longer available. Try /tasks.');
 return withLinkedActor(db,id,'To use this command, connect your TMC account with /link.',async person=>{
  const done=await withTransaction(db,tx=>completeTask(tx,match[1],person.id));
  return tasksResponse(db,person,done.rowCount?'Marked complete!':'That task is already completed or can\'t be marked done here.');
 });
};
const rsvpButtons=({id,schedule_revision:revision,response:current},publicPost=false)=>[{type:1,components:['going','maybe','declined'].map(value=>({
 type:2,
 style:publicPost?(value==='going'?3:2):(current===value?(value==='going'?3:value==='maybe'?1:4):2),
 label:rsvpLabels[value],
 // Unversioned buttons from existing posts are valid only for the original schedule.
 custom_id:(publicPost?'rsvpp:':'rsvp:')+id+':'+value+(revision>1?':'+revision:'')
}))}];
async function eventsResponse(db,person,notice=''){
 const list=await listMemberEvents(db,person,{dateText:dateTag});
 const event=list.rows[0];
 return listResponse(list,notice,event?rsvpButtons(event):[],event?'\n\nRSVP for '+plain(event.title)+':':'');
}
const rsvpAction=(db,id,customId)=>{
 const match=/^(rsvpp?):([1-9]\d{0,17}):(going|maybe|declined)(?::([1-9]\d{0,9}))?$/.exec(customId||'');
 if(!match)return content('That RSVP action is no longer available. Try /events.');
 const publicPost=match[1]==='rsvpp',eventId=match[2],requested=match[3];
 return withLinkedActor(db,id,'To RSVP, connect your TMC account with /link.',async(person,actor)=>{
  try{
   const result=await withTransaction(db,tx=>respondToActivity(tx,actor,eventId,'event',requested,{
    manage:canManage(actor,'events'),expectedScheduleRevision:Number(match[4]||1)
   }));
   const notice='RSVP saved: '+plain(result.title)+' — '+rsvpLabels[result.response]+'.';
   return publicPost?content(notice,button('View events',origin+'/events')):eventsResponse(db,person,notice);
  }catch(error){
   if(error?.status>=400&&error.status<500)return publicPost?content(error.message):eventsResponse(db,person,error.message);
   throw error;
  }
 });
};
function pollButtons(poll){
 // A vote is final. Fall back to the portal if the labels would be ambiguous.
 const labels=poll.options.map(option=>plain(option,130));
 if(labels.some(label=>!label||label.length>80)||new Set(labels.map(label=>label.toLowerCase())).size!==labels.length)return [];
 const buttons=labels.map((label,index)=>({type:2,style:2,label,custom_id:'poll:'+poll.id+':'+index}));
 const rows=[];
 for(let i=0;i<buttons.length;i+=5)rows.push({type:1,components:buttons.slice(i,i+5)});
 return rows;
}
async function pollsResponse(db,person,notice=''){
 const list=await listMemberPolls(db,person);
 const votable=list.rows.find(row=>row.option_index==null);
 const components=votable?pollButtons(votable):[];
 const prompt=!votable?'':components.length?'\n\nVote on '+plain(votable.question)+':':'\n\nOpen the portal to see the full choices and vote.';
 return listResponse(list,notice,components,prompt);
}
const pollVoteAction=(db,id,customId)=>{
 const match=/^poll:([1-9]\d{0,17}):([0-7])$/.exec(customId||'');
 if(!match)return content('That poll action is no longer available. Try /polls.');
 return withLinkedActor(db,id,'To vote, connect your TMC account with /link.',async(person,actor)=>{
  try{
   const result=await withTransaction(db,tx=>voteOnPoll(tx,actor,match[1],Number(match[2]),canManage(actor,'engagement')));
   return pollsResponse(db,person,'Vote recorded for '+plain(result.question)+'!');
  }catch(error){
   if(error?.status>=400&&error.status<500)return pollsResponse(db,person,error.message);
   throw error;
  }
 });
};
// Shared personalCommands imported from bot-commands.
async function command(db,i,now=new Date(),fetcher=fetch){
 const id=i.member.user.id;
 const customId=i.type===3&&typeof i.data?.custom_id==='string'?i.data.custom_id:'';
 const isDoneButton=customId.startsWith('done:');
 const isPublicRsvp=customId.startsWith('rsvpp:');
 const isRsvpButton=isPublicRsvp||customId.startsWith('rsvp:');
 const isPollButton=customId.startsWith('poll:');
 const name=i.type===3?(isDoneButton?'tasks':isRsvpButton?'events':isPollButton?'polls':'trivia'):i.data?.name;
 const availableNames=await enabledCommands(db,'discord');
 if(!Object.hasOwn(commandDescriptions,name))return content('I don\'t recognize that command. Use /help to see what\'s available.');
 if(!isPublicRsvp&&!availableNames.includes(name))return content('That command is currently disabled. Use /help for available commands.');
 if(i.type===3)return isDoneButton?completeTaskAction(db,id,customId):isRsvpButton?rsvpAction(db,id,customId):isPollButton?pollVoteAction(db,id,customId):answerTrivia(db,id,customId,now);
 if(name==='trivia')return trivia(db,id,i.id,now);
 if(name==='leaderboard'){
  const {rows}=await db.query("SELECT discord_id,count(*)::int AS score,count(*) FILTER (WHERE day>=date_trunc('month',$1::date)::date)::int AS month_score FROM discord_trivia WHERE correct GROUP BY discord_id ORDER BY score DESC,month_score DESC,discord_id LIMIT 10",[dayOf(now)]);
  return content(rows.length?'**Trivia leaderboard:**\n'+rows.map((row,index)=>(index+1)+'. <@'+row.discord_id+'> — '+row.score+(row.month_score?' ('+row.month_score+' this month)':'')).join('\n'):'No trivia scores yet. Be the first! Try /trivia.');
 }
 if(name==='unlink'){
  let removed=false;
  await withTransaction(db,async tx=>{
   const claim=await tx.query('INSERT INTO discord_deliveries(key) VALUES($1) ON CONFLICT DO NOTHING',['unlink:'+i.id]);
   if(claim.rowCount){
    // Lock people before discord_links to match DELETE /api/account/discord and syncRoles.
    const {rows:[existing]}=await tx.query('SELECT person_id FROM discord_links WHERE discord_id=$1',[id]);
    if(existing?.person_id)await tx.query('SELECT id FROM people WHERE id=$1 FOR UPDATE',[existing.person_id]);
    await tx.query('DELETE FROM discord_oauth_states WHERE session_id IN (SELECT s.id FROM portal_sessions s JOIN discord_links d ON d.person_id=s.person_id WHERE d.discord_id=$1)',[id]);
    const result=await tx.query('UPDATE discord_links SET person_id=NULL,checked_at=NULL WHERE discord_id=$1 AND person_id IS NOT NULL',[id]);
    removed=!!result.rowCount;
   }
  });
  return content(removed?'Your Discord account is disconnected. Your TMC-assigned roles will be removed shortly.':'Your Discord account isn\'t currently connected.');
 }
 const person=personalCommands.has(name)||name==='link'?await linkedPerson(db,id):null;
 if(name==='tasks'&&person)return tasksResponse(db,person);
 if(name==='events'&&person)return eventsResponse(db,person);
 if(name==='polls'&&person)return pollsResponse(db,person);
 const result=await sharedCommand(db,{name,now,person,linkUrl:redirect+'?discord=connect',commandPrefix:'/',dateText:dateTag,availableNames,fetcher});
 return result?content(result.message,linkButtons(result.links)):content('I don\'t recognize that command. Use /help to see what\'s available.');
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
  const updateInPlace=i.type===3&&!(typeof i.data?.custom_id==='string'&&i.data.custom_id.startsWith('rsvpp:'));
  const result=await limitWork(entry.work,1000,null);
  if(result)return res.json(updateInPlace?{type:7,data:result}:{type:4,data:{...result,flags:64}});
  const acknowledged=new Promise(resolve=>{
   res.once('finish',()=>resolve(true));
   res.once('close',()=>resolve(res.writableFinished));
  });
  res.json(updateInPlace?{type:6}:{type:5,data:{flags:64}});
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
  const clearState=()=>getPool().query('DELETE FROM discord_oauth_states WHERE digest=$1 AND session_id=$2',[digest,req.user.sid]);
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
   await clearState();
   throw problem('I couldn\'t verify your Discord account right now. Please try connecting again.',503);
  }
  if(!member||!Array.isArray(member.roles)||member.pending||user.bot||member.user?.bot||member.user&&member.user.id!==user.id){
   await clearState();
   throw problem('Please join the official TMC Discord server and complete its membership screening before connecting your account.',403);
  }
  try{
   await withTransaction(getPool(),async db=>{
    const person=await lockBotMemberSession(db,req.user);
    await requireIntegrationEnabled(db,'discord');
    const consumed=await db.query('DELETE FROM discord_oauth_states WHERE digest=$1 AND session_id=$2 AND expires_at>NOW()',[digest,req.user.sid]);
    if(!consumed.rowCount)throw problem('Your Discord connection request expired. Please try connecting again.');
    await db.query('INSERT INTO discord_links(discord_id,person_id) VALUES($1,$2)',[user.id,person.id]);
   });
  }catch(error){
   await clearState();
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
  await lockBotAdminSession(getPool(),req.user,{forShare:true});
  try{res.json(await syncDiscordCommands(config,request));}
  catch(error){
   console.error('Discord command synchronization failed:',error.status||error.code||error.name);
   if(error.code==='unmanaged_commands')throw problem('Unrelated slash commands exist in this Discord server. Review or remove them before syncing.',409);
   if(error.status===403)throw problem('Discord refused command synchronization. Verify the bot has applications.commands access in this server.',503);
   if(error.status===429)throw problem('Discord is rate limiting command synchronization. Wait a moment and try again.',429);
   throw problem('Unable to synchronize commands. Check the Discord setup and try again.',503);
  }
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
   await lockBotAdminSession(db,req.user,{forShare:true});
   await db.query('INSERT INTO discord_settings(config) VALUES($1) ON CONFLICT(singleton) DO UPDATE SET config=EXCLUDED.config',[JSON.stringify(next)]);
  });
  res.json({settings:next});
 });
}
function desiredRoles(person,config){
 if(!person?.is_active||!person.has_password)return [];
 const member=person.portal_type==='leadership'||person.other_label==='member';
 return [...new Set([member?config.memberRole:'',person.portal_type==='leadership'?config.leaderRole:'',...(person.portal_type==='leadership'?positionRoles.filter(role=>person.roles?.includes(role.name)).map(role=>config['positionRole_'+role.slug]):[])].filter(Boolean))];
}
async function syncRoles(db,request,config,preferences){
 const guild='/guilds/'+config.guild;
 const {rows}=await db.query('SELECT d.discord_id FROM discord_links d ORDER BY d.checked_at NULLS FIRST,d.discord_id LIMIT 20');
 if(!rows.length)return;
 let assignableRoles=null;
 if(preferences.memberRole||preferences.leaderRole||Object.keys(positionFields).some(key=>preferences[key])){
  try{assignableRoles=new Set((await guildRoles(request,config)).filter(role=>role.eligible).map(role=>role.id));}
  catch(error){console.error('Discord role metadata unavailable:',error.status||error.name);}
 }else assignableRoles=new Set();
 const samePerson=(a,b)=>(a==null?null:String(a))===(b==null?null:String(b));
 for(const row of rows){
  const id=row.discord_id;
  try{
   // Phase 1: short transaction with canonical lock order (people -> discord_links).
   // Persist candidate grants before any remote mutation so a crash cannot orphan a role.
   const snapshot=await withTransaction(db,async tx=>{
    const {rows:[peek]}=await tx.query('SELECT person_id FROM discord_links WHERE discord_id=$1',[id]);
    if(!peek)return null;
    const {rows:[person]}=peek.person_id?await tx.query('SELECT is_active,password_hash IS NOT NULL AS has_password,portal_type,other_label,roles FROM people WHERE id=$1 FOR SHARE',[peek.person_id]):{rows:[]};
    const {rows:[link]}=await tx.query('SELECT person_id,managed_roles FROM discord_links WHERE discord_id=$1 FOR UPDATE',[id]);
    if(!link||!samePerson(link.person_id,peek.person_id))return null;
    const candidates=desiredRoles(person,preferences).filter(role=>assignableRoles?.has(role));
    const {rows:[updated]}=await tx.query('UPDATE discord_links SET managed_roles=ARRAY(SELECT DISTINCT unnest(managed_roles||$2::text[])),checked_at=NOW() WHERE discord_id=$1 RETURNING managed_roles',[id,candidates]);
    return {personId:link.person_id,person,managedRoles:updated.managed_roles};
   });
   if(!snapshot)continue;
   // Phase 2: perform Discord HTTP calls outside DB transactions so pool connections stay free.
   const member=await request(guild+'/members/'+id,{missingCode:10007});
   if(!member){
    await withTransaction(db,async tx=>{
     if(snapshot.personId)await tx.query('SELECT id FROM people WHERE id=$1 FOR SHARE',[snapshot.personId]);
     const {rows:[link]}=await tx.query('SELECT person_id FROM discord_links WHERE discord_id=$1 FOR UPDATE',[id]);
     if(link&&samePerson(link.person_id,snapshot.personId))await tx.query('DELETE FROM discord_links WHERE discord_id=$1',[id]);
    });
    continue;
   }
   if(!Array.isArray(member.roles)||member.user&&member.user.id!==id)throw Error('Incomplete Discord member data.');
   const current=new Set(member.roles);
   const wanted=member.pending?[]:desiredRoles(snapshot.person,preferences);
   // If metadata is temporarily unavailable, keep eligible existing grants but never add new ones.
   // Disconnects/demotions can still revoke known managed roles.
   const desired=wanted.filter(role=>snapshot.managedRoles.includes(role)&&(assignableRoles?assignableRoles.has(role):current.has(role)));
   const revoked=[];
   for(const role of snapshot.managedRoles){
    if(current.has(role)&&!desired.includes(role)){
     await request(guild+'/members/'+id+'/roles/'+role,{method:'DELETE'});
     revoked.push(role);
    }
   }
   const toGrant=desired.filter(role=>!current.has(role));
   const granted=[];
   if(toGrant.length){
    // Re-check before granting so a concurrent unlink/deactivation cannot receive stale roles.
    const {rows:[fresh]}=await db.query('SELECT d.person_id,p.is_active,p.password_hash IS NOT NULL AS has_password,p.portal_type,p.other_label,p.roles FROM discord_links d LEFT JOIN people p ON p.id=d.person_id WHERE d.discord_id=$1',[id]);
    const stillWanted=fresh&&samePerson(fresh.person_id,snapshot.personId)?new Set(desiredRoles(fresh,preferences)):new Set();
    for(const role of toGrant){
     if(!stillWanted.has(role))continue;
     await request(guild+'/members/'+id+'/roles/'+role,{method:'PUT'});
     granted.push(role);
    }
   }
   // Phase 3: short transaction to reconcile managed_roles or clean up removed links.
   await withTransaction(db,async tx=>{
    if(snapshot.personId)await tx.query('SELECT id FROM people WHERE id=$1 FOR SHARE',[snapshot.personId]);
    const {rows:[link]}=await tx.query('SELECT person_id,managed_roles FROM discord_links WHERE discord_id=$1 FOR UPDATE',[id]);
    if(!link||!samePerson(link.person_id,snapshot.personId))return;
    const {rows:[person]}=link.person_id?await tx.query('SELECT is_active,password_hash IS NOT NULL AS has_password FROM people WHERE id=$1',[link.person_id]):{rows:[]};
    const revokedSet=new Set(revoked);
    const nextManaged=[...new Set([...link.managed_roles.filter(role=>!revokedSet.has(role)),...granted])].filter(role=>desired.includes(role)||!snapshot.managedRoles.includes(role));
    if(!person?.is_active||!person.has_password){
     if(!granted.length)await tx.query('DELETE FROM discord_links WHERE discord_id=$1',[id]);
     else await tx.query('UPDATE discord_links SET managed_roles=$2,checked_at=NULL WHERE discord_id=$1',[id,nextManaged]);
    }else await tx.query('UPDATE discord_links SET managed_roles=$2 WHERE discord_id=$1',[id,nextManaged]);
   });
  }catch(error){console.error('Discord role synchronization failed:',error.status||error.code||error.name);}
 }
}
const transientPostFailure=error=>(error?.status>=500&&error.status<=599)||error?.name==='TimeoutError'||error?.name==='AbortError'||(!error?.status&&error?.name==='TypeError');
async function postOnce(db,request,channel,key,message,{wait=ms=>new Promise(resolve=>setTimeout(resolve,ms)),components=[]}={}){
 if(!await integrationEnabled(db,'discord'))return;
 const claim=await db.query('INSERT INTO discord_deliveries(key) VALUES($1) ON CONFLICT DO NOTHING',[key]);
 if(!claim.rowCount)return;
 if(!await integrationEnabled(db,'discord')){await db.query('DELETE FROM discord_deliveries WHERE key=$1',[key]);return;}
 const body={...content(message,components),nonce:hash(key).slice(0,24),enforce_nonce:true};
 for(let attempt=0;;attempt++){
  try{await request('/channels/'+channel+'/messages',{method:'POST',body});return;}
  catch(error){
   // Retry transient failures briefly inside Discord's nonce deduplication window.
   if(attempt<2&&transientPostFailure(error)){await wait(500*2**attempt);continue;}
   // A definite rejection can be retried later. Ambiguous delivery must not be duplicated after a restart.
   if(error.status===429||error.status===403||error.status===404)await db.query('DELETE FROM discord_deliveries WHERE key=$1',[key]);
   throw error;
  }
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
   // Exclude claimed deliveries before limiting the batch, and skip a reminder when the announcement is sent in the same tick or within 2 hours.
   const {rows}=await db.query("SELECT a.id::text,a.title,a.starts_at,a.schedule_revision,a.mode,a.location,d.key,d.label FROM hub_activities a CROSS JOIN LATERAL (VALUES ('event:'||a.id||':'||a.schedule_revision,CASE WHEN a.schedule_revision>1 THEN 'TMC event rescheduled: ' ELSE 'Upcoming TMC event: ' END,$1::boolean AND a.updated_at>NOW()-INTERVAL '1 day'),('reminder:'||a.id||':'||a.schedule_revision,'TMC event reminder: ',$2::boolean AND a.starts_at<=NOW()+INTERVAL '1 day' AND NOT ($1::boolean AND a.updated_at>NOW()-INTERVAL '1 day' AND NOT EXISTS(SELECT 1 FROM discord_deliveries WHERE key='event:'||a.id||':'||a.schedule_revision)) AND NOT EXISTS(SELECT 1 FROM discord_deliveries WHERE key='event:'||a.id||':'||a.schedule_revision AND claimed_at>NOW()-INTERVAL '2 hours'))) AS d(key,label,due) WHERE a.kind='event' AND a.published AND a.audience='all' AND a.review_status='approved' AND a.archived_at IS NULL AND a.starts_at>NOW() AND d.due AND NOT EXISTS(SELECT 1 FROM discord_deliveries WHERE key=d.key) ORDER BY a.starts_at,d.key LIMIT 30",[prefs.eventsEnabled,prefs.remindersEnabled]);
   for(const event of rows){
    const where=eventLocation(event,plain,100);
    await postOnce(db,request,prefs.eventsChannel,event.key,event.label+plain(event.title)+' — '+dateTag(event.starts_at)+(where?'\nLocation: '+where:'')+'\nView event details: '+origin+'/events',{components:rsvpButtons(event,true)});
   }
   const {rows:cancelled}=await db.query("SELECT a.title,a.starts_at,'cancel:'||a.id AS key FROM hub_activities a WHERE a.kind='event' AND a.published AND a.audience='all' AND a.review_status='approved' AND a.archived_at IS NOT NULL AND a.starts_at>NOW() AND EXISTS(SELECT 1 FROM discord_deliveries d WHERE d.key LIKE 'event:'||a.id||':%' OR d.key LIKE 'reminder:'||a.id||':%') AND NOT EXISTS(SELECT 1 FROM discord_deliveries d WHERE d.key='cancel:'||a.id) ORDER BY a.starts_at,a.id LIMIT 30");
   for(const event of cancelled){
    await postOnce(db,request,prefs.eventsChannel,event.key,'TMC event cancelled: '+plain(event.title)+' — '+dateTag(event.starts_at)+'\nView event details: '+origin+'/events');
   }
  }catch(error){console.error('Discord event delivery failed:',error.status||error.code||error.name);}
 }
 await syncRoles(db,request,config,prefs);
}
function startDiscord(db,config=configuration()){
 if(!config)return ()=>{};
 const request=discordRequest(config,fetch,{cooldowns});
 if(process.env.DISCORD_SYNC_COMMANDS_ON_START==='true')void integrationEnabled(db,'discord').then(enabled=>enabled?syncDiscordCommands(config,request):null).then(result=>{if(result)console.log('Discord commands:',result.changed?'synchronized':'up to date',result.count);}).catch(error=>console.error('Discord command synchronization failed:',error.status||error.name));
 return startPollingWorker({
  intervalMs:60_000,
  task:async()=>{
   try{await tick(db,request,config);}
   catch(error){console.error('Discord synchronization failed:',error.status||error.code||error.name);}
  }
 });
}
module.exports={schema,commands,registerDiscord,startDiscord,configuration,command,syncRoles,postOnce,tick};

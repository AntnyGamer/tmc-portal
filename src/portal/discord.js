'use strict';
const {randomBytes,createHash,createPublicKey,verify}=require('node:crypto');
const express=require('express');
const {withTransaction}=require('../data/transaction');
const {problem}=require('./member-hub-common');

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
const apiOrigin='https://discord.com/api/v10';
const snowflake=value=>typeof value==='string'&&/^[1-9]\d{16,19}$/.test(value);
const hash=value=>createHash('sha256').update(value).digest('hex');
const commandDescriptions={
 link:'Connect your TMC account',unlink:'Disconnect your TMC account',profile:'View your membership information',
 events:'Upcoming TMC events',tasks:'Your assigned tasks',stats:'Organization statistics',recruit:'Membership application',
 donate:'Support TMC',portal:'Open the TMC portal',verse:'Bible verse of the day',trivia:'Play daily trivia',leaderboard:'Trivia rankings',
 volunteer:'Find volunteer opportunities',prayer:'Prayer of the day',history:'This day in history',help:'List available commands'
};
const commands=Object.entries(commandDescriptions).map(([name,description])=>({name,description,type:1}));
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
const eastern=new Intl.DateTimeFormat('sv-SE',{timeZone:'America/New_York',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit'});
const localTime=now=>eastern.format(now);
const dayOf=now=>localTime(now).slice(0,10);
function verse(now=new Date()){
 const index=Math.floor(Date.parse(dayOf(now)+'T00:00:00Z')/86400000)%verses.length;
 const [reference,words]=verses[index];
 return '“'+words+'”\n— '+reference+' (KJV)';
}
const prayers=[
 'Lord, guide our words and actions today. Help us serve others with humility and love. Amen.',
 'Heavenly Father, give us wisdom to choose what is right and courage to stand for it. Amen.',
 'Lord, comfort those who are suffering and show us how to help them. Amen.',
 'Father, teach us patience, forgiveness and compassion toward our neighbors. Amen.',
 'Lord, bless our community and help us work together for the common good. Amen.',
 'Heavenly Father, thank You for the gifts You have given us. Help us use them generously. Amen.',
 'Lord, make us instruments of peace and help us treat every person with dignity. Amen.'
];
async function history(now){
 const day=dayOf(now),[year,month,date]=day.split('-');
 const source='https://en.wikipedia.org/wiki/'+new Date(day+'T12:00:00Z').toLocaleDateString('en-US',{month:'long',day:'numeric',timeZone:'UTC'}).replace(' ','_');
 try{
  const response=await fetch('https://en.wikipedia.org/api/rest_v1/feed/onthisday/events/'+month+'/'+date,{headers:{'User-Agent':'TMC-Portal/1.0 (https://themoralcoalition.org)'},signal:AbortSignal.timeout(2000),redirect:'error'});
  if(!response.ok)throw Error('History unavailable');
  const {events}=await response.json();
  const entries=Array.isArray(events)?events.filter(event=>Number.isInteger(event.year)&&event.year<=Number(year)&&typeof event.text==='string'&&event.text.length>0):[];
  if(!entries.length)throw Error('No history entries');
  const relevant=entries.filter(event=>/church|christian|human rights|charity|peace|abolition|philosoph|education|constitution/i.test(event.text));
  const choices=relevant.length?relevant:entries;
  const event=choices[Math.floor(Date.parse(day+'T00:00:00Z')/86400000)%choices.length];
  return content('**This day in history - '+month+'/'+date+'**\n'+event.year+': '+event.text.replace(/[@*_~|<>]/g,' ').slice(0,1200),button('Source: Wikipedia',source));
 }catch{return content('Historical facts are temporarily unavailable.',button('This day in history',source));}
}
const defaults={verseEnabled:false,verseChannel:'',verseTime:'09:00',eventsEnabled:false,eventsChannel:'',remindersEnabled:false,memberRole:'',leaderRole:''};
function validatedConfig(input){
 const out={};
 for(const [key,defaultValue] of Object.entries(defaults)){
  const value=input?.[key];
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
function discordRequest(config,fetcher=fetch){
 return async(path,{method='GET',body,authorization='Bot '+config.token,allowMissing=false}={})=>{
  const response=await fetcher(apiOrigin+path,{method,headers:{...(authorization?{Authorization:authorization}:{}),...(body?{'Content-Type':'application/json'}:{})},body:body?JSON.stringify(body):undefined,redirect:'error',signal:AbortSignal.timeout(5000)});
  if(response.status===404&&allowMissing)return null;
  if(!response.ok){const error=await response.json().catch(()=>null);throw Object.assign(Error('Discord request failed.'),{status:response.status,discordCode:Number.isInteger(error?.code)?error.code:undefined});}
  return response.status===204?null:response.json();
 };
}
const content=(message,components=[])=>({content:message.slice(0,1900),components,allowed_mentions:{parse:[]}});
const button=(label,url)=>[{type:1,components:[{type:2,style:5,label,url}]}];
const plain=value=>String(value??'').replace(/[@*_\x60~|<>\\]/g,' ').slice(0,180);
const dateTag=value=>'<t:'+Math.floor(new Date(value).getTime()/1000)+':f>';
const linkedPerson=async(db,id)=>(await db.query('SELECT p.id,p.name,p.roles,p.portal_type,p.other_label FROM discord_links d JOIN people p ON p.id=d.person_id WHERE d.discord_id=$1 AND p.is_active AND p.password_hash IS NOT NULL',[id])).rows[0];
async function unlink(db,where,id){
 await db.query('UPDATE discord_links SET person_id=NULL,checked_at=NULL WHERE '+where+'=$1',[id]);
}
async function trivia(db,id,round,now){
 const day=dayOf(now),index=(Math.floor(Date.parse(day+'T00:00:00Z')/86400000)+parseInt(hash(id).slice(0,8),16))%questions.length;
 await db.query('INSERT INTO discord_trivia(discord_id,day,question,round_id) VALUES($1,$2,$3,$4) ON CONFLICT(discord_id,day) DO NOTHING',[id,day,index,round]);
 const {rows:[row]}=await db.query('SELECT question,round_id,correct FROM discord_trivia WHERE discord_id=$1 AND day=$2',[id,day]);
 if(row.correct!==null)return content('You already answered today’s question. Try again tomorrow.');
 const [question,answers]=questions[row.question];
 return content(question,[{type:1,components:answers.map((answer,index)=>({type:2,style:2,label:answer,custom_id:'quiz:'+row.round_id+':'+index}))}]);
}
async function answerTrivia(db,id,customId,now){
 const match=/^quiz:([1-9]\d{16,19}):([0-2])$/.exec(customId||'');
 if(!match)return content('That question is no longer available.');
 const {rows:[row]}=await db.query('SELECT question FROM discord_trivia WHERE discord_id=$1 AND day=$2 AND round_id=$3 AND correct IS NULL',[id,dayOf(now),match[1]]);
 if(!row)return content('This question has expired or already been answered.');
 const [,answers,correct]=questions[row.question],right=Number(match[2])===correct;
 const result=await db.query('UPDATE discord_trivia SET correct=$4 WHERE discord_id=$1 AND day=$2 AND round_id=$3 AND correct IS NULL',[id,dayOf(now),match[1],right]);
 return content(!result.rowCount?'Already answered.':right?'Correct! +1 point.':'Not quite. The answer is '+answers[correct]+'.');
}
async function command(db,i,now=new Date()){
 const id=i.member.user.id,name=i.data?.name;
 if(i.type===3)return answerTrivia(db,id,i.data?.custom_id,now);
 if(name==='link')return content('Connect your TMC account to access member features and synchronize membership roles.',button('Connect Discord',redirect+'?discord=connect'));
 if(name==='portal')return content('Open the TMC portal.',button('Portal',origin));
 if(name==='recruit')return content('Invite someone to join TMC.',button('Apply to join','https://www.themoralcoalition.org/apply'));
 if(name==='donate')return content('Support The Moral Coalition.',button('Donate','https://www.gofundme.com/f/support-the-moral-coalitions-mission'));
 if(name==='verse')return content(verse(now));
 if(name==='prayer')return content('**Prayer of the day**\n'+prayers[Math.floor(Date.parse(dayOf(now)+'T00:00:00Z')/86400000)%prayers.length]);
 if(name==='history')return history(now);
 if(name==='help')return content(Object.entries(commandDescriptions).map(([key,description])=>'/'+key+' - '+description).join('\n'));
 if(name==='trivia')return trivia(db,id,i.id,now);
 if(name==='leaderboard'){
  const {rows}=await db.query('SELECT discord_id,count(*)::int AS score FROM discord_trivia WHERE correct GROUP BY discord_id ORDER BY score DESC,discord_id LIMIT 10');
  return content(rows.length?rows.map((row,index)=>(index+1)+'. <@'+row.discord_id+'> — '+row.score).join('\n'):'No scores yet. Try /trivia!');
 }
 if(name==='unlink'){
  await withTransaction(db,async tx=>{
   const claim=await tx.query('INSERT INTO discord_deliveries(key) VALUES($1) ON CONFLICT DO NOTHING',['unlink:'+i.id]);
   if(claim.rowCount)await unlink(tx,'discord_id',id);
  });
  return content('Discord disconnected. Membership roles will be removed shortly.');
 }
 const person=await linkedPerson(db,id);
 if(name==='stats'){
  const {rows:[row]}=await db.query("SELECT count(*)::int AS members FROM people WHERE is_active AND (portal_type='leadership' OR other_label='member')");
  return content('Active TMC members: '+row.members);
 }
 if(!person)return content('Connect your account first with /link.');
 if(name==='volunteer'){
  const {rows}=await db.query("SELECT title,deadline FROM hub_activities WHERE kind='opportunity' AND review_status='approved' AND archived_at IS NULL AND (deadline IS NULL OR deadline>=NOW()) AND audience IN ('all',$1) ORDER BY deadline NULLS LAST,id LIMIT 8",[person.portal_type]);
  return content(rows.length?rows.map(row=>'- '+plain(row.title)+(row.deadline?' - '+dateTag(row.deadline):'')).join('\n'):'No current volunteer opportunities.',button('View opportunities',origin+'/opportunities'));
 }
 if(name==='profile')return content('**'+plain(person.name)+'**\n'+(person.roles.map(plain).join(', ')||plain(person.other_label)||'Member'));
 if(name==='tasks'){
  const {rows}=await db.query("SELECT title,due_at,due_date FROM tasks WHERE person_id=$1 AND status='current' AND deleted_at IS NULL ORDER BY due_at NULLS LAST,due_date NULLS LAST,id LIMIT 8",[person.id]);
  return content(rows.length?rows.map(row=>'• '+plain(row.title)+(row.due_at?' — '+dateTag(row.due_at):row.due_date?' — '+new Date(row.due_date).toISOString().slice(0,10):'')).join('\n'):'No current assignments.',button('View assignments',origin+'/assignments'));
 }
 if(name==='events'){
  const {rows}=await db.query("SELECT title,starts_at FROM hub_activities WHERE kind='event' AND review_status='approved' AND archived_at IS NULL AND starts_at>NOW() AND audience IN ('all',$1) ORDER BY starts_at LIMIT 8",[person.portal_type]);
  return content(rows.length?rows.map(row=>'• '+plain(row.title)+' — '+dateTag(row.starts_at)).join('\n'):'No upcoming events.',button('View events',origin+'/events'));
 }
 return content('Unknown command.');
}
function registerDiscord(app,{getPool,session,requireMember,requireAdmin,initDb,config=configuration(),fetcher=fetch}){
 app.get('/api/account/discord',session,requireMember,async(req,res)=>{
  if(!config)return res.json({available:false,linked:false});
  const {rows}=await getPool().query('SELECT 1 FROM discord_links WHERE person_id=$1',[req.user.personId]);
  res.json({available:true,linked:!!rows.length});
 });
 if(!config)return;
 const request=discordRequest(config,fetcher),guild='/guilds/'+config.guild;
 app.post('/discord/interactions',express.raw({type:'application/json',limit:'64kb'}),async(req,res)=>{
  const ts=req.get('x-signature-timestamp')||'',sig=req.get('x-signature-ed25519')||'';
  if(!Buffer.isBuffer(req.body)||!/^\d+$/.test(ts)||Math.abs(Date.now()/1000-Number(ts))>300||!/^[a-f0-9]{128}$/i.test(sig)||!verify(null,Buffer.concat([Buffer.from(ts),req.body]),config.key,Buffer.from(sig,'hex')))return res.sendStatus(401);
  let i;try{i=JSON.parse(req.body);}catch{return res.sendStatus(400);}
  if(!i||typeof i!=='object'||Array.isArray(i))return res.sendStatus(400);
  if(i.type===1)return res.json({type:1});
  if(i.application_id!==config.application||i.guild_id!==config.guild||!snowflake(i.member?.user?.id)||!snowflake(i.id)||![2,3].includes(i.type)||typeof i.token!=='string'||!i.token)return res.sendStatus(400);
  const work=(async()=>{
   try{await initDb();return await command(getPool(),i);}
   catch(error){console.error('Discord command failed:',error.code||error.name);return content('Discord is temporarily unavailable. Try again shortly.');}
  })();
  let timer;
  const result=await Promise.race([work,new Promise(resolve=>{timer=setTimeout(()=>resolve(null),1500);})]);
  clearTimeout(timer);
  if(result)return res.json({type:4,data:{...result,flags:64}});
  res.json({type:5,data:{flags:64}});
  const deferred=await work;
  const path='/webhooks/'+config.application+'/'+encodeURIComponent(i.token)+'/messages/@original';
  try{
   for(let attempt=0;;attempt++){
    try{await request(path,{method:'PATCH',body:deferred,authorization:null});break;}
    catch(error){if(error.status!==404||attempt>=3)throw error;await new Promise(resolve=>setTimeout(resolve,250*2**attempt));}
   }
  }catch(error){console.error('Discord response failed:',error.status||error.name,error.discordCode||'');}
 });
 app.post('/api/account/discord/start',express.json({limit:'2kb'}),session,requireMember,async(req,res)=>{
  const state=randomBytes(32).toString('hex');
  await getPool().query('DELETE FROM discord_oauth_states WHERE expires_at<=NOW() OR session_id=$1',[req.user.sid]);
  await getPool().query("INSERT INTO discord_oauth_states VALUES($1,$2,NOW()+INTERVAL '10 minutes')",[hash(state),req.user.sid]);
  const params=new URLSearchParams({client_id:config.application,response_type:'code',scope:'identify',redirect_uri:redirect,state,prompt:'consent'});
  res.json({url:'https://discord.com/oauth2/authorize?'+params});
 });
 app.post('/api/account/discord/finish',express.json({limit:'4kb'}),session,requireMember,async(req,res)=>{
  const {state,code}=req.body||{};
  if(typeof state!=='string'||!/^[a-f0-9]{64}$/.test(state)||typeof code!=='string'||!code||code.length>512)throw problem('Invalid Discord authorization.');
  const consumed=await getPool().query('DELETE FROM discord_oauth_states WHERE digest=$1 AND session_id=$2 AND expires_at>NOW()',[hash(state),req.user.sid]);
  if(!consumed.rowCount)throw problem('Discord authorization expired. Connect again.');
  let user,member;
  try{
   const tokenResponse=await fetcher(apiOrigin+'/oauth2/token',{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams({client_id:config.application,client_secret:config.secret,grant_type:'authorization_code',code,redirect_uri:redirect}),redirect:'error',signal:AbortSignal.timeout(5000)});
   if(!tokenResponse.ok)throw Error('Token exchange failed.');
   const token=await tokenResponse.json();
   if(typeof token.access_token!=='string'||!token.access_token)throw Error('Invalid token.');
   user=await request('/users/@me',{authorization:'Bearer '+token.access_token});
   if(!snowflake(user?.id))throw Error('Invalid user.');
   member=await request(guild+'/members/'+user.id,{allowMissing:true});
  }catch{throw problem('Discord authorization failed. Connect again.',502);}
  if(!member||!Array.isArray(member.roles)||member.pending||user.bot||member.user?.bot||member.user&&member.user.id!==user.id)throw problem('Join the official TMC Discord server and complete its membership screening first.',403);
  try{
   await withTransaction(getPool(),async db=>{
    const {rows:[person]}=await db.query('SELECT p.id FROM people p JOIN portal_sessions s ON s.person_id=p.id WHERE p.id=$1 AND p.credential_version=$2 AND p.is_active AND p.password_hash IS NOT NULL AND s.id=$3 AND s.expires_at>NOW() FOR UPDATE OF p,s',[req.user.personId,req.user.version,req.user.sid]);
    if(!person)throw problem('Please sign in again.',401);
    await db.query('INSERT INTO discord_links(discord_id,person_id) VALUES($1,$2)',[user.id,person.id]);
   });
  }catch(error){if(error.code==='23505')throw problem('An account is already connected or is being disconnected. Try again after disconnecting.',409);throw error;}
  res.json({available:true,linked:true});
 });
 app.delete('/api/account/discord',session,requireMember,async(req,res)=>{
  await unlink(getPool(),'person_id',req.user.personId);
  res.json({available:true,linked:false});
 });
 app.get('/api/admin/discord',session,requireMember,requireAdmin,async(req,res)=>{
  const [{rows:[count]},configSettings]=await Promise.all([getPool().query('SELECT count(person_id)::int AS linked,count(*) FILTER(WHERE person_id IS NULL)::int AS disconnecting FROM discord_links'),settings(getPool())]);
  let channels=[],roles=[],online=true;
  try{
   const metadata=await guildMetadata(request,config);
   channels=metadata.channels.filter(row=>[0,5].includes(row.type)).map(({id,name})=>({id,name}));
   roles=metadata.roles.map(({id,name})=>({id,name}));
  }catch{online=false;}
  res.json({available:true,online,...count,settings:configSettings,channels,roles});
 });
 app.patch('/api/admin/discord',express.json({limit:'4kb'}),session,requireMember,requireAdmin,async(req,res)=>{
  const next=validatedConfig(req.body);
  const {channels,roles}=await guildMetadata(request,config);
  for(const channel of [next.verseChannel,next.eventsChannel].filter(Boolean))if(!channels.some(row=>row.id===channel&&[0,5].includes(row.type)))throw problem('Choose a text channel in the official server.');
  for(const role of [next.memberRole,next.leaderRole].filter(Boolean))if(!roles.some(row=>row.id===role))throw problem('Choose a dedicated non-management role below the bot.');
  await withTransaction(getPool(),async db=>{
   // The remote lookup may have taken time. Recheck authorization immediately before writing.
   const {rows:[actor]}=await db.query('SELECT p.id FROM people p JOIN portal_sessions s ON s.person_id=p.id WHERE p.id=$1 AND p.credential_version=$2 AND p.is_active AND p.is_admin AND p.password_hash IS NOT NULL AND s.id=$3 AND s.expires_at>NOW() FOR SHARE OF p,s',[req.user.personId,req.user.version,req.user.sid]);
   if(!actor)throw problem('Administrator access required.',403);
   await db.query('INSERT INTO discord_settings(config) VALUES($1) ON CONFLICT(singleton) DO UPDATE SET config=EXCLUDED.config',[JSON.stringify(next)]);
  });
  res.json({settings:next});
 });
}
// Only ordinary channel participation is allowed in a portal-managed role.
// Reject management, moderation, mass mention, and unknown permission bits.
const participationPermissions=[6,9,10,11,12,14,15,16,18,20,21,25,31,32,35,36,37,38,39,42,45,46,49,50]
 .reduce((mask,bit)=>mask|(1n<<BigInt(bit)),0n);
function safeRole(role,channels,guild,botPosition){
 if(!snowflake(role?.id)||role.id===guild||role.managed||role.permissions!=='0'||!Number.isInteger(botPosition)||!Number.isInteger(role.position)||role.position>=botPosition)return false;
 return channels.every(channel=>(channel.permission_overwrites||[]).every(overwrite=>
  overwrite.type!==0||overwrite.id!==role.id||typeof overwrite.allow==='string'&&/^\d+$/.test(overwrite.allow)&&(BigInt(overwrite.allow)&~participationPermissions)===0n));
}
async function guildMetadata(request,config){
 const guild='/guilds/'+config.guild;
 const [channels,roles,bot]=await Promise.all([request(guild+'/channels'),request(guild+'/roles'),request(guild+'/members/'+config.application)]);
 if(!Array.isArray(channels)||!Array.isArray(roles)||!Array.isArray(bot?.roles))throw Error('Discord guild metadata is unavailable.');
 const botPosition=Math.max(0,...roles.filter(role=>bot.roles.includes(role.id)).map(role=>role.position));
 return {channels,roles:roles.filter(role=>safeRole(role,channels,config.guild,botPosition))};
}
function desiredRoles(person,config){
 if(!person?.is_active||!person.has_password)return [];
 const member=person.portal_type==='leadership'||person.other_label==='member';
 return [...new Set([member?config.memberRole:'',person.portal_type==='leadership'?config.leaderRole:''].filter(Boolean))];
}
async function syncRoles(db,request,config,preferences){
 const guild='/guilds/'+config.guild;
 const {rows}=await db.query('SELECT d.discord_id,p.is_active,p.password_hash IS NOT NULL AS has_password,p.portal_type,p.other_label FROM discord_links d LEFT JOIN people p ON p.id=d.person_id ORDER BY d.checked_at NULLS FIRST,d.discord_id LIMIT 10');
 if(!rows.length)return;
 let safeRoles=null;
 if(preferences.memberRole||preferences.leaderRole){
  try{safeRoles=new Set((await guildMetadata(request,config)).roles.map(role=>role.id));}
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
    const {rows:[person]}=link.person_id?await tx.query('SELECT is_active,password_hash IS NOT NULL AS has_password,portal_type,other_label FROM people WHERE id=$1 FOR SHARE',[link.person_id]):{rows:[]};
    const member=await request(guild+'/members/'+id,{allowMissing:true});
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
 const claim=await db.query('INSERT INTO discord_deliveries(key) VALUES($1) ON CONFLICT DO NOTHING',[key]);
 if(!claim.rowCount)return;
 try{await request('/channels/'+channel+'/messages',{method:'POST',body:{...content(message),nonce:hash(key).slice(0,24),enforce_nonce:true}});}
 catch(error){
  // A definite rejection can be retried. Ambiguous delivery must not be duplicated after a restart.
  if(error.status===429||error.status===403||error.status===404)await db.query('DELETE FROM discord_deliveries WHERE key=$1',[key]);
  throw error;
 }
}
async function tick(db,request,config,now=new Date()){
 const prefs=await settings(db),day=dayOf(now);
 await db.query('DELETE FROM discord_oauth_states WHERE expires_at<=NOW()');
 await db.query("DELETE FROM discord_deliveries WHERE key LIKE 'unlink:%' AND claimed_at<NOW()-INTERVAL '1 day'");
 if(prefs.verseEnabled&&localTime(now).slice(11,16)>=prefs.verseTime){
  try{await postOnce(db,request,prefs.verseChannel,'verse:'+day,verse(now));}catch(error){console.error('Discord verse delivery failed:',error.status||error.name);}
 }
 if(prefs.eventsEnabled||prefs.remindersEnabled){
  try{
   // Exclude claimed deliveries before limiting the batch so already-posted events cannot starve new ones.
   const {rows}=await db.query("SELECT a.title,a.starts_at,d.key,d.label FROM hub_activities a CROSS JOIN LATERAL (VALUES ('event:'||a.id||':'||a.schedule_revision,'Upcoming event: ',$1::boolean AND a.updated_at>NOW()-INTERVAL '1 day'),('reminder:'||a.id||':'||a.schedule_revision,'Event reminder: ',$2::boolean AND a.starts_at<=NOW()+INTERVAL '1 day')) AS d(key,label,due) WHERE a.kind='event' AND a.published AND a.audience='all' AND a.review_status='approved' AND a.archived_at IS NULL AND a.starts_at>NOW() AND d.due AND NOT EXISTS(SELECT 1 FROM discord_deliveries WHERE key=d.key) ORDER BY a.starts_at,d.key LIMIT 30",[prefs.eventsEnabled,prefs.remindersEnabled]);
   for(const event of rows){
    await postOnce(db,request,prefs.eventsChannel,event.key,event.label+plain(event.title)+' — '+dateTag(event.starts_at)+'\n'+origin+'/events');
   }
  }catch(error){console.error('Discord event delivery failed:',error.status||error.code||error.name);}
 }
 await syncRoles(db,request,config,prefs);
}
function startDiscord(db,config=configuration()){
 if(!config)return ()=>{};
 const request=discordRequest(config);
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
module.exports={schema,commands,registerDiscord,startDiscord};

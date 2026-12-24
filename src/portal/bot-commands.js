'use strict';
const express=require('express');
const {withTransaction}=require('../data/transaction');
const {problem}=require('./member-hub-common');

const origin='https://portal.themoralcoalition.org';
const commandDescriptions={
 link:'Connect your TMC account',unlink:'Disconnect your TMC account',profile:'View your membership information',
 events:'Upcoming TMC events',tasks:'Your assigned tasks',stats:'Organization statistics',recruit:'Membership application',
 donate:'Support TMC',portal:'Open the TMC portal',verse:'Bible verse of the day',trivia:'Play daily trivia',leaderboard:'Trivia rankings',
 volunteer:'Find volunteer opportunities',prayer:'Prayer of the day',history:'This day in history',help:'List available commands'
};
const commandSettingsSchema=`
 CREATE TABLE IF NOT EXISTS bot_command_settings (
  platform TEXT PRIMARY KEY CHECK(platform IN ('discord','whatsapp')),
  disabled TEXT[] NOT NULL DEFAULT '{}'
 );
`;
const requiredCommands=new Set(['link','unlink','help']);
function platformCommands(platform){
 return Object.keys(commandDescriptions).filter(name=>platform==='discord'||!['trivia','leaderboard'].includes(name));
}
async function enabledCommands(db,platform){
 const {rows:[row]}=await db.query('SELECT disabled FROM bot_command_settings WHERE platform=$1',[platform]);
 const disabled=new Set(row?.disabled||[]);
 return platformCommands(platform).filter(name=>requiredCommands.has(name)||!disabled.has(name));
}
function commandOptions(platform,enabled){
 return platformCommands(platform).map(name=>({name,description:commandDescriptions[name],enabled:requiredCommands.has(name)||enabled.includes(name),required:requiredCommands.has(name)}));
}
// Connection mutations across all bot transports must revalidate and lock
// the current member and portal session before changing the account link.
async function lockBotMemberSession(db,user){
 const {rows:[person]}=await db.query('SELECT p.id FROM people p JOIN portal_sessions s ON s.person_id=p.id WHERE p.id=$1 AND p.credential_version=$2 AND p.is_active AND p.password_hash IS NOT NULL AND s.id=$3 AND s.expires_at>NOW() FOR UPDATE OF p,s',[user.personId,user.version,user.sid]);
 if(!person)throw problem('Please sign in again.',401);
 return person;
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
   const {rows:[actor]}=await db.query('SELECT p.id FROM people p JOIN portal_sessions s ON s.person_id=p.id WHERE p.id=$1 AND p.credential_version=$2 AND p.is_active AND p.is_admin AND p.password_hash IS NOT NULL AND s.id=$3 AND s.expires_at>NOW() FOR SHARE OF p,s',[req.user.personId,req.user.version,req.user.sid]);
   if(!actor)throw problem('Administrator access required.',403);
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
 'Lord, make us instruments of peace and help us treat every person with dignity. Amen.'
];

const eastern=new Intl.DateTimeFormat('sv-SE',{timeZone:'America/New_York',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit'});
const easternDate=new Intl.DateTimeFormat('en-US',{timeZone:'America/New_York',dateStyle:'medium',timeStyle:'short'});
const utcDate=new Intl.DateTimeFormat('en-US',{timeZone:'UTC',dateStyle:'medium'});
const monthDay=new Intl.DateTimeFormat('en-US',{month:'long',day:'numeric',timeZone:'UTC'});
const localTime=now=>eastern.format(now);
const dayOf=now=>localTime(now).slice(0,10);
const dayIndex=now=>Math.floor(Date.parse(dayOf(now)+'T00:00:00Z')/86400000);
function verse(now=new Date()){
 const [reference,words]=verses[dayIndex(now)%verses.length];
 return 'Verse of the day:\n"'+words+'"\n- '+reference+' (KJV)';
}
const plain=(value,max=180)=>String(value??'').replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}@*_~|<>\x60\\\[\]()]/gu,' ').replace(/\s+/g,' ').trim().slice(0,max);
const dateTextDefault=value=>easternDate.format(new Date(value))+' ET';
const calendarDate=value=>utcDate.format(new Date(String(value).slice(0,10)+'T12:00:00Z'));
const result=(message,links=[])=>({message,links});
const link=(label,url)=>[{label,url}];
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

async function sharedCommand(db,{name,now=new Date(),person=null,linkUrl=origin+'/settings',commandPrefix='/',dateText=dateTextDefault,availableNames=Object.keys(commandDescriptions),fetcher=fetch}){
 switch(name){
 case 'link':return person
  ?result('You\'re already connected! Manage your account in Settings.',link('Portal settings',origin+'/settings'))
  :result('Connect your TMC account to see your assignments, upcoming events and more.',link('Connect account',linkUrl));
 case 'portal':return result('Here\'s your TMC portal link:',link('Open portal',origin));
 case 'recruit':return result('Know someone who would like to join TMC? Share our membership application!',link('Apply to join','https://www.themoralcoalition.org/apply'));
 case 'donate':return result('Support TMC\'s mission through our fundraiser!',link('Donate','https://www.gofundme.com/f/support-the-moral-coalitions-mission'));
 case 'verse':return result(verse(now));
 case 'prayer':return result('Prayer of the day:\n'+prayers[dayIndex(now)%prayers.length]);
 case 'history':return history(now,fetcher);
 case 'help':return result('TMC commands:\n'+Object.entries(commandDescriptions).filter(([key])=>availableNames.includes(key)).map(([key,description])=>commandPrefix+key+' — '+description).join('\n'));
 case 'stats':{
  const {rows:[row]}=await db.query(`SELECT
   (SELECT count(*)::int FROM people WHERE is_active AND (portal_type='leadership' OR other_label='member')) AS members,
   (SELECT count(*)::int FROM hub_activities WHERE kind='event' AND review_status='approved' AND published AND archived_at IS NULL AND audience='all' AND starts_at>$1) AS upcoming,
   (SELECT count(*)::int FROM hub_activities WHERE kind='event' AND review_status='approved' AND published AND archived_at IS NULL AND audience='all' AND COALESCE(ends_at,starts_at)<=$1) AS past`,[now]);
  const daysSince=date=>Math.max(0,dayIndex(now)-Date.parse(date+'T00:00:00Z')/86400000);
  return result(['TMC statistics:','Days since founding: '+daysSince('2026-01-01'),'Active members: '+row.members,'Past published events: '+row.past,'Upcoming published events: '+row.upcoming,'Days as a 501(c)(3): '+daysSince('2026-12-16')].join('\n'));
 }
 case 'profile':
 case 'events':
 case 'tasks':
 case 'volunteer':break;
 default:return null;
 }
 // Only the adapter may resolve an authenticated, active linked portal identity.
 if(!person)return result('To use this command, connect your TMC account with '+commandPrefix+'link.');
 if(name==='profile')return result('Your TMC profile:\n'+plain(person.name)+'\n'+((person.roles||[]).map(role=>plain(role)).filter(Boolean).join(', ')||plain(person.other_label).replace(/^./,letter=>letter.toUpperCase())||'Member'),link('View portal',origin));
 if(name==='tasks'){
  const {rows}=await db.query("SELECT title,due_at,due_date::text AS due_date FROM tasks WHERE person_id=$1 AND status='current' AND deleted_at IS NULL ORDER BY due_at NULLS LAST,due_date NULLS LAST,id LIMIT 8",[person.id]);
  return result(rows.length?'Your current assignments:\n'+rows.map(row=>'• '+plain(row.title)+(row.due_at?' — '+dateText(row.due_at):row.due_date?' — '+calendarDate(row.due_date):'')).join('\n'):'You\'re all caught up with your assignments!',link('View assignments',origin+'/assignments'));
 }
 if(name==='events'){
  const {rows}=await db.query("SELECT title,starts_at FROM hub_activities WHERE kind='event' AND review_status='approved' AND archived_at IS NULL AND starts_at>NOW() AND audience IN ('all',$1) ORDER BY starts_at,id LIMIT 8",[person.portal_type]);
  return result(rows.length?'Upcoming events:\n'+rows.map(row=>'• '+plain(row.title)+' — '+dateText(row.starts_at)).join('\n'):'No upcoming events right now. Check back soon!',link('View events',origin+'/events'));
 }
 const {rows}=await db.query("SELECT title,deadline FROM hub_activities WHERE kind='opportunity' AND review_status='approved' AND archived_at IS NULL AND (deadline IS NULL OR deadline>=NOW()) AND audience IN ('all',$1) ORDER BY deadline NULLS LAST,id LIMIT 8",[person.portal_type]);
 return result(rows.length?'Volunteer opportunities:\n'+rows.map(row=>'• '+plain(row.title)+(row.deadline?' — '+dateText(row.deadline):'')).join('\n'):'No volunteer opportunities right now. Check back soon!',link('View opportunities',origin+'/opportunities'));
}

module.exports={lockBotMemberSession,commandDescriptions,sharedCommand,verse,dayOf,localTime,plain,commandSettingsSchema,platformCommands,enabledCommands,registerCommandSettings};

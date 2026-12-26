'use strict';
const {httpError:invalid}=require('../http-error');
const {renderEmail}=require('../notifications/email-template');
const socialLinks=require('./social-links');
const {allowed}=require('./permissions');

const schema=`
 CREATE TABLE IF NOT EXISTS portal_builtin_automation (
  kind TEXT PRIMARY KEY, enabled BOOLEAN NOT NULL, timing INTEGER,
  content JSONB NOT NULL DEFAULT '{}'
 );
`;
const definitions={
 followup:{name:'Overdue assignments',trigger:'1 day late, supervisor after 7 days',action:'Task notifications'},
 checklist:{name:'Onboarding checklist',trigger:'New member activation',action:'Assign Getting Started'},
 compliance:{name:'Annual obligations and renewals',trigger:'Up to 60 days ahead',action:'Assign by office'},
 weekly:{name:'Weekly leadership review',trigger:'Once a week with open issues',action:'Portal summary'},
 acknowledge:{name:'Application received',trigger:'Application email verified',email:{
  subject:'TMC membership application received',heading:'Application received',
  message:'Thank you for applying to The Moral Coalition!',highlight:'Your email is verified',
  status:'and your application is ready for leadership review. No further action is needed right now.',
  next:'If approved, we’ll email your activation instructions. Please check your inbox and spam folder.',
  help:'Questions? Contact themoralcoalition@gmail.com.'
 }},
 onboarding:{name:'Getting Started',trigger:'days after application approval',timing:3,max:30,email:{
  subject:'Getting started with The Moral Coalition',heading:'Getting started',
  message:'Welcome to The Moral Coalition! We promote Christian values, faith, fidelity and moral renewal.',
  highlight:'Here are a few ways to get involved:',
  steps:'Complete your onboarding checklist and review the member rules.\nExplore events, volunteer opportunities, member offers and announcements.\nAdd the portal to your Home Screen for quick access.\nConnect with other members on Discord or WhatsApp.',
  help:'Need help accessing your account? Contact themoralcoalition@gmail.com.'
 }},
 inactivity:{name:'Inactivity reminder',trigger:'days of inactivity',timing:7,max:365,email:{
  subject:'A reminder from The Moral Coalition',heading:'A reminder from The Moral Coalition',
  message:'It has been a while since your last visit to the TMC Portal. Check in whenever you have a chance to see new announcements, upcoming events, and ways to get involved with The Moral Coalition.\n\nYou can also review your assignments, explore available opportunities, and reconnect with other members through the Socials page.'
 }},
 deadline:{name:'Assignment deadline reminder',trigger:'hours before the deadline',timing:24,max:168,
  action:'Portal, email or push notification',email:{subject:'TMC Portal: Task deadline approaching',heading:'Task deadline approaching',message:''}},
 event:{name:'Event reminder',trigger:'hours before an RSVP’d event',timing:24,max:168,action:'Portal or push notification'},
 confirmation:{name:'Guest registration confirmation',trigger:'Guest registration confirmed',email:{
  subject:'Your TMC registration is confirmed',heading:'Your TMC registration is confirmed',message:''
 }},
 guest:{name:'Guest event reminder',trigger:'hours before a registered event',timing:22,max:168,email:{
  subject:'Your TMC event is coming up',heading:'Your TMC event is coming up',message:''
 }}
};

// Only internal, fixed identifiers enter these scalar subqueries. Each worker
// reads settings in the same snapshot as its claim, without a settings cache.
function setting(kind,column,fallback){
 if(!Object.hasOwn(definitions,kind))throw Error('Unknown automation');
 return `COALESCE((SELECT ${column} FROM portal_builtin_automation WHERE kind='${kind}'),${fallback})`;
}
const enabled=kind=>setting(kind,'enabled','TRUE');
const timing=kind=>setting(kind,'timing',definitions[kind].timing);
const content=kind=>setting(kind,'content',"'{}'::jsonb");

const taskFooter='Open the portal to review the latest task details and take any necessary action. Manage or disable these emails in your portal account menu.';
function email(kind,edits,{origin,name,details,link,event,join}){
 const {subject,heading:title,message,highlight,status,next,help,steps}={...definitions[kind].email,...edits};
 const paragraphs=message?message.split('\n\n'):[];
 const result=(text,options)=>({subject,text,html:renderEmail({title,...options})});
 switch(kind){
  case 'acknowledge':
   return result([message,highlight+' '+status,next,help].join('\n\n'),
    {paragraphs:[message,{bold:highlight,rest:' '+status},next,help]});
  case 'onboarding': {
   const links=socialLinks.filter(([name])=>name==='Discord'||name==='WhatsApp').map(([name,url])=>({label:'Join '+name,url}));
   const url=origin+'/getting-started',items=steps.split('\n').filter(Boolean);
   return result([message,highlight,...items.map(step=>'• '+step),'Get started: '+url,...links.map(({label,url})=>label+': '+url),help].join('\n\n'),
    {paragraphs:[message,{bold:highlight}],steps:items,action:{label:'Get started',url},links,footer:[help]});
  }
  case 'inactivity': {
   const greeting='Hi '+name+',',portal=origin+'/';
   const footer=['If you need help getting involved or accessing the portal, email themoralcoalition@gmail.com. You can turn off these reminders in Settings > Email alerts.','-The Moral Coalition'];
   return result([greeting,message,'Open the TMC Portal: '+portal,...footer].join('\n\n'),
    {paragraphs:[greeting,...paragraphs],action:{label:'Open TMC Portal',url:portal},footer});
  }
  case 'deadline':
   return result([title,...paragraphs,...details.map(([key,value])=>key+': '+value)].join('\n')+'\n\nOpen your portal: '+link+'\n\n'+taskFooter,
    {paragraphs,details,action:{label:'View task',url:link},footer:[taskFooter]});
  case 'confirmation':
  case 'guest':
   return result([title,...paragraphs,...details.map(([,value])=>value),event,...(join?[join]:[]),link].join('\n\n'),
    {paragraphs,details,action:{label:'View event',url:event},links:[...(join?[{label:'Join online',url:join}]:[]),{label:'Cancel registration',url:link}]});
  default: throw Error('Unknown email');
 }
}

function validateEmail(defaults,input){
 if(!defaults||!input||typeof input!=='object'||Array.isArray(input))throw invalid('Choose an email.');
 const result={};
 for(const [key,value] of Object.entries(input)){
  if(!Object.hasOwn(defaults,key)||typeof value!=='string'||(!value.trim()&&defaults[key])||
     value.length>(key==='subject'?180:2000)||/[\0-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(value)||
     (key==='subject'&&/[\r\n]/.test(value)))throw invalid('Check the email fields and their length limits.');
  result[key]=value.trim().replace(/\r\n?/g,'\n');
 }
 return result;
}
function describe(kind,row){
 const definition=definitions[kind];
 return {kind,...definition,enabled:row?.enabled??true,timing:row?.timing??definition.timing,
  email:definition.email&&{...definition.email,...row?.content}};
}
async function listBuiltins(db){
 const {rows}=await db.query('SELECT * FROM portal_builtin_automation');
 return Object.keys(definitions).map(kind=>describe(kind,rows.find(row=>row.kind===kind)));
}

function registerBuiltins(app,{path,access,permissionWrite,publicPortalOrigin}){
 app.post(path+'/builtin/:kind',...access,async(req,res)=>{
  const {kind}=req.params;
  if(!Object.hasOwn(definitions,kind))throw invalid('Unknown built-in automation.',404);
  const definition=definitions[kind],input=req.body??{};
  const scheduling=input.enabled!==undefined||input.timing!==undefined;
  const editing=input.email!==undefined;
  const reset=input.restore===true;
  if(input.preview===true){
   if(!definition.email)throw invalid('This reminder has no email.');
   const origin=publicPortalOrigin();
   const edits=validateEmail(definition.email,input.email);
   return res.json(email(kind,edits,{origin,name:'Alex',link:origin+'/#preview',
    event:'https://www.themoralcoalition.org/events',join:'https://example.org/meeting',
    details:kind==='deadline'?[['Task','Prepare welcome materials'],['From','Alex']]:[['Event','Community meeting'],['Starts','Saturday at 10 AM'],['Location','Community hall']]}));
  }
  if(!reset&&!editing&&!scheduling)throw invalid('Choose settings to save.');
  if(input.enabled!==undefined&&typeof input.enabled!=='boolean')throw invalid('Choose enabled or disabled.');
  if(input.timing!==undefined&&(!definition.max||!Number.isInteger(input.timing)||input.timing<1||input.timing>definition.max))
   throw invalid('Choose a delivery time in range.');
  const changes=editing?validateEmail(definition.email,input.email):{};
  const permission=scheduling||!definition.email||allowed(req.user,'automations')?'automations':'automationEmail';
  const result=await permissionWrite(permission)(req.user,async(db,actor)=>{
   const manage=allowed(actor,'automations'),edit=allowed(actor,'automationEmail');
   if((scheduling&&!manage)||(editing&&!edit))throw invalid('Permission denied.',403);
   const {rows:[row]}=await db.query('SELECT * FROM portal_builtin_automation WHERE kind=$1 FOR UPDATE',[kind]);
   const previous=describe(kind,row);
   const active=reset&&manage?true:input.enabled??previous.enabled;
   const delay=reset&&manage?definition.timing:input.timing??previous.timing;
   const copy=reset&&edit?{}:{...row?.content,...changes};
   await db.query(`INSERT INTO portal_builtin_automation(kind,enabled,timing,content) VALUES($1,$2,$3,$4)
    ON CONFLICT(kind) DO UPDATE SET enabled=EXCLUDED.enabled,timing=EXCLUDED.timing,content=EXCLUDED.content`,[kind,active,delay??null,copy]);
   if(kind==='onboarding'&&delay!==previous.timing){
    // Preserve the generation, retry schedule and 23-hour delivery window.
    await db.query(`UPDATE membership_delivery d SET run_at=a.decided_at+$1*INTERVAL '24 hours',
     expires_at=a.decided_at+$1*INTERVAL '24 hours'+INTERVAL '23 hours'
     FROM membership_applications a WHERE a.id=d.application_id AND d.kind='onboarding' AND a.decided_at IS NOT NULL
     AND d.sent_at IS NULL AND d.failed_at IS NULL AND d.admin_resend_at IS NULL AND d.attempts=0 AND d.claimed_until IS NULL`,[delay]);
   }
   return {ok:true};
  });
  res.status(result.status??200).json(result.body??result);
 });
}
module.exports={schema,enabled,timing,content,email,taskFooter,listBuiltins,registerBuiltins};

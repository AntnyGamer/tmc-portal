'use strict';
const {productionMain}=require('./deployment-env');
const {problem}=require('./member-hub-common');
const SITE_ID='68de9035-aaf3-48d0-93b5-844476b75552';
const BASE='https://www.wixapis.com';
const UUID=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const PAGE_SIZE=10;
const REASON='custom.membership-application-reaso-qaxmne';
const LEGACY_REASON='custom.reason-uufgyrfnfimokhwdcxylbbrlblrz';
const REFERRAL='custom.tmc-referral-code-ycwpgzebelmbqrizy';
const text=value=>typeof value==='string'?value:'';
function applicant(member,contact){
 const info=contact.info||{},fields=info.extendedFields?.items||{};
 const raw=text(fields[REASON])||text(fields[LEGACY_REASON]);
 const match=raw.match(/\s*\[((?:Terms\/Privacy|Terms accepted:)[^\]]+)\]\s*$/);
 const address=(info.addresses?.items||[]).map(({address:a={}})=>[a.addressLine1||a.addressLine,a.addressLine2,a.city,a.subdivision,a.postalCode,a.country].filter(Boolean).join(', ')).filter(Boolean).join('; ');
 return {id:member.id,name:[info.name?.first||member.contact?.firstName,info.name?.last||member.contact?.lastName].filter(Boolean).join(' ')||'Unnamed applicant',email:text(member.loginEmail),phone:(info.phones?.items||[]).map(p=>text(p.phone)).filter(Boolean).join(', ')||(member.contact?.phones||[]).join(', '),birthdate:text(info.birthdate||member.contact?.birthdate),address,reason:match?raw.slice(0,match.index):raw,consent:match?.[1]||'',subscription:text(fields['emailSubscriptions.subscriptionStatus']),referral:text(fields[REFERRAL]),submitted:text(member.createdDate)};
}
function reviewConfig(){
 if(!productionMain())return {};
 const writeKey=process.env.WIX_APPLICATION_REVIEW_API_KEY;
 return {readKey:process.env.WIX_MEMBERSHIP_API_KEY||writeKey,writeKey};
}
async function wixRequest(key,path,body,request=fetch){
 try{
  const response=await request(BASE+path,{method:body===undefined?'GET':'POST',headers:{Authorization:key,'wix-site-id':SITE_ID,'Content-Type':'application/json'},...(body===undefined?{}:{body:JSON.stringify(body)}),redirect:'error',signal:AbortSignal.timeout(8000)});
  if(!response.ok)throw Error('Wix request failed.');
  return await response.json();
 }catch{throw problem('Wix could not complete the request. Refresh to check the current status before retrying.',503);}
}
async function queryPendingMembers(key,offset,limit,request){
 const result=await wixRequest(key,'/members/v1/members/query',{query:{filter:{status:'PENDING'},paging:{limit,offset}},fieldsets:['FULL']},request);
 if(!Array.isArray(result.members)||!Number.isSafeInteger(result.metadata?.total)||result.metadata.total<0||result.members.length>limit)
  throw problem('Unexpected Wix membership response.',503);
 return result;
}
async function applicationContact(key,member,request){
 if(member.status!=='PENDING'||!UUID.test(member.id||'')||!UUID.test(member.contactId||''))throw problem('Unexpected Wix member record.',503);
 const {contact}=await wixRequest(key,'/contacts/v4/contacts/'+member.contactId,undefined,request);
 if(contact?.id!==member.contactId)throw problem('Unexpected Wix contact record.',503);
 return contact;
}
async function checkApplicationAccess(key,request=fetch){
 const {members}=await queryPendingMembers(key,0,1,request);
 if(!members.length)return 'Configured';
 await applicationContact(key,members[0],request);
}
async function matchingWixMembers(key,email,request){
 const {members,metadata}=await wixRequest(key,'/members/v1/members/query',{
  query:{filter:{loginEmail:{$eq:email}},paging:{limit:2,offset:0}},fieldsets:['EXTENDED']
 },request);
 if(!Array.isArray(members)||metadata?.total!==members.length||
  members.some(m=>typeof m.loginEmail!=='string'||m.loginEmail.trim().toLowerCase()!==email))
  throw problem('Wix could not verify whether this email has an existing membership.',503);
 return members;
}
async function findWixMember(key,email,request=fetch){
 return (await matchingWixMembers(key,email,request)).length>0;
}
async function approvedWixMembership(key,email,request=fetch){
 const members=await matchingWixMembers(key,email,request);
 if(!members.length)return null;
 const [member]=members;
 if(members.length!==1||member.status!=='APPROVED')
  throw problem('This email has a Wix membership that requires review in the legacy queue.',409);
 if(!UUID.test(member.id||'')||!UUID.test(member.contactId||''))
  throw problem('Wix returned an incomplete membership association.',503);
 const {contact}=await wixRequest(key,'/contacts/v4/contacts/'+member.contactId+'?fields=info.extendedFields',undefined,request);
 if(contact?.id!==member.contactId)throw problem('Wix returned an unexpected contact.',503);
 const value=contact.info?.extendedFields?.items?.[REFERRAL];
 return {id:member.id,contactId:contact.id,referral:typeof value==='string'&&/^[2-9A-HJ-NP-Z]{8}$/i.test(value)?value.toUpperCase():null};
}
async function listApplications(key,offset,request=fetch){
 const result=await queryPendingMembers(key,offset,PAGE_SIZE,request);
 const items=[];
 for(let i=0;i<result.members.length;i+=5){
  const batch=await Promise.all(result.members.slice(i,i+5).map(async member=>
   applicant(member,await applicationContact(key,member,request))));
  items.push(...batch);
 }
 return {items,nextOffset:items.length&&offset+items.length<result.metadata.total?offset+items.length:null};
}
async function decideApplication(key,id,decision,request=fetch){
 if(typeof id!=='string'||!UUID.test(id)||!['approve','block'].includes(decision))throw problem('Invalid application decision.');
 const {member}=await wixRequest(key,'/members/v1/members/'+id+'?fieldsets=FULL',undefined,request);
 if(member?.id!==id||member.status!=='PENDING')throw problem('This application is no longer pending. Refresh the list.',409);
 const result=await wixRequest(key,'/members/v1/members/'+id+'/'+decision,{},request);
 if(result.member?.id!==id||result.member.status!==(decision==='approve'?'APPROVED':'BLOCKED'))throw problem('Wix did not confirm the decision. Refresh before retrying.',503);
}
function registerWixApplications(app,{session,requireMember,requireAdmin,config=reviewConfig,request=fetch}){
 const admin=[session,requireMember,requireAdmin];
 const deciding=new Set();
 app.get('/api/hub/applications',...admin,async(req,res)=>{
  const {readKey,writeKey}=config();
  if(!readKey)return res.json({configured:false,canDecide:false,items:[],nextOffset:null});
  const raw=req.query.offset??'0';
  if(typeof raw!=='string'||!/^\d{1,6}$/.test(raw))throw problem('Invalid application page.');
  res.json({configured:true,canDecide:!!writeKey,...await listApplications(readKey,Number(raw),request)});
 });
 app.post('/api/hub/applications/:id',...admin,async(req,res)=>{
  const {writeKey}=config();
  if(!writeKey)throw problem('Wix application decisions are not configured.',503);
  const id=req.params.id.toLowerCase();
  if(deciding.has(id))throw problem('An application decision is already in progress.',409);
  deciding.add(id);
  try{await decideApplication(writeKey,id,req.body?.decision,request);res.json({ok:true});}
  finally{deciding.delete(id);}
 });
}
module.exports={registerWixApplications,applicant,checkApplicationAccess,listApplications,decideApplication,reviewConfig,findWixMember,approvedWixMembership};

'use strict';
const {productionMain}=require('./deployment-env');
const {problem}=require('./member-hub-common');
const SITE_ID='68de9035-aaf3-48d0-93b5-844476b75552';
const BASE='https://www.wixapis.com';
const UUID=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const REFERRAL='custom.tmc-referral-code-ycwpgzebelmbqrizy';
function reviewConfig(){
 if(!productionMain())return {};
 return {readKey:process.env.WIX_MEMBERSHIP_API_KEY};
}
async function wixRequest(key,path,body,request=fetch){
 try{
  const response=await request(BASE+path,{method:body===undefined?'GET':'POST',headers:{Authorization:key,'wix-site-id':SITE_ID,'Content-Type':'application/json'},...(body===undefined?{}:{body:JSON.stringify(body)}),redirect:'error',signal:AbortSignal.timeout(8000)});
  if(!response.ok)throw Error('Wix request failed.');
  return await response.json();
 }catch{throw problem('Wix could not complete the request. Refresh to check the current status before retrying.',503);}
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
  throw problem('This email has an unresolved historical Wix membership. Review the existing record before approving.',409);
 if(!UUID.test(member.id||'')||!UUID.test(member.contactId||''))
  throw problem('Wix returned an incomplete membership association.',503);
 const {contact}=await wixRequest(key,'/contacts/v4/contacts/'+member.contactId+'?fields=info.extendedFields',undefined,request);
 if(contact?.id!==member.contactId)throw problem('Wix returned an unexpected contact.',503);
 const value=contact.info?.extendedFields?.items?.[REFERRAL];
 return {id:member.id,contactId:contact.id,referral:typeof value==='string'&&/^[2-9A-HJ-NP-Z]{8}$/i.test(value)?value.toUpperCase():null};
}
module.exports={reviewConfig,findWixMember,approvedWixMembership};

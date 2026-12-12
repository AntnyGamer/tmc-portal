'use strict';
const {permissionSql}=require('./permissions');
const {deploymentBranch,isPreview}=require('./deployment-env');
const path=require('node:path');
const {isDeepStrictEqual}=require('node:util');
const express=require('express');
const crypto=require('node:crypto');
const {problem,field}=require('./member-hub-common');
const defaultRules=require('../../content/member-rules.json');
const defaultOffers=Object.freeze([{id:'recruitment',title:'Membership recruitment drive'},{id:'donation',title:'Fundraising promo'}]);
const DEFAULT_OFFERS_BY_ID=new Map(defaultOffers.map(x=>[x.id,x]));
const PNG_MAGIC=Buffer.from('89504e470d0a1a0a','hex');
const schema=`
 CREATE TABLE IF NOT EXISTS portal_member_content (
  scope TEXT NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('rules','offers')),
  revision INTEGER NOT NULL DEFAULT 1,
  body JSONB NOT NULL,
  ack_token VARCHAR(16) NOT NULL DEFAULT '',
  PRIMARY KEY(scope,kind)
 );
`;
const MAX_OFFERS=10,MAX_IMAGE=4*1024*1024;
function contentScope(){
 const branch=deploymentBranch();
 return (isPreview()||(branch&&branch!=='main'))?
  'preview-'+crypto.createHash('sha256').update(branch||'preview').digest('hex').slice(0,16):'production';
}
function rulesVersion(token=''){
 const configured=String(process.env.MEMBER_RULES_VERSION||'1');
 const base=/^[a-zA-Z0-9._-]{1,40}$/.test(configured)?configured:'1';
 return token?base+'-'+token:base;
}
function validatedRules(r){
 if(!r||!Array.isArray(r.items)||!r.items.length||r.items.length>20)throw problem('Enter between 1 and 20 rules.');
 return {intro:field(r.intro,'introduction',1500),heading:field(r.heading,'heading',180,true),
  items:r.items.map(x=>({label:field(x?.label,'rule title',180,true),text:field(x?.text,'rule text',1500,true)})),
  closing:field(r.closing,'closing text',2000),note:field(r.note,'note',1500)};
}
function validateImage(value){
 if(typeof value!=='string'||value.length>Math.ceil(MAX_IMAGE/3)*4)throw problem('Choose a PNG, JPEG or WebP image up to 4 MB.');
 const bytes=Buffer.from(value,'base64');
 if(!bytes.length||bytes.length>MAX_IMAGE||bytes.toString('base64')!==value)throw problem('Invalid image.');
 const mime=bytes.length>=24&&bytes.subarray(0,8).equals(PNG_MAGIC)&&bytes.toString('ascii',12,16)==='IHDR'?'image/png':
  bytes.length>=4&&bytes[0]===255&&bytes[1]===216&&bytes[2]===255&&bytes.at(-2)===255&&bytes.at(-1)===217?'image/jpeg':
  bytes.length>=16&&bytes.toString('ascii',0,4)==='RIFF'&&bytes.toString('ascii',8,12)==='WEBP'?'image/webp':null;
 if(!mime)throw problem('Choose a PNG, JPEG or WebP image.');
 return {image:value,mime};
}
async function getRulesToken(pool,scope){
 const {rows:[row]}=await pool.query("SELECT ack_token FROM portal_member_content WHERE scope=$1 AND kind='rules'",[scope]);
 return row?.ack_token||'';
}
async function getContent(pool,scope,kind){
 const {rows:[row]}=await pool.query('SELECT revision,body,ack_token FROM portal_member_content WHERE scope=$1 AND kind=$2',[scope,kind]);
 return row||{revision:0,body:kind==='rules'?defaultRules:defaultOffers,ack_token:''};
}
function checkRevision(body,current){
 if(!Number.isSafeInteger(body?.revision)||body.revision!==current.revision)throw problem('This page changed. Refresh it before editing again.',409);
}
async function saveContent(pool,scope,kind,current,body,token,user){
 const result=await pool.query(`INSERT INTO portal_member_content(scope,kind,revision,body,ack_token)
 SELECT $1,$2,$3+1,$4::jsonb,$5 WHERE EXISTS(SELECT 1 FROM people WHERE id=$6 AND ${permissionSql('content')} AND is_active AND password_hash IS NOT NULL AND credential_version=$7)
 ON CONFLICT(scope,kind) DO UPDATE SET revision=EXCLUDED.revision,body=EXCLUDED.body,ack_token=EXCLUDED.ack_token
 WHERE portal_member_content.revision=$3 RETURNING revision`,[scope,kind,current.revision,JSON.stringify(body),token,user.personId,user.version]);
 if(!result.rowCount)throw problem('The page changed or your administrator access was revoked. Refresh and try again.',409);
}
function registerMemberContent(app,{pool,member,admin,changes}){
 const scope=contentScope(),ackId=scope==='production'?'portal-member-rules':'portal-member-rules-'+scope;
 app.get('/api/rules/acknowledgments',...admin,async(req,res)=>{
  const version=rulesVersion(await getRulesToken(pool,scope));
  const {rows}=await pool.query(`SELECT p.id::text,p.name,p.portal_type,k.acknowledged_at FROM people p
   LEFT JOIN portal_acknowledgments k ON k.person_id=p.id AND k.kind='rules' AND k.item_id=$2 AND k.revision=$1
   WHERE p.is_active=TRUE AND p.password_hash IS NOT NULL ORDER BY p.name`,[version,ackId]);
  res.json({people:rows,version});
 });
 app.get(['/api/rules','/api/hub/rules'],...member,async(req,res)=>{
  const current=/^\/api\/hub\//i.test(req.path)?await getContent(pool,scope,'rules'):null;
  const version=rulesVersion(current?current.ack_token:await getRulesToken(pool,scope));
  const {rows}=await pool.query("SELECT acknowledged_at FROM portal_acknowledgments WHERE person_id=$1 AND kind='rules' AND item_id=$3 AND revision=$2",[req.user.personId,version,ackId]);
  res.json({url:'/member-rules',version,acknowledged:!!rows.length,acknowledgedAt:rows[0]?.acknowledged_at||null,
   ...(current?{rules:current.body,revision:current.revision}:{})});
 });
 app.post('/api/rules/acknowledge',...member,async(req,res)=>{
  const token=await getRulesToken(pool,scope),version=rulesVersion(token);
  if(req.body?.version!==version)throw problem('The rules changed. Read the current version before acknowledging.',409);
  await pool.query(`WITH acknowledged AS (
    INSERT INTO portal_acknowledgments(person_id,kind,item_id,revision)
    VALUES($1,'rules',$3,$2) ON CONFLICT(person_id,kind,item_id)
    DO UPDATE SET revision=EXCLUDED.revision,acknowledged_at=NOW() RETURNING person_id
   )
   INSERT INTO hub_profiles(person_id,onboarding_steps) SELECT person_id,ARRAY['rules'] FROM acknowledged
   ON CONFLICT(person_id) DO UPDATE SET onboarding_steps=array_append(hub_profiles.onboarding_steps,'rules')
   WHERE NOT ('rules'=ANY(hub_profiles.onboarding_steps))`,[req.user.personId,version,ackId]);
  res.json({ok:true,version});
 });
 app.patch('/api/hub/rules',...admin,express.json({limit:'256kb'}),async(req,res)=>{
  const current=await getContent(pool,scope,'rules');
  checkRevision(req.body,current);
  if(typeof req.body.requireAcknowledgment!=='boolean')throw problem('Choose whether to require renewed acknowledgment.');
  const rules=validatedRules(req.body.rules);
  if(!req.body.requireAcknowledgment&&isDeepStrictEqual(rules,current.body))return res.json({ok:true});
  const token=req.body.requireAcknowledgment?crypto.randomBytes(8).toString('hex'):current.ack_token;
  await saveContent(pool,scope,'rules',current,rules,token,req.user);
  if(scope==='production')await changes(req.user,'member_rules_updated','Member rules',req.body.requireAcknowledgment?'Renewed acknowledgment required':'');
  res.json({ok:true});
 });
 app.get('/api/hub/offers',...member,async(req,res)=>{
  const {rows:[row]}=await pool.query(`SELECT revision,(SELECT COALESCE(jsonb_agg(value - 'image' - 'mime' ORDER BY ordinality),'[]'::jsonb)
   FROM jsonb_array_elements(body) WITH ORDINALITY) AS items FROM portal_member_content WHERE scope=$1 AND kind='offers'`,[scope]);
  res.json(row||{revision:0,items:defaultOffers});
 });
 app.get('/api/hub/offers/:id/image',...member,async(req,res,next)=>{
  const id=req.params.id;
  if(!/^[a-z0-9-]{1,40}$/.test(id))throw problem('Offer not found.',404);
  const {rows:[row]}=await pool.query(`SELECT (SELECT value FROM jsonb_array_elements(body) WHERE value->>'id'=$2 LIMIT 1) AS item
    FROM portal_member_content WHERE scope=$1 AND kind='offers'`,[scope,id]);
  const item=row?row.item:DEFAULT_OFFERS_BY_ID.get(id);
  if(!item)throw problem('Offer not found.',404);
  res.setHeader('Cache-Control','private, no-store');
  if(item.image)return res.type(item.mime).send(Buffer.from(item.image,'base64'));
  if(!DEFAULT_OFFERS_BY_ID.has(id))throw problem('Offer not found.',404);
  res.sendFile(id+'.png',{root:path.resolve(__dirname,'../../content/offers'),cacheControl:false},error=>{if(error)next(error);});
 });
 app.patch('/api/hub/offers',...admin,express.json({limit:'6mb'}),async(req,res)=>{
  const current=await getContent(pool,scope,'offers');
  checkRevision(req.body,current);
  const {action,id,title,image}=req.body,items=current.body.slice();
  const index=items.findIndex(x=>x.id===id);
  if(action==='add'){
   if(items.length>=MAX_OFFERS)throw problem('A maximum of 10 offers is allowed.');
   items.push({id:crypto.randomUUID(),title:field(title,'offer title',180,true),...validateImage(image)});
  }else{
   if(index<0)throw problem('Offer not found.',404);
   if(action==='update'){
    items[index]={...items[index],title:field(title,'offer title',180,true),...(image===undefined?{}:validateImage(image))};
   }else if(action==='remove')items.splice(index,1);
   else if(action==='up'||action==='down'){
    const other=index+(action==='up'?-1:1);
    if(other<0||other>=items.length)throw problem('Offer is already at the end of the list.');
    [items[index],items[other]]=[items[other],items[index]];
   }else throw problem('Invalid offer action.');
  }
  if(isDeepStrictEqual(items,current.body))return res.json({ok:true});
  await saveContent(pool,scope,'offers',current,items,'',req.user);
  if(scope==='production')await changes(req.user,'member_offers_updated','Member offers',action);
  res.json({ok:true});
 });
}
module.exports={schema,registerMemberContent};

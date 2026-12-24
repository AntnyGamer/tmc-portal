'use strict';
const express=require('express');
const {withTransaction}=require('../data/transaction');
const {problem}=require('./member-hub-common');

const schema=`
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
   const {rows:[actor]}=await db.query('SELECT p.id FROM people p JOIN portal_sessions s ON s.person_id=p.id WHERE p.id=$1 AND p.credential_version=$2 AND p.is_active AND p.is_admin AND p.password_hash IS NOT NULL AND s.id=$3 AND s.expires_at>NOW() FOR SHARE OF p,s',[req.user.personId,req.user.version,req.user.sid]);
   if(!actor)throw problem('Administrator access required.',403);
   if(configured[platform]!==true)throw problem('This bot is not configured.',409);
   await db.query('INSERT INTO bot_integration_settings(platform,enabled) VALUES($1,$2) ON CONFLICT(platform) DO UPDATE SET enabled=EXCLUDED.enabled',[platform,enabled]);
   return status(db);
  }));
 });
}
module.exports={schema,integrationEnabled,requireIntegrationEnabled,registerBotIntegrations};

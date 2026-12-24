'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {guildMetadata,guildRoles}=require('../src/portal/discord-role-eligibility');

const guild='100000000000000001',application='100000000000000002';
const config={guild,application};
const bot={id:'100000000000000005',name:'Bot',position:10,permissions:'8',managed:true};
const role=(id,position,permissions='0',managed=false)=>({id:'1000000000000000'+id,name:'Role '+id,position,permissions,managed});
const flags=(...bits)=>String(bits.reduce((mask,bit)=>mask|(1n<<BigInt(bit)),0n));
const request=(roles,channels=[],botRoles=[bot.id])=>async path=>{
 if(path.endsWith('/channels'))return channels;
 if(path.endsWith('/roles'))return [{id:guild,name:'@everyone',position:0,permissions:'0'},bot,...roles];
 if(path.endsWith('/members/'+application))return {roles:botRoles};
 throw Error('Unexpected Discord route: '+path);
};
const metadata=(roles,channels=[],botRoles=[bot.id])=>guildMetadata(request(roles,channels,botRoles),config);

test('ordinary and privileged roles below the bot are eligible regardless of server permissions',async()=>{
 const rolesToAssign=[role('10',5,flags(10,11,51,52)),role('11',4,flags(3)),role('12',3,flags(28,40)),role('13',2,flags(7)),role('14',1,flags(60))];
 const {roles}=await metadata(rolesToAssign);
 for(const expected of rolesToAssign)assert.deepEqual(roles.find(r=>r.id===expected.id),{...expected,eligible:true,reason:''});
 assert.ok(!roles.some(r=>r.id===guild));
});
test('role-specific channel permissions do not restrict administrator-selected roles',async()=>{
 const member=role('10',5);
 const channels=[{permission_overwrites:[{id:member.id,type:0,allow:flags(13,28),deny:'0'}]}];
 const {roles,channels:savedChannels}=await metadata([member],channels);
 assert.equal(roles.find(r=>r.id===member.id).eligible,true);
 assert.deepEqual(savedChannels,channels);
});
test('hierarchy honors tied positions, the highest bot role and managed roles',async()=>{
 const lowerTie=role('10',10),higherTie=role('03',10),higher=role('11',11),managed=role('12',1,'0',true),extraBot=role('13',9);
 const {roles}=await metadata([lowerTie,higherTie,higher,managed,extraBot],[],[extraBot.id,bot.id]);
 assert.deepEqual(roles.map(r=>r.id),[higher.id,higherTie.id,bot.id,lowerTie.id,extraBot.id,managed.id]);
 assert.equal(roles.find(r=>r.id===lowerTie.id).eligible,true);
 for(const target of [higherTie,higher,bot,managed])assert.equal(roles.find(r=>r.id===target.id).eligible,false);
});
test('missing or invalid bot hierarchy fails closed',async()=>{
 const member=role('10',5);
 const {roles}=await metadata([member],[],[]);
 assert.equal(roles.find(r=>r.id===member.id).reason,'Role hierarchy could not be verified');
 await assert.rejects(metadata([],[],['100000000000000099']),/metadata is unavailable/);
 await assert.rejects(metadata([role('10',-1)]),/metadata is unavailable/);
});
test('periodic role lookup does not depend on channels',async()=>{
 const privileged=role('10',5,flags(3,28)),mock=request([privileged]);
 const calls=[];
 const roles=await guildRoles(async path=>{
  calls.push(path);
  assert.ok(!path.endsWith('/channels'));
  return mock(path);
 },config);
 assert.equal(roles.find(r=>r.id===privileged.id).eligible,true);
 assert.equal(calls.length,2);
});

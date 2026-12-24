'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {guildMetadata}=require('../src/portal/discord-role-eligibility');

const guild='100000000000000001',application='100000000000000002';
const config={guild,application};
const bot={id:'100000000000000005',name:'Bot',position:10,permissions:'8',managed:true};
const role=(id,position,permissions='0',managed=false)=>({id:'1000000000000000'+id,name:'Role '+id,position,permissions,managed});
const flags=(...bits)=>String(bits.reduce((mask,bit)=>mask|(1n<<BigInt(bit)),0n));
const metadata=(roles,channels=[],botRoles=[bot.id])=>guildMetadata(async path=>{
 if(path.endsWith('/channels'))return channels;
 if(path.endsWith('/roles'))return [{id:guild,name:'@everyone',position:0,permissions:'0'},bot,...roles];
 if(path.endsWith('/members/'+application))return {roles:botRoles};
 throw Error('Unexpected Discord route: '+path);
},config);

test('ordinary roles with new pin and slowmode permissions can be selected',async()=>{
 const member=role('10',5,flags(10,11,51,52));
 const {roles}=await metadata([member],[{permission_overwrites:[{id:member.id,type:0,allow:flags(51,52),deny:'0'}]}]);
 assert.deepEqual(roles.find(r=>r.id===member.id),{...member,eligible:true,reason:''});
 assert.ok(!roles.some(r=>r.id===guild));
});
test('admin bot still cannot enable management, moderation, analytics or unknown flags',async()=>{
 const restricted=[role('10',5,flags(3)),role('11',4,flags(28)),role('12',3,flags(40)),role('13',2,flags(7)),role('14',1,flags(60))];
 const {roles}=await metadata(restricted);
 for(const [index,name] of ['Administrator','Manage Roles','Timeout Members','View Audit Log','Unknown permission flags'].entries()){
  const result=roles.find(r=>r.id===restricted[index].id);
  assert.equal(result.eligible,false);
  assert.ok(result.reason.includes(name));
 }
});
test('role-specific restricted channel grants block assignment but denies and member overwrites do not',async()=>{
 const member=role('10',5),other=role('11',4);
 const {roles}=await metadata([member,other],[{permission_overwrites:[
  {id:member.id,type:0,allow:flags(13),deny:'0'},
  {id:other.id,type:0,allow:'0',deny:flags(13)},
  {id:other.id,type:1,allow:flags(13),deny:'0'}
 ]}]);
 assert.equal(roles.find(r=>r.id===member.id).reason,'Restricted channel permissions: Manage Messages');
 assert.equal(roles.find(r=>r.id===other.id).eligible,true);
});
test('hierarchy honors tied positions, the highest bot role and managed roles',async()=>{
 const lowerTie=role('10',10),higherTie=role('03',10),higher=role('11',11),managed=role('12',1,'0',true),extraBot=role('13',9);
 const {roles}=await metadata([lowerTie,higherTie,higher,managed,extraBot],[],[extraBot.id,bot.id]);
 assert.deepEqual(roles.map(r=>r.id),[higher.id,higherTie.id,bot.id,lowerTie.id,extraBot.id,managed.id]);
 assert.equal(roles.find(r=>r.id===lowerTie.id).eligible,true);
 for(const target of [higherTie,higher,bot,managed])assert.equal(roles.find(r=>r.id===target.id).eligible,false);
});
test('missing bot hierarchy or malformed permissions fail closed',async()=>{
 const member=role('10',5,'not a bitfield');
 const {roles}=await metadata([member],[],[]);
 assert.match(roles.find(r=>r.id===member.id).reason,/Role hierarchy could not be verified.*Permissions could not be verified/);
 await assert.rejects(metadata([],[],['100000000000000099']),/metadata is unavailable/);
});

'use strict';

const {Pool}=require('pg');
const {initializeDatabase,encodePassword}=require('../server');

const ADMIN_EMAIL='preview-admin@example.invalid';
const ADMIN_PASSWORD='PreviewOnly109!';

async function seed(){
 await initializeDatabase();
 const db=new Pool({connectionString:process.env.DATABASE_URL});
 try{
  await db.query(`CREATE TABLE IF NOT EXISTS tmc_preview_seed_state (
   version INTEGER PRIMARY KEY,
   seeded_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`);
  const {rows:[existing]}=await db.query('SELECT version FROM tmc_preview_seed_state WHERE version=1');
  if(existing)return;

  await db.query('BEGIN');
  try{
  const adminHash=await encodePassword(ADMIN_PASSWORD);
  const {rows:[admin]}=await db.query(
   `INSERT INTO people(name,rank,roles,password_hash,is_admin,portal_type,member_since,email_address,participation_mode)
    VALUES('Preview Admin','President',ARRAY['President']::text[],$1,TRUE,'leadership','2026-01-01',$2,'in_person')
    RETURNING id`,[adminHash,ADMIN_EMAIL]);

  const members=[
   ['Jan Miller','Member','member','remote','2026-01-14'],
   ['Janet Smith','Member','member','in_person','2026-04-27'],
   ['Aaron Janes','Member','member',null,'2026-05-02'],
   ['Unspecified Member','Member','member',null,'2026-05-03'],
   ['Jan Volunteer','Volunteer','volunteer',null,'2026-05-04']
  ];
  for(const [name,rank,label,participation,since] of members){
   await db.query(
    `INSERT INTO people(name,rank,roles,is_admin,portal_type,other_label,participation_mode,member_since,email_address)
     VALUES($1,$2,ARRAY[]::text[],FALSE,'other',$3,$4,$5,$6)`,
    [name,rank,label,participation,since,name.toLowerCase().replaceAll(' ','-')+'@example.invalid']);
  }

  const applications=[
   {id:'11111111-1111-4111-8111-111111111111',email:'waiting@example.invalid',first:'Waiting',last:'Applicant',status:'unverified',sent:true},
   {id:'22222222-2222-4222-8222-222222222222',email:'failed@example.invalid',first:'Failed',last:'Applicant',status:'unverified',sent:false},
   {id:'33333333-3333-4333-8333-333333333333',email:'verified@example.invalid',first:'Verified',last:'Applicant',status:'pending',sent:true}
  ];
  for(const item of applications){
   const details={
    first:item.first,last:item.last,phone:'+15555550100',birthdate:'2000-01-01',
    address:'Preview-only sample address',reason:'Synthetic application data for preview testing.',
    referral:null,minor:false,termsVersion:'2026',privacyPolicyVersion:'2026',
    parentalPermissionAttested:false,newsletter:false
   };
   const generation=item.id.replace(/^[0-9a-f]{8}/,'aaaaaaaa');
   await db.query(
    `INSERT INTO membership_applications(id,email,details,status,submitted_at,verify_expires_at,verified_at)
     VALUES($1,$2,$3::jsonb,$4,NOW()-INTERVAL '2 hours',NOW()+INTERVAL '24 hours',
      CASE WHEN $4='pending' THEN NOW()-INTERVAL '2 hours' ELSE NULL END)`,
    [item.id,item.email,JSON.stringify(details),item.status]);
   const kind=item.status==='pending'?'acknowledge':'verify';
   await db.query(
    `INSERT INTO membership_delivery(application_id,kind,generation,run_at,expires_at,attempts,sent_at,failed_at,last_error)
     VALUES($1,$2,$3,NOW()-INTERVAL '1 hour',NOW()+INTERVAL '24 hours',1,
      CASE WHEN $4 THEN NOW()-INTERVAL '1 hour' ELSE NULL END,
      CASE WHEN $4 THEN NULL ELSE NOW()-INTERVAL '1 hour' END,
      CASE WHEN $4 THEN NULL ELSE 'delivery_failed' END)`,
    [item.id,kind,generation,item.sent]);
   if(item.sent){
    await db.query(
     `INSERT INTO membership_delivery_history(application_id,kind,recipient,generation,sent_at)
      VALUES($1,$2,$3,$4,NOW()-INTERVAL '1 hour')`,
     [item.id,kind,item.email,generation]);
   }
  }
  await db.query('INSERT INTO tmc_preview_seed_state(version) VALUES(1)');
  await db.query('COMMIT');
  console.log(`Seeded fictional preview data for admin ${admin.id} (${ADMIN_EMAIL}).`);
  }catch(error){
   await db.query('ROLLBACK').catch(()=>{});
   throw error;
  }
 }finally{
  await db.end();
 }
}

seed().then(()=>process.exit(0)).catch(error=>{
 console.error('Preview seed failed:',error.code||error.name);
 process.exit(1);
});

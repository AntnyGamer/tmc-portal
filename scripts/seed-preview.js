'use strict';

const {Pool}=require('pg');
const {initializeDatabase,encodePassword}=require('../server');

const ADMIN_EMAIL='preview-admin@example.invalid';
const ADMIN_PASSWORD='TMC_PREVIEW';

async function seed(){
 if(process.env.TMC_DEPLOYMENT_PREVIEW!=='true')throw Error('Preview seed requires preview environment');
 await initializeDatabase();
 const db=new Pool({connectionString:process.env.DATABASE_URL});
 try{
  await db.query(`CREATE TABLE IF NOT EXISTS tmc_preview_seed_state (
   version INTEGER PRIMARY KEY,
   seeded_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`);
  const {rows:[existing]}=await db.query('SELECT version FROM tmc_preview_seed_state WHERE version=1');
  if(!existing){
   await db.query('BEGIN');
   try{
    const adminHash=await encodePassword(ADMIN_PASSWORD);
    const {rows:[admin]}=await db.query(
     `INSERT INTO people(name,rank,roles,password_hash,is_admin,portal_type,member_since,email_address,participation_mode)
      VALUES('Preview Admin','President',ARRAY['President']::text[],$1,TRUE,'leadership','2026-01-01',$2,'in_person')
      RETURNING id`,[adminHash,ADMIN_EMAIL]);

    const members=[
     ['Alex Morgan','Member','member','remote','2026-01-14'],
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
  }

  await db.query(`UPDATE people SET name='Alex Morgan',email_address='alex-morgan@example.invalid'
   WHERE name='Jan Miller' AND email_address='jan-miller@example.invalid' AND portal_type='other' AND NOT is_admin`);

  const {rows:[seededV2]}=await db.query('SELECT version FROM tmc_preview_seed_state WHERE version=2');
  if(!seededV2){
   await db.query('BEGIN');
   try{
    const {rows:people}=await db.query("SELECT id,name,is_admin FROM people WHERE name IN ('Preview Admin','Alex Morgan','Janet Smith') ORDER BY id");
    const admin=people.find(p=>p.is_admin);
    const alex=people.find(p=>p.name==='Alex Morgan');
    const janet=people.find(p=>p.name==='Janet Smith');
    if(admin){
     await db.query(
      `INSERT INTO tasks(person_id,title,notes,status,due_date,due_at,goal_count,progress_count,repeat_days,cycle_started_at)
       VALUES
        ($1,'Review preview membership queue','Check pending and unverified fictional applications.','current',CURRENT_DATE+3,NOW()+INTERVAL '3 days',3,1,NULL,NULL),
        ($1,'Weekly community outreach check-in','Log outreach contacts for this cycle.','current',CURRENT_DATE+7,NOW()+INTERVAL '7 days',5,2,7,NOW()-INTERVAL '2 days')`,
      [admin.id]);
     if(alex){
      await db.query(
       `INSERT INTO tasks(person_id,title,notes,status,due_date,due_at,completed_at,completed_from)
        VALUES
         ($1,'Prepare welcome packet','Fictional overdue member task for testing.','current',CURRENT_DATE-2,NOW()-INTERVAL '2 days',NULL,NULL),
         ($2,'Confirm Q4 volunteer roster','Sample completed task for history view.','completed',CURRENT_DATE-1,NOW()-INTERVAL '1 day',NOW()-INTERVAL '1 day','current')`,
       [alex.id,janet?janet.id:admin.id]);
     }
     await db.query(
      `INSERT INTO portal_announcements(title,body,audience,pinned,creator_id,creator_name)
       VALUES
        ('Welcome to the Isolated Preview','All accounts, applications, events, tasks, and resources here are fictional preview data.','all',TRUE,$1,'Preview Admin'),
        ('Leadership Preview Notes','Simulated email and push flows are active for testing without sending real messages.','leadership',FALSE,$1,'Preview Admin')`,
      [admin.id]);
     const {rows:[upcoming]}=await db.query(
      `INSERT INTO hub_activities(kind,title,description,audience,mode,location,time_zone,starts_at,ends_at,capacity,published,creator_id,event_tag)
       VALUES('event','Preview Community Town Hall','Fictional upcoming event for testing calendar, RSVP, and attendance tools.','all','hybrid','Community Hall & Zoom','America/New_York',NOW()+INTERVAL '5 days',NOW()+INTERVAL '5 days 2 hours',50,TRUE,$1,'tmc_hosted')
       RETURNING id`,[admin.id]);
     const {rows:[past]}=await db.query(
      `INSERT INTO hub_activities(kind,title,description,audience,mode,location,time_zone,starts_at,ends_at,published,creator_id,event_tag)
       VALUES('event','Preview Orientation Session','Fictional past event ready for recap testing.','all','remote','Online','America/New_York',NOW()-INTERVAL '3 days',NOW()-INTERVAL '3 days'+INTERVAL '1 hour',TRUE,$1,'tmc_hosted')
       RETURNING id`,[admin.id]);
     if(upcoming&&alex){
      await db.query(`INSERT INTO hub_participation(item_id,person_id,response) VALUES($1,$2,'going'),($1,$3,'maybe')`,[upcoming.id,admin.id,alex.id]);
     }
     if(past&&alex){
      await db.query(`INSERT INTO hub_participation(item_id,person_id,response,attended_at) VALUES($1,$2,'going',NOW()-INTERVAL '3 days')`,[past.id,alex.id]);
     }
     await db.query(
      `INSERT INTO hub_activities(kind,title,description,audience,mode,location,time_zone,deadline,capacity,approval_required,make_assignment,creator_id,review_status)
       VALUES('opportunity','Weekend Neighborhood Clean-Up','Fictional volunteer opportunity awaiting admin approval.','all','in_person','Central Park Entrance','America/New_York',NOW()+INTERVAL '10 days',12,TRUE,TRUE,$1,'pending')`,
      [alex?alex.id:admin.id]);
     await db.query(
      `INSERT INTO hub_polls(question,options,audience,anonymous,closes_at)
       VALUES('Which preview meeting time works best? (Fictional Poll)',ARRAY['Tuesday 7 PM','Thursday 7 PM','Saturday 10 AM']::text[],'all',TRUE,NOW()+INTERVAL '14 days')`);
    }
    await db.query('INSERT INTO tmc_preview_seed_state(version) VALUES(2)');
    await db.query('COMMIT');
   }catch(error){
    await db.query('ROLLBACK').catch(()=>{});
    throw error;
   }
  }
  const {rows:[seededV3]}=await db.query('SELECT version FROM tmc_preview_seed_state WHERE version=3');
  if(!seededV3){
   await db.query('BEGIN');
   try{
    for(const name of ['Alex Morgan','Janet Smith','Aaron Janes','Unspecified Member','Jan Volunteer']){
     await db.query(
      `UPDATE people SET password_hash=$1,credential_version=credential_version+1,activation_hash=NULL,activation_expires_at=NULL
       WHERE name=$2 AND email_address=$3 AND portal_type='other' AND NOT is_admin AND password_hash IS NULL`,
      [await encodePassword(ADMIN_PASSWORD),name,name.toLowerCase().replaceAll(' ','-')+'@example.invalid']);
    }
    await db.query(
     `INSERT INTO people(name,rank,roles,is_admin,portal_type,other_label,member_since,email_address)
      VALUES('Preview Activation Member','Member',ARRAY[]::text[],FALSE,'other','member','2026-05-05','preview-activation@example.invalid')`);
    await db.query('INSERT INTO tmc_preview_seed_state(version) VALUES(3)');
    await db.query('COMMIT');
   }catch(error){
    await db.query('ROLLBACK').catch(()=>{});
    throw error;
   }
  }
  const {rows:[seededV4]}=await db.query('SELECT version FROM tmc_preview_seed_state WHERE version=4');
  if(!seededV4){
   await db.query('BEGIN');
   try{
    await db.query("DELETE FROM people WHERE name='Unspecified Member' AND email_address='unspecified-member@example.invalid' AND NOT is_admin AND portal_type='other'");
    await db.query("UPDATE people SET name='Phil Volunteer',email_address='phil-volunteer@example.invalid' WHERE name='Jan Volunteer' AND email_address='alex-volunteer@example.invalid' AND NOT is_admin AND portal_type='other'");
    await db.query('INSERT INTO tmc_preview_seed_state(version) VALUES(4)');
    await db.query('COMMIT');
   }catch(error){
    await db.query('ROLLBACK').catch(()=>{});
    throw error;
   }
  }
  // A reviewable register in the isolated preview, with no live destinations.
  await db.query(`INSERT INTO pos_fundraisers(id,name,active,config)
   VALUES('3536c672-2e70-4098-850f-a82ea1afc5a8','Community drive',true,$1)
   ON CONFLICT DO NOTHING`,[JSON.stringify({
    methods:['cash','zelle','cashapp'],presets:[500,1000,2000,5000],operators:[],
    products:[{name:'Canvas tote',price:1250},{name:'Fundraiser shirt',price:2000}],
    instructions:{zelle:{text:'Practice only. Use a fictional confirmation ID.'},cashapp:{text:'Practice only. Use a fictional confirmation ID.'}}
   })]);
 }finally{
  await db.end();
 }
}

seed().then(()=>process.exit(0)).catch(error=>{
 console.error('Preview seed failed:',error.code||error.name);
 process.exit(1);
});

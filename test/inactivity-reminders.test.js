'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {PGlite}=require('@electric-sql/pglite');
const {peopleColumns,recordPortalVisit,sendInactivityReminders,sendReminderEmail}=require('../src/notifications/inactivity-reminders');

test('inactivity reminder respects opt-in and real visits, sends once per period, and retries safely',async t=>{
 const db=await PGlite.create();
 const originalFetch=global.fetch,env={RESEND_API_KEY:process.env.RESEND_API_KEY,EMAIL_FROM:process.env.EMAIL_FROM,PUBLIC_BASE_URL:process.env.PUBLIC_BASE_URL};
 process.env.RESEND_API_KEY='fake-test-key';
 process.env.EMAIL_FROM='The Moral Coalition <notifications@example.org>';
 process.env.PUBLIC_BASE_URL='https://portal.themoralcoalition.org';
 const calls=[];
 let fail=false;
 global.fetch=async(url,options)=>{
  assert.equal(url,'https://api.resend.com/emails');
  calls.push({body:JSON.parse(options.body),key:options.headers['Idempotency-Key']});
  return {ok:!fail};
 };
 t.after(async()=>{global.fetch=originalFetch;for(const [k,v] of Object.entries(env)){if(v===undefined)delete process.env[k];else process.env[k]=v;}await db.close();});
 await db.exec(`CREATE TABLE people(id BIGINT PRIMARY KEY,name TEXT,email_address TEXT,is_active BOOLEAN DEFAULT TRUE,password_hash TEXT DEFAULT 'hash',email_pending TEXT,email_verify_expires TIMESTAMPTZ,${peopleColumns})`);
 await db.exec(`
  INSERT INTO people(id,name,email_address,email_inactivity_enabled,portal_last_visit_at) VALUES
   (1,'Sam <Test>','eligible@example.org',TRUE,NOW()-INTERVAL '8 days'),
   (2,'Opted out','optout@example.org',FALSE,NOW()-INTERVAL '8 days'),
   (3,'Recent','recent@example.org',TRUE,NOW()-INTERVAL '6 days'),
   (4,'No visit','unknown@example.org',TRUE,NULL),
   (5,'Inactive','inactive@example.org',TRUE,NOW()-INTERVAL '8 days'),
   (6,'Not activated','activation@example.org',TRUE,NOW()-INTERVAL '8 days'),
   (7,'Pending address','pending@example.org',TRUE,NOW()-INTERVAL '8 days');
  UPDATE people SET is_active=FALSE WHERE id=5;
  UPDATE people SET password_hash=NULL WHERE id=6;
  UPDATE people SET email_pending='new@example.org',email_verify_expires=NOW()+INTERVAL '1 day' WHERE id=7;
 `);
 await recordPortalVisit(db,2);
 await recordPortalVisit(db,2);
 let stats=(await db.query('SELECT portal_visit_count,portal_activity_at FROM people WHERE id=2')).rows[0];
 assert.equal(stats.portal_visit_count,1);
 assert.ok(stats.portal_activity_at>Date.now()-60000);
 await db.query("UPDATE people SET portal_activity_at=NOW()-INTERVAL '31 minutes' WHERE id=2");
 await recordPortalVisit(db,2);
 assert.equal((await db.query('SELECT portal_visit_count FROM people WHERE id=2')).rows[0].portal_visit_count,2);
 assert.ok((await db.query('SELECT portal_last_visit_at FROM people WHERE id=2')).rows[0].portal_last_visit_at<Date.now()-7*86400000);
 await sendInactivityReminders(db);
 assert.equal(calls.length,1);
 assert.deepEqual(calls[0].body.to,['eligible@example.org']);
 assert.match(calls[0].body.text,/Hi Sam <Test>,/);
 assert.match(calls[0].body.html,/Sam &lt;Test&gt;/);
 assert.match(calls[0].body.html,/The Moral Coalition logo/);
 assert.match(calls[0].body.text,/https:\/\/portal\.themoralcoalition\.org\//);
 assert.match(calls[0].body.text,/-The Moral Coalition$/);
 assert.match(calls[0].body.html,/>Open TMC Portal<\/a>/);
 assert.match(calls[0].body.html,/href="https:\/\/portal\.themoralcoalition\.org\/"/);
 await sendInactivityReminders(db);
 assert.equal(calls.length,1,'no repeated email for a continuous absence');
 await recordPortalVisit(db,1);
 await sendInactivityReminders(db);
 assert.equal(calls.length,1,'a new visit resets inactivity');
 await db.query("UPDATE people SET portal_last_visit_at=NOW()-INTERVAL '7 days 1 minute' WHERE id=1");
 fail=true;
 await sendInactivityReminders(db);
 assert.equal(calls.length,2);
 assert.notEqual(calls[0].key,calls[1].key,'a new inactivity period gets its own idempotency key');
 await sendInactivityReminders(db);
 assert.equal(calls.length,2,'retry cooldown');
 await db.query("UPDATE people SET inactivity_attempted_at=NOW()-INTERVAL '31 minutes' WHERE id=1");
 fail=false;
 await sendInactivityReminders(db);
 assert.equal(calls.length,3);
 assert.equal(calls[1].key,calls[2].key,'a retry keeps the same provider idempotency key');
 await sendInactivityReminders(db);
 assert.equal(calls.length,3);
 await db.query("UPDATE people SET email_verify_expires=NOW()-INTERVAL '1 second' WHERE id=7");
 await sendInactivityReminders(db);
 assert.equal(calls.length,4,'an expired address verification does not block the verified email');
 assert.deepEqual(calls[3].body.to,['pending@example.org']);
 await sendInactivityReminders(db);
 assert.equal(calls.length,4);
 // Manual reminders pause automatic reminders for five minutes.
 await db.query("UPDATE people SET inactivity_manual_attempted_at=NOW(),portal_last_visit_at=NOW()-INTERVAL '8 days' WHERE id=3");
 await sendInactivityReminders(db);
 assert.equal(calls.length,4,'manual reminder attempt pauses automatic send for 5 minutes');
 await db.query("UPDATE people SET inactivity_manual_attempted_at=NOW()-INTERVAL '6 minutes' WHERE id=3");
 await sendInactivityReminders(db);
 assert.equal(calls.length,5,'automatic reminder sends after 5-minute manual cooldown');
 await sendReminderEmail({name:'Direct <Check>',email_address:'direct@example.org'},'tmc-direct-key');
 assert.equal(calls.length,6);
 assert.equal(calls[5].key,'tmc-direct-key');
 assert.deepEqual(calls[5].body.to,['direct@example.org']);
});

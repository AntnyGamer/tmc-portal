'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {PGlite}=require('@electric-sql/pglite');
const {sendPendingEmails,sendEmail,publicPortalOrigin}=require('../src/notifications/email-delivery');

test('email queue joins numeric IDs and delivers one notification',async t=>{
 const pg=await PGlite.create();
 t.after(()=>pg.close());
 const priorKey=process.env.RESEND_API_KEY;
 const priorSender=process.env.EMAIL_FROM;
 const originalFetch=global.fetch;
 process.env.RESEND_API_KEY='fake-test-key';
 process.env.EMAIL_FROM='TMC Portal <notifications@example.org>';
 const calls=[];
 global.fetch=async(url,options)=>{
  calls.push({url,body:JSON.parse(options.body)});
  return {ok:true};
 };
 t.after(()=>{
  global.fetch=originalFetch;
  if(priorKey===undefined)delete process.env.RESEND_API_KEY;
  else process.env.RESEND_API_KEY=priorKey;
  if(priorSender===undefined)delete process.env.EMAIL_FROM;
  else process.env.EMAIL_FROM=priorSender;
 });
 await pg.exec(`
  ${require('../src/portal/builtin-automations').schema}
  CREATE TABLE people(
   id BIGSERIAL PRIMARY KEY,portal_type TEXT NOT NULL,is_admin BOOLEAN NOT NULL DEFAULT FALSE,
   email_enabled BOOLEAN NOT NULL DEFAULT FALSE,email_address TEXT,email_enabled_at TIMESTAMPTZ,
   is_active BOOLEAN NOT NULL DEFAULT TRUE,password_hash TEXT DEFAULT 'hash',
   email_announcements_enabled BOOLEAN NOT NULL DEFAULT FALSE,email_announcements_enabled_at TIMESTAMPTZ
  );
  CREATE TABLE tasks(id BIGSERIAL PRIMARY KEY,person_id BIGINT NOT NULL);
  CREATE TABLE task_notifications(
   id BIGSERIAL PRIMARY KEY,task_id BIGINT NOT NULL,actor_id BIGINT NOT NULL,
   actor_name TEXT NOT NULL,task_title TEXT NOT NULL,kind TEXT NOT NULL,
   created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );
  CREATE TABLE notification_recipients(
   notification_id BIGINT NOT NULL,person_id BIGINT NOT NULL,
   email_sent_at TIMESTAMPTZ,email_claimed_at TIMESTAMPTZ,email_next_retry_at TIMESTAMPTZ,
   email_attempts INTEGER NOT NULL DEFAULT 0
  );
  CREATE VIEW current_task_recipients AS SELECT * FROM notification_recipients;
  CREATE TABLE portal_announcements(
   id BIGSERIAL PRIMARY KEY,revision INTEGER NOT NULL DEFAULT 1,archived BOOLEAN NOT NULL DEFAULT FALSE,
   audience TEXT NOT NULL,title TEXT NOT NULL,body TEXT NOT NULL,creator_name TEXT NOT NULL,
   created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );
  CREATE TABLE portal_announcement_email_recipients(
   announcement_id BIGINT NOT NULL,person_id BIGINT NOT NULL,revision INTEGER NOT NULL,
   email_sent_at TIMESTAMPTZ,email_claimed_at TIMESTAMPTZ,email_next_retry_at TIMESTAMPTZ,
   email_attempts INTEGER NOT NULL DEFAULT 0
  );
  INSERT INTO people(id,portal_type,is_admin,email_enabled,email_address,email_enabled_at)
   VALUES (1,'leadership',TRUE,FALSE,NULL,NULL),
          (2,'leadership',FALSE,FALSE,NULL,NULL),
          (3,'leadership',FALSE,TRUE,'recipient@example.org',NOW()-INTERVAL '1 day');
  INSERT INTO tasks(id,person_id) VALUES (1,2);
  INSERT INTO task_notifications(id,task_id,actor_id,actor_name,task_title,kind)
   VALUES (1,1,1,'Admin','Review <documents> & notes','assigned');
  INSERT INTO notification_recipients(notification_id,person_id) VALUES (1,3);
 `);
 await sendPendingEmails(pg);
 assert.equal(calls.length,1);
 assert.equal(calls[0].url,'https://api.resend.com/emails');
 assert.deepEqual(calls[0].body.to,['recipient@example.org']);
 assert.match(calls[0].body.html,/Review &lt;documents&gt; &amp; notes/);
 assert.ok(calls[0].body.html.includes('href="'+publicPortalOrigin()+'/#notice-1"'));
 const {rows}=await pg.query('SELECT email_attempts,email_sent_at,email_claimed_at FROM notification_recipients');
 assert.equal(rows[0].email_attempts,1);
 assert.ok(rows[0].email_sent_at);
 assert.equal(rows[0].email_claimed_at,null);
 // A task may move to the Other area after a Leadership member was assigned
 // to it. Deliver the former assignee's 'unassigned' notice, but do not
 // send them ordinary notifications about another area's task.
 await pg.exec(`
  INSERT INTO people(id,portal_type,is_admin,email_enabled,email_address,email_enabled_at)
   VALUES (4,'other',FALSE,FALSE,NULL,NULL);
  UPDATE tasks SET person_id=4 WHERE id=1;
  INSERT INTO task_notifications(id,task_id,actor_id,actor_name,task_title,kind)
   VALUES (2,1,1,'Admin','Cross-area handoff','unassigned'),
          (3,1,1,'Admin','Other group task','assigned');
  INSERT INTO notification_recipients(notification_id,person_id)
   VALUES (2,3),(3,3);
 `);
 await sendPendingEmails(pg);
 assert.equal(calls.length,2,'deliver only the former assignee handoff email');
 const checks=await pg.query('SELECT notification_id,email_sent_at,email_attempts FROM notification_recipients WHERE notification_id IN (2,3) ORDER BY notification_id');
 assert.ok(checks.rows[0].email_sent_at);
 assert.equal(checks.rows[0].email_attempts,1);
 assert.equal(checks.rows[1].email_sent_at,null);
 assert.equal(checks.rows[1].email_attempts,0);
 await pg.exec(`
  UPDATE people SET email_announcements_enabled=TRUE,
   email_announcements_enabled_at=NOW()-INTERVAL '1 day' WHERE id=3;
  UPDATE people SET email_address='taskonly@example.org' WHERE id=2;
  INSERT INTO portal_announcements(id,audience,title,body,creator_name)
   VALUES (1,'leadership','Upcoming event','We meet Friday.\nBring <supplies>.','Admin');
  INSERT INTO portal_announcement_email_recipients(announcement_id,person_id,revision)
   VALUES (1,2,1),(1,3,1),(1,4,1);
 `);
 await sendPendingEmails(pg);
 assert.equal(calls.length,3,'only opted-in visible recipients get announcement email');
 assert.deepEqual(calls[2].body.to,['recipient@example.org']);
 assert.match(calls[2].body.subject,/Upcoming event/);
 assert.match(calls[2].body.text,/We meet Friday/);
 assert.match(calls[2].body.text,/#announcement-1/,'email links directly to the new announcement');
 assert.match(calls[2].body.html,/We meet Friday\./);
 assert.match(calls[2].body.html,/Bring &lt;supplies&gt;\./);
 assert.ok(calls[2].body.html.includes('href="'+publicPortalOrigin()+'/#announcement-1"'));
 const sent=await pg.query('SELECT email_sent_at,email_attempts FROM portal_announcement_email_recipients WHERE announcement_id=1 AND person_id=3');
 assert.ok(sent.rows[0].email_sent_at);
 assert.equal(sent.rows[0].email_attempts,1);
 const notSent=await pg.query('SELECT person_id::text,email_attempts FROM portal_announcement_email_recipients WHERE announcement_id=1 AND person_id IN (2,4) ORDER BY person_id');
 assert.deepEqual(notSent.rows.map(r=>r.email_attempts),[0,0],'task-only and out-of-audience recipients are never attempted');
 await pg.exec(`
  UPDATE people SET email_announcements_enabled=FALSE WHERE id=3;
  INSERT INTO portal_announcements(id,audience,title,body,creator_name)
   VALUES (2,'all','Unsubscribed notice','No mail expected.','Admin');
  INSERT INTO portal_announcement_email_recipients(announcement_id,person_id,revision) VALUES (2,3,1);
 `);
 await sendPendingEmails(pg);
 assert.equal(calls.length,3,'disabling announcement alerts stops new sends');
 const off=await pg.query('SELECT email_attempts FROM portal_announcement_email_recipients WHERE announcement_id=2');
 assert.equal(off.rows[0].email_attempts,0);
 // Defensive parity with announcement and push delivery: task emails must
 // not reach an inactive account, even if a legacy row retained its opt-in.
 await pg.exec(`
  UPDATE people SET is_active=FALSE WHERE id=3;
  INSERT INTO task_notifications(id,task_id,actor_id,actor_name,task_title,kind)
   VALUES (4,1,1,'Admin','Inactive task email','unassigned');
  INSERT INTO notification_recipients(notification_id,person_id) VALUES (4,3);
 `);
 await sendPendingEmails(pg);
 assert.equal(calls.length,3,'inactive recipients never receive task emails');
 assert.equal((await pg.query('SELECT email_attempts FROM notification_recipients WHERE notification_id=4')).rows[0].email_attempts,0);
 await pg.exec(`
  UPDATE people SET is_active=TRUE,password_hash=NULL WHERE id=3;
  INSERT INTO task_notifications(id,task_id,actor_id,actor_name,task_title,kind)
   VALUES (5,1,1,'Admin','Unactivated task email','unassigned');
  INSERT INTO notification_recipients(notification_id,person_id) VALUES (5,3);
 `);
 await sendPendingEmails(pg);
 assert.equal(calls.length,3,'unactivated recipients never receive task emails');
 assert.equal((await pg.query('SELECT email_attempts FROM notification_recipients WHERE notification_id=5')).rows[0].email_attempts,0);
 // A recoverable provider failure survives a worker restart/expired lease;
 // preserve the same idempotency key and respect Retry-After.
 await pg.exec(`
  UPDATE people SET password_hash='hash' WHERE id=3;
  UPDATE notification_recipients SET email_sent_at=NOW() WHERE notification_id IN (4,5);
  INSERT INTO task_notifications(id,task_id,actor_id,actor_name,task_title,kind)
   VALUES (6,1,1,'Admin','Retry later','unassigned');
  INSERT INTO notification_recipients(notification_id,person_id) VALUES (6,3);
 `);
 const keys=[];
 global.fetch=async(url,options)=>{
  keys.push(options.headers['Idempotency-Key']);
  return new Response(null,{status:503,headers:{'Retry-After':'900'}});
 };
 await sendPendingEmails(pg);
 let row=(await pg.query('SELECT email_attempts,email_sent_at,email_next_retry_at>NOW()+INTERVAL \'14 minutes\' AS delayed FROM notification_recipients WHERE notification_id=6')).rows[0];
 assert.equal(row.email_attempts,1);assert.equal(row.email_sent_at,null);assert.equal(row.delayed,true);
 await sendPendingEmails(pg);assert.equal(keys.length,1,'the provider retry deadline is durable');
 await pg.exec("UPDATE notification_recipients SET email_next_retry_at=NOW()-INTERVAL '1 minute',email_claimed_at=NOW()-INTERVAL '2 minutes' WHERE notification_id=6");
 global.fetch=async(url,options)=>{keys.push(options.headers['Idempotency-Key']);return new Response(null,{status:201});};
 await sendPendingEmails(pg);
 row=(await pg.query('SELECT email_attempts,email_sent_at,email_claimed_at FROM notification_recipients WHERE notification_id=6')).rows[0];
 assert.equal(row.email_attempts,2);assert.ok(row.email_sent_at);assert.equal(row.email_claimed_at,null);
 assert.deepEqual(keys,['tmc-notice-6-3','tmc-notice-6-3']);

});

test('email delivery releases unused provider response bodies on success and rejection',async t=>{
 const oldKey=process.env.RESEND_API_KEY,oldFrom=process.env.EMAIL_FROM;
 t.after(()=>{
  if(oldKey===undefined)delete process.env.RESEND_API_KEY;else process.env.RESEND_API_KEY=oldKey;
  if(oldFrom===undefined)delete process.env.EMAIL_FROM;else process.env.EMAIL_FROM=oldFrom;
 });
 process.env.RESEND_API_KEY='test-key';process.env.EMAIL_FROM='test@example.org';
 let cancelled=0,accepted=true;
 t.mock.method(global,'fetch',async()=>({ok:accepted,body:{cancel:async()=>{cancelled++;}}}));
 const message={to:'recipient@example.org',subject:'Test',text:'Test',idempotencyKey:'test'};
 await sendEmail(message);assert.equal(cancelled,1);
 accepted=false;
 await assert.rejects(sendEmail(message),{status:503});assert.equal(cancelled,2);
 t.mock.method(global,'fetch',async()=>{throw Object.assign(Error('network timeout'),{name:'TimeoutError'});});
 await assert.rejects(sendEmail(message),{status:503,code:'TimeoutError'});
});

test('portal email links default to the custom domain and honor configured overrides',t=>{
 const old=process.env.PUBLIC_BASE_URL;
 t.after(()=>{if(old===undefined)delete process.env.PUBLIC_BASE_URL;else process.env.PUBLIC_BASE_URL=old;});
 delete process.env.PUBLIC_BASE_URL;
 assert.equal(publicPortalOrigin(),'https://portal.themoralcoalition.org');
 process.env.PUBLIC_BASE_URL='https://portal.example.org';
 assert.equal(publicPortalOrigin(),'https://portal.example.org');
});

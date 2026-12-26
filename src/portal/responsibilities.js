'use strict';
const {activeAccountSql,permissionSql,allowed}=require('./permissions');
const {canManage,managerRoles}=require('./member-hub-common');
const {onboardingSteps}=require('./member-profile');
const {withTransaction}=require('../data/transaction');
const {calendar,addMonths}=require('./obligations');
const builtins=require('./builtin-automations');

const eastern="(NOW() AT TIME ZONE 'America/New_York')::date";
const deadline="COALESCE(t.due_at,(t.due_date+1)::timestamp AT TIME ZONE 'America/New_York',t.repeat_at)";
const incomplete="t.status='current' AND t.deleted_at IS NULL AND (t.goal_count IS NULL OR t.progress_count<t.goal_count)";
const eligible=`${incomplete} AND t.blocked_at IS NULL AND t.response_status='accepted'
 AND NOT EXISTS(SELECT 1 FROM portal_task_origins o JOIN people who ON who.id=t.person_id
  LEFT JOIN hub_profiles hp ON hp.person_id=who.id
  WHERE o.task_id=t.id AND o.managed AND (
   (o.role IS NOT NULL AND NOT o.role=ANY(who.roles)) OR
   (o.source LIKE 'welcome:%' AND (hp.onboarding_dismissed OR cardinality(hp.onboarding_steps)>=${onboardingSteps.length}))))`;

// Roles are exclusive. Prefer the department head, then executive oversight.
// Never send member details across portal boundaries to a non-administrator.
const supervisor=`SELECT p.id FROM people p
 WHERE NOT 'President'=ANY(owner.roles) AND p.id<>owner.id AND ${activeAccountSql('p')} AND p.portal_type='leadership'
 AND (p.extra_permissions IS NULL OR ${permissionSql('assignments','p')})
 AND (owner.portal_type='leadership' OR (p.is_admin AND ${permissionSql('members','p')}))
 AND (p.roles && ARRAY['President','Vice President']::text[]
   OR ('Treasurer'=ANY(p.roles) AND 'Donations Manager'=ANY(owner.roles))
   OR ('Chief Membership Officer'=ANY(p.roles) AND (owner.portal_type='other' OR 'Membership Director'=ANY(owner.roles)))
   OR ('Chief Communications Officer'=ANY(p.roles) AND 'Communications Director'=ANY(owner.roles))
   OR ('Chief Outreach Officer'=ANY(p.roles) AND owner.roles && ARRAY['Digital Content Director','Social Media Outreach Director']::text[])
   OR ('Executive Director'=ANY(p.roles) AND owner.roles && ARRAY['Chapter Director','Events Director','Volunteer Coordinator',
       'Education Director','Standards Director','Community Outreach Director']::text[]))
 ORDER BY CASE WHEN 'President'=ANY(p.roles) THEN 2 WHEN 'Vice President'=ANY(p.roles) THEN 3 ELSE 1 END,p.id LIMIT 1`;

const schema=`
 ALTER TABLE tasks ADD COLUMN IF NOT EXISTS repeat_months INTEGER CHECK(repeat_months IN (1,3,12));
 ALTER TABLE tasks ADD COLUMN IF NOT EXISTS anchor_day INTEGER CHECK(anchor_day BETWEEN 1 AND 31);
 ALTER TABLE tasks ADD COLUMN IF NOT EXISTS document_url TEXT;
 -- Retain the occurrence key after trash expiry so a cancelled task stays cancelled.
 CREATE TABLE IF NOT EXISTS portal_task_origins(
  source TEXT PRIMARY KEY, task_id BIGINT UNIQUE REFERENCES tasks(id) ON DELETE SET NULL,
  role TEXT, managed BOOLEAN NOT NULL DEFAULT TRUE, scheduled_date DATE
 );
 ALTER TABLE hub_notices ADD COLUMN IF NOT EXISTS summary JSONB;
 CREATE OR REPLACE VIEW portal_staffing_gaps AS
 SELECT a.id,a.title,a.starts_at,a.staff_required,
  (SELECT count(*)::int FROM hub_participation h JOIN people p ON p.id=h.person_id
   WHERE h.item_id=a.id AND h.staff AND h.response='going' AND p.is_active) AS confirmed
 FROM hub_activities a WHERE a.kind='event' AND a.review_status='approved' AND a.archived_at IS NULL
  AND a.staff_required IS NOT NULL AND a.starts_at>NOW() AND a.starts_at<=NOW()+INTERVAL '14 days';
 CREATE OR REPLACE VIEW current_task_recipients AS
 SELECT r.* FROM notification_recipients r JOIN task_notifications n ON n.id=r.notification_id
 JOIN tasks t ON t.id=n.task_id JOIN people owner ON owner.id=t.person_id
 WHERE n.kind NOT IN ('reminder','overdue','escalated','missed','automatic') OR
  (${activeAccountSql('owner')} AND ${eligible} AND t.person_id=n.actor_id
   AND CASE WHEN n.kind='automatic' THEN r.person_id=t.person_id
    WHEN n.kind='reminder' THEN r.person_id=t.person_id AND ${builtins.enabled('deadline')}
      AND ${deadline}>NOW() AND ${deadline}<=NOW()+${builtins.timing('deadline')}*INTERVAL '1 hour'
      AND n.reminder_key=${deadline}::text||':'||t.person_id
    WHEN n.kind='missed' THEN ${builtins.enabled('followup')} AND r.person_id=t.person_id
      AND t.repeat_at>NOW() AND n.reminder_key=${deadline}::text||':owner='||t.person_id
    ELSE ${builtins.enabled('followup')} AND ${deadline}<=NOW()-INTERVAL '24 hours'
      AND n.reminder_key=${deadline}::text||':owner='||t.person_id
      AND (n.kind='overdue' AND r.person_id=t.person_id OR n.kind='escalated'
        AND ${deadline}<=NOW()-INTERVAL '7 days' AND r.person_id=(${supervisor})) END);
`;

// Called within a transaction. The durable key, assignment, audit entry and
// delivery are committed together, even with multiple workers or a restart.
async function assign(db,{source,person,role=null,title,notes='',due,dueAt=null,months=null,anchor=null}){
 const key=await db.query('INSERT INTO portal_task_origins(source,role,scheduled_date) VALUES($1,$2,$3) ON CONFLICT DO NOTHING',[source,role,due]);
 if(!key.rowCount)return;
 const {rows:[task]}=await db.query(`INSERT INTO tasks(person_id,title,notes,status,due_date,repeat_months,anchor_day,due_at)
  VALUES($1,$2,$3,'current',$4,$5,$6,$7) RETURNING id`,[person,title,notes,dueAt?null:due,months,anchor,dueAt]);
 await db.query('UPDATE portal_task_origins SET task_id=$2 WHERE source=$1',[source,task.id]);
 await db.query(`WITH notice AS (
   INSERT INTO task_notifications(task_id,actor_id,actor_name,task_title,kind)
   VALUES($1,$2,'Portal',$3,'automatic') RETURNING id
  ), delivered AS (
   INSERT INTO notification_recipients(notification_id,person_id) SELECT id,$2 FROM notice
  ) INSERT INTO activity_log(actor_name,action,subject,detail)
  SELECT 'Portal','task_automated',$3,'Assigned to '||name FROM people WHERE id=$2`,[task.id,person,title]);
 return task.id;
}

async function queueFollowups(db){
 // One owner follow-up and one escalation per unchanged deadline. Limit
 // catch-up bursts, including the first scan of an existing installation.
 await db.query(`WITH candidates AS (
  SELECT t.id,t.person_id,owner.name,t.title,x.kind,x.recipient,${deadline}::text||':owner='||t.person_id AS key,
   row_number() OVER(PARTITION BY x.recipient ORDER BY ${deadline},t.id) AS seq
  FROM tasks t JOIN people owner ON owner.id=t.person_id
  CROSS JOIN LATERAL (VALUES ('overdue',t.person_id),('escalated',(${supervisor})),('missed',t.person_id)) x(kind,recipient)
  WHERE ${builtins.enabled('followup')} AND ${activeAccountSql('owner')} AND ${eligible} AND x.recipient IS NOT NULL
   AND CASE WHEN x.kind='missed' THEN t.repeat_at>NOW() AND t.cycle_started_at>NOW()-INTERVAL '7 days'
     AND EXISTS(SELECT 1 FROM task_cycle_history h WHERE h.task_id=t.id AND h.person_id=t.person_id
      AND h.ended_at=t.cycle_started_at AND h.progress_count<h.goal_count)
     AND NOT EXISTS(SELECT 1 FROM task_notifications prior WHERE prior.task_id=t.id AND prior.kind='missed'
      AND prior.created_at>NOW()-INTERVAL '7 days')
    ELSE t.repeat_days IS NULL AND ${deadline}<=NOW()-CASE WHEN x.kind='overdue' THEN INTERVAL '24 hours' ELSE INTERVAL '7 days' END END
   AND NOT EXISTS(SELECT 1 FROM task_notifications n WHERE n.task_id=t.id AND n.kind=x.kind
    AND n.reminder_key=${deadline}::text||':owner='||t.person_id)
 ), added AS (
  INSERT INTO task_notifications(task_id,actor_id,actor_name,task_title,kind,reminder_key)
  SELECT c.id,c.person_id,c.name,c.title,c.kind,c.key FROM candidates c
  WHERE c.seq<=3-(SELECT count(*) FROM notification_recipients r JOIN task_notifications n ON n.id=r.notification_id
   WHERE r.person_id=c.recipient AND n.kind IN ('overdue','escalated','missed') AND n.created_at>NOW()-INTERVAL '24 hours')
  ORDER BY c.id,c.kind ON CONFLICT DO NOTHING RETURNING id,task_id,kind
 ) INSERT INTO notification_recipients(notification_id,person_id)
 SELECT a.id,c.recipient FROM added a JOIN candidates c ON c.id=a.task_id AND c.kind=a.kind`);
}

async function obligations(db,today){
 const {rows:[register]}=await db.query("SELECT report->'registration' AS alerts FROM pos_financial_review WHERE source='Register'");
 let items;
 try{items=calendar(today,register?.alerts??[]);}
 catch(error){
  if(!(error instanceof RangeError))throw error;
  // Keep the dashboard, follow-ups and onboarding usable during a configuration error.
  return [{problem:'Check fiscal year settings. Annual scheduling is paused.'}];
 }
 const {rows}=await db.query(`SELECT c.source,o.source AS existing,o.task_id,o.managed,to_char(o.scheduled_date,'YYYY-MM-DD') AS scheduled,t.status,t.deleted_at,t.person_id,p.id AS holder
  FROM jsonb_to_recordset($1) AS c(source text,role text)
  LEFT JOIN portal_task_origins o ON o.source=c.source LEFT JOIN tasks t ON t.id=o.task_id
  LEFT JOIN person_role_assignments a ON a.role=c.role
  LEFT JOIN people p ON p.id=a.person_id AND p.portal_type='leadership' AND ${activeAccountSql('p')}
  ORDER BY c.source`,[JSON.stringify(items)]);
 return rows.map(row=>({...items.find(c=>c.source===row.source),...row}));
}
async function schedule(db,today){
 if((await db.query('SELECT '+builtins.enabled('compliance')+' AS enabled')).rows[0].enabled){
  for(const item of await obligations(db,today)){
   if(item.problem)continue;
   if(item.managed&&item.status==='current'&&!item.deleted_at&&item.scheduled!==item.due){
    // Keep an officer's explicit extension. Only untouched dates follow a policy revision.
    await db.query(`WITH changed AS (
     UPDATE tasks t SET due_date=$1,
      title=CASE WHEN t.updated_at=t.created_at THEN $2 ELSE t.title END,
      notes=CASE WHEN t.updated_at=t.created_at THEN $3 ELSE t.notes END,updated_at=NOW(),progress_version=progress_version+1
     FROM portal_task_origins o WHERE o.task_id=t.id AND t.id=$4 AND t.deleted_at IS NULL
      AND t.status='current' AND t.due_date=o.scheduled_date AND o.managed RETURNING t.id
    ) UPDATE portal_task_origins SET scheduled_date=$1 FROM changed WHERE task_id=changed.id`,
     [item.due,item.title,item.notes,item.task_id]);
   }
   if(!item.holder)continue;
   if(!item.existing)await assign(db,{...item,person:item.holder});
   else if(item.managed&&item.status==='current'&&!item.deleted_at&&item.holder!==item.person_id){
    await db.query(`WITH changed AS (
     UPDATE tasks t SET person_id=$1,response_status='accepted',response_note=NULL,response_updated_at=NULL,
      blocked_at=NULL,blocked_reason=NULL,updated_at=NOW(),progress_version=progress_version+1
     FROM portal_task_origins o WHERE o.task_id=t.id AND t.id=$2 AND t.status='current'
      AND t.deleted_at IS NULL AND o.managed AND t.person_id=$3 RETURNING t.id,t.title
    ), notice AS (
     INSERT INTO task_notifications(task_id,actor_id,actor_name,task_title,kind)
     SELECT id,$1,'Portal',title,'automatic' FROM changed RETURNING id
    ), delivered AS (INSERT INTO notification_recipients(notification_id,person_id) SELECT id,$1 FROM notice)
    INSERT INTO activity_log(actor_name,action,subject,detail)
    SELECT 'Portal','task_reassigned',title,'Office holder changed · '||$4 FROM changed`,[item.holder,item.task_id,item.person_id,item.role]);
   }
  }
 }
 // Retire an event rule's old occurrence when the public schedule changes.
 // A manager's explicit edits, reassignment and completed work take precedence.
 await db.query(`WITH cancelled AS (
   UPDATE tasks t SET deleted_at=NOW(),updated_at=NOW() FROM portal_task_origins o
   JOIN website_automation_job j ON o.source='rule:'||j.id
   WHERE j.event='upcoming_event' AND o.task_id=t.id AND o.managed AND t.status='current' AND t.deleted_at IS NULL
    AND NOT EXISTS(SELECT 1 FROM hub_activities a WHERE a.id::text||':'||a.schedule_revision=j.subject_ref
     AND a.published AND a.audience='all' AND a.archived_at IS NULL)
   RETURNING t.title
  ) INSERT INTO activity_log(actor_name,action,subject,detail)
   SELECT 'Portal','task_trashed',title,'Public event cancelled or rescheduled' FROM cancelled`);
 const {rows:next}=await db.query(`SELECT t.id,t.title,t.notes,t.person_id AS person,t.repeat_months AS months,
  COALESCE(t.anchor_day,extract(day from t.due_date)::int) AS anchor,to_char(t.due_date,'YYYY-MM-DD') AS due
  FROM tasks t WHERE t.repeat_months IS NOT NULL AND t.status='completed' AND t.deleted_at IS NULL
   AND t.completed_at<NOW()-INTERVAL '5 minutes' AND t.due_date<'9999-01-01'
   AND NOT EXISTS(SELECT 1 FROM portal_task_origins WHERE source='next:'||t.id)
  ORDER BY t.id LIMIT 50 FOR UPDATE`);
 for(const task of next)await assign(db,{...task,source:'next:'+task.id,due:addMonths(task.due,task.months,task.anchor)});
 const {rows:newMembers}=await db.query(`SELECT p.id,(${eastern}+7)::text AS due FROM people p LEFT JOIN hub_profiles h ON h.person_id=p.id
  WHERE ${builtins.enabled('checklist')} AND ${activeAccountSql('p')} AND p.activated_at>NOW()-INTERVAL '30 days'
   AND p.portal_type='other' AND (p.member_since IS NULL OR p.member_since>=${eastern}-30) AND NOT COALESCE(h.onboarding_dismissed,FALSE)
   AND COALESCE(cardinality(h.onboarding_steps),0)<$1
   AND NOT EXISTS(SELECT 1 FROM portal_task_origins WHERE source='welcome:'||p.id)
  ORDER BY p.id LIMIT 50`,[onboardingSteps.length]);
 for(const p of newMembers)await assign(db,{source:'welcome:'+p.id,person:p.id,title:'Finish Getting Started',
  notes:'Open Getting Started and work through your onboarding checklist.',due:p.due});
 await db.query(`UPDATE tasks t SET deleted_at=NOW(),updated_at=NOW()
  FROM portal_task_origins o,hub_profiles h WHERE o.task_id=t.id AND o.source='welcome:'||h.person_id AND o.managed
   AND t.person_id=h.person_id AND t.status='current' AND t.deleted_at IS NULL AND h.onboarding_dismissed
   AND cardinality(h.onboarding_steps)<$1`,[onboardingSteps.length]);
 // Only the member's checked-off steps complete this non-filing task.
 await db.query(`UPDATE tasks t SET status='completed',completed_at=NOW(),updated_at=NOW(),progress_version=progress_version+1
  FROM portal_task_origins o,hub_profiles h WHERE o.task_id=t.id AND o.source='welcome:'||h.person_id AND o.managed
   AND t.person_id=h.person_id AND t.status='current' AND t.deleted_at IS NULL AND cardinality(h.onboarding_steps)>=$1`,[onboardingSteps.length]);
}

async function overview(db,user){
 const result=[];
 if(allowed(user,'assignments')){
  const {rows:[stats]}=await db.query(`SELECT
   count(*) FILTER(WHERE ${deadline}<NOW())::int AS overdue,
   count(*) FILTER(WHERE t.blocked_at IS NOT NULL OR t.response_status<>'accepted')::int AS help,
   count(*) FILTER(WHERE NOT (${activeAccountSql('p')}))::int AS unavailable,
   count(*) FILTER(WHERE EXISTS(SELECT 1 FROM task_cycle_history h WHERE h.task_id=t.id
    AND h.ended_at>NOW()-INTERVAL '7 days' AND h.progress_count<h.goal_count))::int AS missed,
   ${builtins.enabled('compliance')} AS compliance, ${eastern}::text AS today
   FROM tasks t JOIN people p ON p.id=t.person_id WHERE ${incomplete}`);
  const counts=[stats.overdue&&stats.overdue+' overdue',stats.help&&stats.help+' need help',
   stats.unavailable&&stats.unavailable+' without an active owner',stats.missed&&stats.missed+' with missed goals'].filter(Boolean);
  if(counts.length)result.push({message:'Assignments · '+counts.join(' · ')});
  const {rows:vacant}=await db.query(`SELECT DISTINCT audience FROM website_automation_rule r
   WHERE action='task' AND enabled_at IS NOT NULL AND audience NOT IN ('admins','member')
    AND NOT EXISTS(SELECT 1 FROM people p WHERE ${activeAccountSql('p')} AND r.audience=ANY(p.roles))`);
  for(const rule of vacant)result.push({message:rule.audience+' needed for automatic assignments'});
  if(stats.compliance)for(const item of await obligations(db,stats.today)){
   if(item.problem){result.push({message:item.problem});continue;}
   if(!item.holder&&(!item.existing||item.managed&&item.status==='current'&&!item.deleted_at))
    result.push({message:item.title+' · '+item.role+' needed'});
  }
 }
 if(canManage(user,'events')){
  const {rows}=await db.query('SELECT * FROM portal_staffing_gaps WHERE confirmed<staff_required ORDER BY starts_at LIMIT 10');
  for(const event of rows)result.push({message:event.title+' · '+event.confirmed+' of '+event.staff_required+' staff confirmed',event:String(event.id)});
 }
 return result;
}
async function runResponsibilities(pool){
 await withTransaction(pool,async db=>{
  const {rows:[{locked,today,week,weekly}]}=await db.query(`SELECT pg_try_advisory_xact_lock(214,3) AS locked,
   ${eastern}::text AS today,date_trunc('week',${eastern}::timestamp)::date::text AS week,${builtins.enabled('weekly')} AS weekly`);
  if(!locked)return;
  await schedule(db,today);
  await queueFollowups(db);
  if(!weekly)return;
  const {rows:leaders}=await db.query(`SELECT id,roles,is_admin,extra_permissions,portal_type AS "gateType"
   FROM people p WHERE ${activeAccountSql('p')} AND p.portal_type='leadership'
    AND (${permissionSql('assignments','p')} OR ${permissionSql('activities','p')} OR (extra_permissions IS NULL AND roles && $1::text[]))
    AND NOT EXISTS(SELECT 1 FROM hub_notices n WHERE n.person_id=p.id AND n.kind='automation' AND n.target_id=$2 AND n.reason='weekly')`,
   [managerRoles.events,week]);
  const summaries=new Map();
  for(const leader of leaders){
   const user={...leader,personId:String(leader.id)};
   const scope=[allowed(user,'assignments'),canManage(user,'events')].join('/');
   if(!summaries.has(scope))summaries.set(scope,await overview(db,user));
   const items=summaries.get(scope);
   if(!items.length)continue;
   const events=items.filter(item=>item.event).length;
   const tasks=items.filter(item=>!item.event).map(item=>item.message);
   await db.query(`INSERT INTO hub_notices(person_id,kind,target_id,reason,summary)
    VALUES($1,'automation',$2,'weekly',$3) ON CONFLICT DO NOTHING`,[leader.id,week,
     {tasks:tasks.slice(0,2).join(' · ')+(tasks.length>2?' · +'+(tasks.length-2)+' more':''),
      events:events?events+' upcoming event'+(events===1?'':'s')+' short of staff':''}]);
  }
 });
}
module.exports={schema,runResponsibilities,overview,assign,calendar,addMonths,deadline,eligible};

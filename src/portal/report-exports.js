'use strict';

const {withTransaction}=require('../data/transaction');
const {allowed}=require('./permissions');
const {problem,isoDate}=require('./member-hub-common');
const {csvField}=require('./subscriber-management');

const limit=10000;
// Both dates are inclusive Eastern calendar dates; the upper bound is the
// following local midnight, not 24 hours after the previous one.
const inRange=column=>"(($1::date IS NULL OR "+column+">=($1::date::timestamp AT TIME ZONE 'America/New_York')) AND ($2::date IS NULL OR "+column+"<(($2::date+1)::timestamp AT TIME ZONE 'America/New_York')))";
const category="CASE WHEN p.portal_type='leadership' THEN 'Leadership' WHEN p.other_label='volunteer' THEN 'Volunteer' ELSE 'Member' END";
const reports={
 roster:{
  headers:['Account number','Name','Category','Roles','Participation','Member since','Status'],
  sql:"SELECT '#'||p.id::text,p.name,"+category+",array_to_string(p.roles,'; '),CASE p.participation_mode WHEN 'in_person' THEN 'In person' WHEN 'remote' THEN 'Remote' END,to_char(p.member_since,'YYYY-MM-DD'),CASE WHEN NOT p.is_active THEN 'Inactive' ELSE 'Active' END FROM people p ORDER BY lower(p.name),p.id LIMIT "+(limit+1)
 },
 'volunteer-hours':{
  headers:['Account number','Name','Opportunity','Verified at (UTC)','Minutes','Hours'],
  sql:"SELECT '#'||p.id::text,p.name,a.title,COALESCE(h.verified_at,h.updated_at),h.verified_minutes,round(h.verified_minutes::numeric/60,2) FROM hub_participation h JOIN people p ON p.id=h.person_id JOIN hub_activities a ON a.id=h.item_id WHERE a.kind='opportunity' AND h.verified_minutes IS NOT NULL AND "+inRange('COALESCE(h.verified_at,h.updated_at)')+" ORDER BY COALESCE(h.verified_at,h.updated_at) DESC,a.id,p.id LIMIT "+(limit+1)
 },
 'event-attendance':{
  headers:['Event','Event start (UTC)','Attendee','Type','Account number','Attendance recorded (UTC)'],
  sql:"SELECT title,starts_at,name,kind,account_number,attended_at FROM (SELECT a.id AS item_id,a.title,a.starts_at,p.name,'Member' AS kind,'#'||p.id::text AS account_number,h.attended_at FROM hub_participation h JOIN people p ON p.id=h.person_id JOIN hub_activities a ON a.id=h.item_id WHERE a.kind='event' AND h.attended_at IS NOT NULL UNION ALL SELECT a.id,a.title,a.starts_at,g.name,'Guest',NULL,g.attended_at FROM hub_event_guest g JOIN hub_activities a ON a.id=g.item_id WHERE a.kind='event' AND g.status IN ('going','cancelled') AND g.attended_at IS NOT NULL) attendees WHERE "+inRange('starts_at')+" ORDER BY starts_at DESC,item_id,lower(name),kind,account_number LIMIT "+(limit+1)
 },
 'task-completion':{
  headers:['Account number','Name','Task','Type','Completed at (UTC)','Goal','Progress'],
  sql:"SELECT account_number,name,title,kind,completed_at,goal_count,progress_count FROM (SELECT '#'||p.id::text AS account_number,p.name,t.title,'Task' AS kind,COALESCE(t.completed_at,t.created_at) AS completed_at,t.goal_count,t.progress_count,t.id FROM tasks t JOIN people p ON p.id=t.person_id WHERE t.status='completed' AND t.deleted_at IS NULL UNION ALL SELECT '#'||p.id::text,p.name,h.title,'Recurring cycle',h.ended_at,h.goal_count,h.progress_count,h.id FROM task_cycle_history h JOIN tasks t ON t.id=h.task_id JOIN people p ON p.id=h.person_id WHERE t.deleted_at IS NULL AND h.progress_count>=h.goal_count) completed WHERE "+inRange('completed_at')+" ORDER BY completed_at DESC,id,kind LIMIT "+(limit+1)
 }
};

function registerReportExports(app,{pool,access}){
 app.get('/api/admin/reports.csv',...access,async(req,res)=>{
  const {report,from='',to=''}=req.query;
  if(typeof report!=='string'||!Object.hasOwn(reports,report))throw problem('Choose a report.');
  const start=from===''?null:isoDate(from,'start date'),end=to===''?null:isoDate(to,'end date');
  if(start&&end&&start>end)throw problem('The end date must not precede the start date.');
  if(report==='roster'&&(start||end))throw problem('The roster is a current snapshot.');
  const definition=reports[report];
  const rows=await withTransaction(pool,async db=>{
   const {rows:[actor]}=await db.query('SELECT p.is_admin,p.credential_version,p.extra_permissions FROM people p JOIN portal_sessions s ON s.person_id=p.id WHERE p.id=$1 AND p.is_active AND p.password_hash IS NOT NULL AND s.id=$2 AND s.expires_at>NOW()',[req.user.personId,req.user.sid]);
   if(!actor||actor.credential_version!==req.user.version||!allowed({...actor,personId:req.user.personId},'reports'))throw problem('Reports access required.',403);
   return (await db.query({text:definition.sql,values:report==='roster'?[]:[start,end],rowMode:'array'})).rows;
  },'BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
  if(rows.length>limit)throw problem(report==='roster'?'The roster exceeds 10,000 rows.':'Choose a narrower date range to export at most 10,000 rows.',409);
  res.set('Cache-Control','private, no-store').attachment('tmc-'+report+'.csv').type('text/csv')
   .send([definition.headers.join(','),...rows.map(row=>row.map(csvField).join(','))].join('\r\n')+'\r\n');
 });
}

module.exports={registerReportExports};

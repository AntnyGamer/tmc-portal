'use strict';

// Completion and delivery happen in the same database statement as the task write.
const delivery=`
, event AS (
 INSERT INTO task_notifications(task_id,actor_id,actor_name,task_title,goal_count,progress_count)
 SELECT c.id,c.person_id,p.name,c.title,c.goal_count,c.progress_count FROM changed c JOIN people p ON p.id=c.person_id
 WHERE c.notify_completion RETURNING id,actor_id
), delivered AS (
 INSERT INTO notification_recipients(notification_id,person_id)
 SELECT event.id,p.id FROM event CROSS JOIN people p
 WHERE p.is_admin OR p.portal_type=(SELECT portal_type FROM people WHERE id=event.actor_id)
 RETURNING notification_id
), recorded AS (
 INSERT INTO activity_log(actor_id,actor_name,action,subject,detail)
 SELECT c.person_id,p.name,'task_completed',c.title,
  CASE WHEN c.status='completed' THEN 'Completed assigned task' ELSE 'Reached task goal' END
 FROM changed c JOIN people p ON p.id=c.person_id WHERE c.notify_completion RETURNING id
)
SELECT id::text,status,progress_count,goal_count,progress_version FROM changed`;

async function completeTask(database,id,personId){
 return database.query(`WITH changed AS (
 UPDATE tasks SET status='completed',completed_from=status,completed_at=NOW(),updated_at=NOW(),progress_version=progress_version+1,completion_notified=TRUE
 WHERE id=$1 AND status IN ('current','future') AND person_id=$2::bigint AND goal_count IS NULL AND blocked_at IS NULL AND deleted_at IS NULL
 RETURNING id,person_id,title,status,progress_count,goal_count,progress_version,TRUE AS notify_completion
)`+delivery,[id,personId]);
}

async function saveTaskProgress(database,id,personId,count,version){
 return database.query(`WITH before_update AS MATERIALIZED (
 SELECT id,completion_notified FROM tasks WHERE id=$2 AND person_id=$3::bigint AND progress_version=$4 AND goal_count IS NOT NULL
  AND status IN ('current','future') AND blocked_at IS NULL AND deleted_at IS NULL AND (repeat_days IS NULL OR (status='current' AND repeat_at>NOW())) FOR UPDATE
), changed AS (
 UPDATE tasks t SET progress_count=$1,progress_version=t.progress_version+1,updated_at=NOW(),
  status=CASE WHEN t.repeat_days IS NULL AND $1>=t.goal_count THEN 'completed' ELSE t.status END,
  completed_at=CASE WHEN t.repeat_days IS NULL AND $1>=t.goal_count THEN NOW() ELSE NULL END,
  completed_from=CASE WHEN t.repeat_days IS NULL AND $1>=t.goal_count THEN t.status ELSE NULL END,
  progress_before_completion=CASE WHEN t.repeat_days IS NULL AND $1>=t.goal_count THEN t.progress_count ELSE NULL END,
  completion_notified=t.completion_notified OR $1>=t.goal_count
 FROM before_update b WHERE t.id=b.id
 RETURNING t.id,t.person_id,t.title,t.status,t.progress_count,t.goal_count,t.progress_version,
  (NOT b.completion_notified AND $1>=t.goal_count) AS notify_completion
)`+delivery,[count,id,personId,version]);
}

module.exports={completeTask,saveTaskProgress};

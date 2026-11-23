'use strict';

// Archive the elapsed cycle and move straight to the current scheduled cycle.
// Row locks keep concurrent page loads from resetting the same task twice.
async function advanceTaskCycles(database,taskId=null,portalType=null){
 return database.query(`WITH due AS MATERIALIZED (
  SELECT id,person_id,title,notes,goal_count,progress_count,cycle_started_at,repeat_at,repeat_days,
   FLOOR(EXTRACT(EPOCH FROM (NOW()-repeat_at))/(repeat_days*86400.0))::int AS cycles_elapsed
  FROM tasks WHERE repeat_days IS NOT NULL AND status='current' AND deleted_at IS NULL
   AND repeat_at<=NOW() AND ($1::bigint IS NULL OR id=$1)
   AND ($2::text IS NULL OR person_id IN (SELECT id FROM people WHERE portal_type=$2)) FOR UPDATE
 ), saved AS (
  INSERT INTO task_cycle_history(task_id,person_id,title,notes,goal_count,progress_count,cycle_started_at,ended_at)
  SELECT id,person_id,title,notes,goal_count,progress_count,cycle_started_at,repeat_at FROM due
  ON CONFLICT(task_id,cycle_started_at) DO NOTHING RETURNING id
 )
 UPDATE tasks t SET progress_count=0,progress_version=t.progress_version+1,completion_notified=FALSE,completed_at=NULL,updated_at=NOW(),
  cycle_started_at=d.repeat_at+d.cycles_elapsed*d.repeat_days*INTERVAL '1 day',
  repeat_at=d.repeat_at+(d.cycles_elapsed+1)*d.repeat_days*INTERVAL '1 day'
 FROM due d WHERE t.id=d.id`,[taskId,portalType]);
}

module.exports={advanceTaskCycles};

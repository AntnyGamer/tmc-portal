'use strict';

// Archive elapsed cycles from the stored schedule before opening the next cycle.
// Row locks keep concurrent page loads from resetting the same task twice.
async function advanceTaskCycles(database,taskId=null,portalType=null,personId=null){
 return database.query(`WITH due AS MATERIALIZED (
  SELECT id,person_id,title,notes,goal_count,progress_count,cycle_started_at,repeat_at,repeat_days,
   FLOOR(EXTRACT(EPOCH FROM (NOW()-repeat_at))/(repeat_days*86400.0))::int AS cycles_elapsed
  FROM tasks WHERE repeat_days IS NOT NULL AND status='current' AND deleted_at IS NULL
   AND repeat_at<=NOW() AND ($1::bigint IS NULL OR id=$1)
   AND ($2::text IS NULL OR person_id IN (SELECT id FROM people WHERE portal_type=$2))
   AND ($3::bigint IS NULL OR person_id=$3) ORDER BY id FOR UPDATE
 ), saved AS (
  INSERT INTO task_cycle_history(task_id,person_id,title,notes,goal_count,progress_count,cycle_started_at,ended_at)
  SELECT d.id,d.person_id,d.title,d.notes,d.goal_count,
   CASE WHEN missed.cycle_offset=0 THEN d.progress_count ELSE 0 END,
   CASE WHEN missed.cycle_offset=0 THEN d.cycle_started_at ELSE d.repeat_at+(missed.cycle_offset-1)*d.repeat_days*INTERVAL '24 hours' END,
   d.repeat_at+missed.cycle_offset*d.repeat_days*INTERVAL '24 hours'
  FROM due d CROSS JOIN LATERAL generate_series(0,d.cycles_elapsed) AS missed(cycle_offset)
  ON CONFLICT(task_id,cycle_started_at) DO NOTHING
 )
 UPDATE tasks t SET progress_count=0,progress_version=t.progress_version+1,completion_notified=FALSE,completed_at=NULL,updated_at=NOW(),
  cycle_started_at=d.repeat_at+d.cycles_elapsed*d.repeat_days*INTERVAL '24 hours',
  repeat_at=d.repeat_at+(d.cycles_elapsed+1)*d.repeat_days*INTERVAL '24 hours'
 FROM due d WHERE t.id=d.id`,[taskId,portalType,personId]);
}

module.exports={advanceTaskCycles};

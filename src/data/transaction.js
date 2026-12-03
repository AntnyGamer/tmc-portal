'use strict';

async function withTransaction(pool, work, begin = 'BEGIN') {
 const db = await pool.connect();
 let releaseError;
 try {
  await db.query(begin);
  const result = await work(db);
  await db.query('COMMIT');
  return result;
 } catch (error) {
  try { await db.query('ROLLBACK'); }
  catch (rollbackError) { releaseError = rollbackError; }
  throw error;
 } finally {
  db.release(releaseError);
 }
}

module.exports = {withTransaction};

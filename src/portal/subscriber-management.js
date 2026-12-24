'use strict';

const order={newest:'recorded_at DESC,email',oldest:'recorded_at,email',email:'email'};
const statuses=['subscribed','unsubscribed','suppressed'];
const bad=(message,status=400)=>Object.assign(Error(message),{status});

function subscriberFilters(query){
 const status=query.status??'';
 const search=query.q??'';
 const offset=Number(query.offset??0);
 const sort=query.sort??'newest';
 if((status&&!statuses.includes(status))||typeof search!=='string'||search.length>254||
   !Object.hasOwn(order,sort)||!Number.isSafeInteger(offset)||offset<0||offset>100_000)throw bad('Invalid subscriber filters.');
 return {status,search:search.trim().toLowerCase(),offset,sort};
}
async function subscribers(pool,{status,search,offset,sort},limit){
 return (await pool.query(`SELECT email,status,source,recorded_at
  FROM newsletter_consent
  WHERE ($1='' OR status=$1) AND ($2='' OR strpos(lower(email),$2)>0)
  ORDER BY ${order[sort]} LIMIT $3 OFFSET $4`,[status,search,limit,offset])).rows;
}
function csvField(value){
 const text=String(value instanceof Date?value.toISOString():value??'').replace(/^([\s\uFEFF]*[=+@\uFF1D\uFF0B\uFF20\uFF0D-]|[\r\n\t])/u,"'$1");
 return '"'+text.replaceAll('"','""')+'"';
}

function registerSubscribers(app,{pool,access}){
 const base='/api/website-management/subscribers';
 app.get(base,...access,async(req,res)=>{
  const rows=await subscribers(pool,subscriberFilters(req.query),51);
  res.json({rows:rows.slice(0,50),more:rows.length>50});
 });
 app.get(base+'/export',...access,async(req,res)=>{
  const rows=await subscribers(pool,{...subscriberFilters(req.query),offset:0},10001);
  if(rows.length>10000)throw bad('Filter the export to at most 10,000 subscribers.',409);
  const keys=['email','status','source','recorded_at'];
  res.attachment('tmc-newsletter-subscribers.csv').type('text/csv')
   .send([keys.join(','),...rows.map(row=>keys.map(name=>csvField(row[name])).join(','))].join('\r\n'));
 });

}

module.exports={registerSubscribers,csvField};

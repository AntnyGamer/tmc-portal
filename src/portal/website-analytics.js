'use strict';

const {JWT}=require('google-auth-library');
const {productionMain,isPreview}=require('./deployment-env');
const DAY=86400_000;
const iso=value=>new Date(value).toISOString().slice(0,10);
const summary=['activeUsers','sessions','screenPageViews','engagementRate','averageSessionDuration'];
const breakdowns=[
 ['pages','pagePath','screenPageViews'],['sources','sessionSourceMedium','sessions'],['referrals','pageReferrer','sessions'],
 ['countries','country','sessions'],['devices','deviceCategory','sessions'],['browsers','browser','sessions'],
 ['systems','operatingSystem','sessions'],['campaigns','sessionCampaignName','sessions']
];
const conversions=['membership_application_completed','newsletter_subscription_confirmed'];
const unavailable=reason=>({available:false,reason});

function reportDates({from,through}){
 const valid=value=>typeof value==='string'&&/^\d{4}-\d\d-\d\d$/.test(value)&&Number.isFinite(Date.parse(value))&&iso(Date.parse(value))===value;
 if(!valid(from)||!valid(through))return null;
 const first=Date.parse(from),last=Date.parse(through),days=(last-first)/DAY+1;
 if(days<1||days>93||last>Date.now()+DAY||first<Date.UTC(2000,0,1))return null;
 return [{startDate:from,endDate:through,name:'current'},
  {startDate:iso(first-days*DAY),endDate:iso(first-DAY),name:'previous'}];
}

function clientFor(env){
 if(!(productionMain(env)||(isPreview(env)&&env.TMC_GA4_PREVIEW_REPORTING==='true'))||!/^\d{3,20}$/.test(env.TMC_GA4_PROPERTY_ID??'')||!env.TMC_GA4_SERVICE_ACCOUNT_JSON)return null;
 try{
  const credential=JSON.parse(env.TMC_GA4_SERVICE_ACCOUNT_JSON);
  if(credential.type!=='service_account'||!credential.client_email||!credential.private_key)return null;
  return new JWT({email:credential.client_email,key:credential.private_key,scopes:['https://www.googleapis.com/auth/analytics.readonly']});
 }catch{return null;}
}
function cleanRows(report){
 return (report.rows??[]).map(row=>({
  dimensions:(row.dimensionValues??[]).map(value=>String(value.value??'').slice(0,400)),
  metrics:(row.metricValues??[]).map(value=>value.value!==''&&Number.isFinite(Number(value.value))?Number(value.value):null)
 }));
}
async function buildReport(client,property,dateRanges,fetcher){
 const {token}=await client.getAccessToken();
 if(!token)throw Error('Analytics authorization is unavailable.');
 const make=(metrics,dimensions=[],ranges=[dateRanges[0]],limit='15')=>({dateRanges:ranges,dimensions:dimensions.map(name=>({name})),
  metrics:metrics.map(name=>({name})),limit,...(dimensions.length?{orderBys:[{metric:{metricName:metrics[0]},desc:true}]}:{})});
 const jobs=[
  ['summary',make(summary,[],dateRanges)],
  ['conversions',{...make(['eventCount'],['eventName'],dateRanges),
   dimensionFilter:{filter:{fieldName:'eventName',inListFilter:{values:conversions,caseSensitive:true}}}}],
  ...breakdowns.map(([label,dimension,metric])=>[label,{
   ...make([metric],[dimension]),
   // Reports display only TMC's privacy-filtered tracking values.
   dimensionFilter:{notExpression:{filter:{fieldName:dimension,inListFilter:{values:['(not set)','(direct)',''],caseSensitive:true}}}}
  }])
 ];
 const result={}, problems=[];
 for(let offset=0;offset<jobs.length;offset+=5){
  const group=jobs.slice(offset,offset+5);
  try{
   const response=await fetcher('https://analyticsdata.googleapis.com/v1beta/properties/'+property+':batchRunReports',{
    method:'POST',redirect:'error',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},
    body:JSON.stringify({requests:group.map(([,request])=>request)}),signal:AbortSignal.timeout(7000)
   });
   if(!response.ok){
    await response.body?.cancel();
    if([401,403].includes(response.status))return unavailable('The reporting account needs Viewer access to the GA4 property and an enabled Analytics Data API.');
    throw Error('Analytics API status '+response.status);
   }
   const {reports}=await response.json();
   if(!Array.isArray(reports)||reports.length!==group.length)throw Error('Incomplete Analytics API response.');
   for(const [i,[label]] of group.entries()){
    result[label]={rows:cleanRows(reports[i]),thresholded:reports[i].metadata?.subjectToThresholding===true};
   }
  }catch{problems.push(...group.map(([label])=>label));}
 }
 if(problems.length===jobs.length)return unavailable('Google Analytics did not return a report. Try again later.');
 return {available:true,dateRanges,reports:result,unavailableReports:problems};
}
function registerWebsiteAnalytics(app,{access,env=process.env,client=clientFor(env),fetcher=fetch}){
 const cache=new Map();
 let running=false;
 app.get('/api/website-management/analytics',...access,async(req,res)=>{
  const dates=reportDates(req.query);
  if(!dates)return res.status(400).json({error:'Choose a date range of up to 93 days.'});
  if(!client)return res.json(unavailable('Analytics reporting needs the numeric GA4 property ID and a dedicated read-only service account.'));
  const key=dates[0].startDate+'/'+dates[0].endDate;
  const found=cache.get(key);
  if(found&&found.expires>Date.now())return res.json(await found.result);
  if(running)return res.status(429).json({error:'A Google Analytics report is loading. Try again shortly.'});
  running=true;
  const result=buildReport(client,env.TMC_GA4_PROPERTY_ID,dates,fetcher)
   .catch(()=>unavailable('Google Analytics authorization is unavailable. Check the reporting credentials.'));
  const entry={result,expires:Date.now()+5*60_000};
  if(cache.size>=24)cache.delete(cache.keys().next().value);
  cache.set(key,entry);
  try{
   const report=await result;
   if(!report.available)entry.expires=Date.now()+30_000;
   return res.json(report);
  }finally{running=false;}
 });
}

module.exports={registerWebsiteAnalytics,reportDates,buildReport};

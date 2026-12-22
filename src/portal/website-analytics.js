'use strict';

const {JWT}=require('google-auth-library');
const {productionMain}=require('./deployment-env');
const DAY=86400_000;
const MAX_RANGE_DAYS=366;
const MIN_CITY_USERS=5;
const MAX_CONCURRENT_REPORTS=2;
const iso=value=>new Date(value).toISOString().slice(0,10);
const summaryMetrics=['activeUsers','sessions','screenPageViews','engagementRate','averageSessionDuration','userEngagementDuration','newUsers'];
const conversionEvents=['membership_application_completed','newsletter_subscription_confirmed'];
const EMPTY_VALUES=['(not set)',''];
const NON_CAMPAIGN_VALUES=['(not set)','(direct)','(organic)','(referral)','(none)','(cross-network)',''];
const AUTH_MESSAGE='The reporting account needs Viewer access to the GA4 property and an enabled Analytics Data API.';
const unavailable=reason=>({available:false,reason});

const notIn=(fieldName,values)=>({notExpression:{filter:{fieldName,inListFilter:{values,caseSensitive:true}}}});
const inList=(fieldName,values)=>({filter:{fieldName,inListFilter:{values,caseSensitive:true}}});

function reportDates({from,through}){
 const valid=value=>typeof value==='string'&&/^\d{4}-\d\d-\d\d$/.test(value)&&Number.isFinite(Date.parse(value))&&iso(Date.parse(value))===value;
 if(!valid(from)||!valid(through))return null;
 const first=Date.parse(from),last=Date.parse(through),days=(last-first)/DAY+1;
 if(days<1||days>MAX_RANGE_DAYS||last>Date.now()+DAY||first<Date.UTC(2000,0,1))return null;
 return [{startDate:from,endDate:through,name:'current'},
  {startDate:iso(first-days*DAY),endDate:iso(first-DAY),name:'previous'}];
}

function clientFor(env){
 if(!productionMain(env)||!/^\d{3,20}$/.test(env.TMC_GA4_PROPERTY_ID??'')||!env.TMC_GA4_SERVICE_ACCOUNT_JSON)return null;
 try{
  const credential=JSON.parse(env.TMC_GA4_SERVICE_ACCOUNT_JSON);
  if(credential.type!=='service_account'||!credential.client_email||!credential.private_key)return null;
  return new JWT({email:credential.client_email,key:credential.private_key,scopes:['https://www.googleapis.com/auth/analytics.readonly']});
 }catch{return null;}
}
function cleanRows(report){
 return (report?.rows??[]).map(row=>({
  dimensions:(row.dimensionValues??[]).map(value=>String(value.value??'').slice(0,400)),
  metrics:(row.metricValues??[]).map(value=>value.value!==''&&value.value!=null&&Number.isFinite(Number(value.value))?Number(value.value):null)
 }));
}
function sanitizeReferrers(rows){
 const merged=new Map();
 for(const row of rows){
  const raw=row.dimensions[0]||'';
  let cleaned='';
  try{
   const parsed=new URL(raw);
   if(parsed.protocol!=='http:'&&parsed.protocol!=='https:')continue;
   cleaned=(parsed.hostname.toLowerCase().replace(/^www\./,'')+(parsed.pathname==='/'?'':parsed.pathname)).slice(0,200);
  }catch{
   // Skip scheme-bearing non-HTTP values (e.g. mailto:, data:, javascript:) and strip query/hash tokens.
   if(/^[a-z][a-z0-9+.-]*:/i.test(raw))continue;
   cleaned=raw.split(/[?#]/,1)[0].slice(0,200);
  }
  if(!cleaned)continue;
  const sessions=row.metrics[0];
  const users=row.metrics[1];
  const existing=merged.get(cleaned);
  if(!existing){
   merged.set(cleaned,{dimensions:[cleaned],metrics:[sessions,users]});
  }else{
   // Sessions are additive across stripped query variants; distinct users are not.
   existing.metrics[0]=sessions!==null&&existing.metrics[0]!==null?existing.metrics[0]+sessions:null;
   existing.metrics[1]=null;
  }
 }
 return [...merged.values()].sort((a,b)=>(b.metrics[0]??-1)-(a.metrics[0]??-1));
}
function filterCityPrivacy(rows){
 let privacyFiltered=false;
 const safe=rows.filter(row=>{
  const users=row.metrics[1];
  if(users===null||users<MIN_CITY_USERS){privacyFiltered=true;return false;}
  return true;
 });
 return {rows:safe,privacyFiltered};
}
function reportJobs(dateRanges){
 const current=[dateRanges[0]];
 const make=(metrics,dimensions=[],ranges=current,limit='15',extra={})=>({
  dateRanges:ranges,
  dimensions:dimensions.map(name=>({name})),
  metrics:metrics.map(name=>({name})),
  limit,
  ...(dimensions.length&&!extra.orderBys?{orderBys:[{metric:{metricName:metrics[0]},desc:true}]}:{}),
  ...extra
 });
 return [
  // Batch 1: Core summary, trend, visitor mix, outcomes, and channels
  ['summary',make(summaryMetrics,[],dateRanges)],
  ['daily',make(['activeUsers','sessions','screenPageViews','newUsers'],['date'],current,'400',{orderBys:[{dimension:{dimensionName:'date'}}]})],
  ['newVsReturning',make(['activeUsers','sessions','screenPageViews','engagementRate','userEngagementDuration'],['newVsReturning'],current,'5',{dimensionFilter:notIn('newVsReturning',EMPTY_VALUES)})],
  ['conversions',make(['eventCount'],['eventName'],dateRanges,'10',{dimensionFilter:inList('eventName',conversionEvents)})],
  ['channels',make(['sessions','activeUsers','engagementRate'],['sessionDefaultChannelGroup'],current,'15',{dimensionFilter:notIn('sessionDefaultChannelGroup',EMPTY_VALUES)})],
  // Batch 2: Content and acquisition
  ['pages',make(['screenPageViews','activeUsers','userEngagementDuration'],['pagePath'],current,'20',{dimensionFilter:notIn('pagePath',EMPTY_VALUES)})],
  ['landingPages',make(['sessions','activeUsers','engagementRate','userEngagementDuration'],['landingPage'],current,'20',{dimensionFilter:notIn('landingPage',EMPTY_VALUES)})],
  ['sources',make(['sessions','activeUsers','engagementRate'],['sessionSourceMedium'],current,'20',{dimensionFilter:notIn('sessionSourceMedium',EMPTY_VALUES)})],
  ['referrals',make(['sessions','activeUsers'],['pageReferrer'],current,'20',{dimensionFilter:notIn('pageReferrer',EMPTY_VALUES)})],
  ['campaigns',make(['sessions','activeUsers','engagementRate'],['sessionCampaignName'],current,'15',{dimensionFilter:notIn('sessionCampaignName',NON_CAMPAIGN_VALUES)})],
  // Batch 3: Geography and devices/browsers
  ['countries',make(['sessions','activeUsers'],['country'],current,'20',{dimensionFilter:notIn('country',EMPTY_VALUES)})],
  ['regions',make(['sessions','activeUsers'],['region','country'],current,'20',{dimensionFilter:notIn('region',EMPTY_VALUES)})],
  ['cities',make(['sessions','activeUsers'],['city','region','country'],current,'20',{dimensionFilter:notIn('city',EMPTY_VALUES)})],
  ['devices',make(['sessions','activeUsers','engagementRate'],['deviceCategory'],current,'10',{dimensionFilter:notIn('deviceCategory',EMPTY_VALUES)})],
  ['browsers',make(['sessions','activeUsers'],['browser'],current,'15',{dimensionFilter:notIn('browser',EMPTY_VALUES)})],
  // Batch 4: Systems, outcome attribution, and weekday rhythm
  ['systems',make(['sessions','activeUsers'],['operatingSystem'],current,'15',{dimensionFilter:notIn('operatingSystem',EMPTY_VALUES)})],
  ['channelConversions',make(['eventCount'],['sessionDefaultChannelGroup','eventName'],current,'40',{dimensionFilter:inList('eventName',conversionEvents)})],
  ['campaignConversions',make(['eventCount'],['sessionCampaignName','eventName'],current,'40',{dimensionFilter:{andGroup:{expressions:[inList('eventName',conversionEvents),notIn('sessionCampaignName',NON_CAMPAIGN_VALUES)]}}})],
  ['weekdays',make(['sessions','activeUsers'],['dayOfWeekName'],current,'7')]
 ];
}
function finalizeReport(label,raw){
 const thresholded=raw?.metadata?.subjectToThresholding===true;
 let rows=cleanRows(raw);
 if(label==='referrals')rows=sanitizeReferrers(rows);
 if(label==='cities'){
  const filtered=filterCityPrivacy(rows);
  return {rows:filtered.rows,thresholded,privacyFiltered:filtered.privacyFiltered};
 }
 return {rows,thresholded};
}
async function gaPost(url,token,body,timeoutMs,fetcher){
 const response=await fetcher(url,{
  method:'POST',redirect:'error',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},
  body:JSON.stringify(body),signal:AbortSignal.timeout(timeoutMs)
 });
 if(!response.ok){
  await response.body?.cancel();
  if([401,403].includes(response.status))return {authError:true};
  throw Error('Analytics API status '+response.status);
 }
 return {payload:await response.json()};
}
const validProperty=property=>typeof property==='string'&&/^\d{3,20}$/.test(property);
async function buildReport(client,property,dateRanges,fetcher){
 if(!validProperty(property))return unavailable('Analytics reporting needs a numeric GA4 property ID.');
 const {token}=await client.getAccessToken();
 if(!token)throw Error('Analytics authorization is unavailable.');
 const endpoint='https://analyticsdata.googleapis.com/v1beta/properties/'+property+':batchRunReports';
 const jobs=reportJobs(dateRanges);
 const groups=[];
 for(let offset=0;offset<jobs.length;offset+=5)groups.push(jobs.slice(offset,offset+5));
 const responses=await Promise.all(groups.map(async group=>{
  try{
   const result=await gaPost(endpoint,token,{requests:group.map(([,request])=>request)},10_000,fetcher);
   if(result.authError)return result;
   const {reports}=result.payload;
   if(!Array.isArray(reports)||reports.length!==group.length)return {group,failed:true};
   return {group,reports};
  }catch{return {group,failed:true};}
 }));
 if(responses.some(item=>item.authError))return unavailable(AUTH_MESSAGE);
 const result={},problems=[];
 for(const item of responses){
  if(item.failed){problems.push(...item.group.map(([label])=>label));continue;}
  for(const [i,[label]] of item.group.entries())result[label]=finalizeReport(label,item.reports[i]);
 }
 if(problems.length===jobs.length)return unavailable('Google Analytics did not return a report. Try again later.');
 return {available:true,dateRanges,reports:result,unavailableReports:problems,minCityUsers:MIN_CITY_USERS};
}
async function buildRealtimeReport(client,property,fetcher){
 if(!validProperty(property))return unavailable('Analytics reporting needs a numeric GA4 property ID.');
 const {token}=await client.getAccessToken();
 if(!token)throw Error('Analytics authorization is unavailable.');
 const endpoint='https://analyticsdata.googleapis.com/v1beta/properties/'+property+':runRealtimeReport';
 let response;
 try{
  response=await gaPost(endpoint,token,{metrics:[{name:'activeUsers'},{name:'screenPageViews'}]},7_000,fetcher);
 }catch{return unavailable('Real-time visitor data is currently unavailable.');}
 if(response.authError)return unavailable(AUTH_MESSAGE);
 const totalData=response.payload;
 if(!Array.isArray(totalData?.metricHeaders)||!totalData.metricHeaders.length)
  return unavailable('Real-time visitor data is currently unavailable.');
 const thresholded=totalData.metadata?.subjectToThresholding===true;
 const totalRows=cleanRows(totalData);
 const count=value=>value!==null&&value>=0?value:null;
 const activeUsers=totalRows.length?count(totalRows[0].metrics[0]):thresholded?null:0;
 const screenPageViews=totalRows.length?count(totalRows[0].metrics[1]):thresholded?null:0;
 return {available:true,activeUsers,screenPageViews,thresholded,fetchedAt:new Date().toISOString()};
}
function registerWebsiteAnalytics(app,{access,env=process.env,client=clientFor(env),fetcher=fetch}){
 const cache=new Map();
 let running=0;
 let realtimeEntry=null;
 app.get('/api/website-management/analytics',...access,async(req,res)=>{
  const dates=reportDates(req.query);
  if(!dates)return res.status(400).json({error:`Choose a date range of up to ${MAX_RANGE_DAYS} days.`});
  if(!client)return res.json(unavailable('Analytics reporting needs the numeric GA4 property ID and a dedicated read-only service account.'));
  const now=Date.now();
  const key=dates[0].startDate+'/'+dates[0].endDate;
  const found=cache.get(key);
  if(found&&found.expires>now)return res.json(await found.result);
  if(running>=MAX_CONCURRENT_REPORTS)return res.status(429).json({error:'Google Analytics reports are loading. Try again shortly.'});
  running++;
  const result=buildReport(client,env.TMC_GA4_PROPERTY_ID,dates,fetcher)
   .catch(()=>unavailable('Google Analytics authorization is unavailable. Check the reporting credentials.'));
  const entry={result,expires:now+5*60_000};
  for(const [entryKey,item] of cache)if(item.expires<=now)cache.delete(entryKey);
  if(cache.size>=24)cache.delete(cache.keys().next().value);
  cache.set(key,entry);
  try{
   const report=await result;
   if(!report.available)entry.expires=Date.now()+30_000;
   return res.json(report);
  }finally{running--;}
 });
 app.get('/api/website-management/analytics/realtime',...access,async(_req,res)=>{
  if(!client)return res.json(unavailable('Analytics reporting needs the numeric GA4 property ID and a dedicated read-only service account.'));
  if(realtimeEntry&&realtimeEntry.expires>Date.now())return res.json(await realtimeEntry.result);
  const result=buildRealtimeReport(client,env.TMC_GA4_PROPERTY_ID,fetcher)
   .catch(()=>unavailable('Real-time visitor data is currently unavailable.'));
  const entry={result,expires:Date.now()+30_000};
  realtimeEntry=entry;
  const report=await result;
  if(!report.available)entry.expires=Date.now()+15_000;
  return res.json(report);
 });
}

module.exports={registerWebsiteAnalytics,reportDates,buildReport,buildRealtimeReport};

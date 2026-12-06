'use strict';

const fs=require('node:fs');

const repository=process.env.GITHUB_REPOSITORY;
const token=process.env.GITHUB_TOKEN;
const eventPath=process.env.GITHUB_EVENT_PATH;
if(repository!=='AntnyGamer/tmc-portal'||!token||!eventPath)throw Error('Missing trusted workflow context.');

const event=JSON.parse(fs.readFileSync(eventPath,'utf8'));
const run=event.workflow_run;
if(!run||run.name!=='Preview build'||run.conclusion!=='success'||run.event!=='pull_request')
 throw Error('This workflow run is not a successful preview build.');

async function github(pathname,options={}){
 const response=await fetch(`https://api.github.com${pathname}`,{
  ...options,
  headers:{
   Accept:'application/vnd.github+json',
   Authorization:`Bearer ${token}`,
   'X-GitHub-Api-Version':'2022-11-28',
   ...(options.headers||{})
  }
 });
 if(!response.ok)throw Error(`GitHub API request failed (${response.status}).`);
 return response.status===204?null:response.json();
}

async function findPullRequest(){
 for(const item of run.pull_requests||[]){
  const pull=await github(`/repos/${repository}/pulls/${item.number}`);
  if(pull.base.repo.full_name===repository&&pull.state==='open')return pull.number;
 }
 const candidates=await github(`/repos/${repository}/commits/${run.head_sha}/pulls?per_page=100`);
 const pull=candidates.find(item=>item.base.repo.full_name===repository&&item.state==='open');
 return pull?.number||0;
}

async function main(){
 const number=await findPullRequest();
 if(!number)return;
 const marker='<!-- tmc-preview-url -->';
 const url=`https://pr-${number}.preview.themoralcoalition.org`;
 const body=`${marker}\nPreview: ${url}\n\nThis isolated preview uses fictional data and is protected by HTTP Basic Auth.`;
 const comments=await github(`/repos/${repository}/issues/${number}/comments?per_page=100`);
 const existing=comments.find(comment=>comment.body?.includes(marker));
 if(existing){
  if(existing.body!==body)await github(`/repos/${repository}/issues/comments/${existing.id}`,{
   method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify({body})
  });
 }else{
  await github(`/repos/${repository}/issues/${number}/comments`,{
   method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({body})
  });
 }
}

main().catch(error=>{
 console.error(error.message);
 process.exitCode=1;
});

'use strict';

function readEditor(fetcher,env,path,timeout){
 return fetcher('http://127.0.0.1:4174/_manage/'+path,{
  headers:{Authorization:'Bearer '+env.TMC_WEBSITE_EDITOR_KEY,'X-TMC-Actor':'0'},
  redirect:'error',signal:AbortSignal.timeout(timeout)
 });
}
module.exports={readEditor};

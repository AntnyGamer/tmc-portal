'use strict';

const deploymentBranch=(env=process.env)=>env.TMC_DEPLOYMENT_BRANCH;
const isPreview=(env=process.env)=>env.TMC_DEPLOYMENT_PREVIEW==='true';
const productionMain=(env=process.env)=>deploymentBranch(env)==='main'&&!isPreview(env);
const releaseCommit=(env=process.env)=>env.TMC_RELEASE_COMMIT??'';

const liveDeployment=(env=process.env)=>productionMain(env)&&env.NODE_ENV==='production'&&env.TMC_DEPLOYMENT_PREVIEW==='false';
// Apply before constructing clients, including modules which read credentials on import.
// Keep the preview editor's dedicated Unix socket and local simulation paths.
function isolateIntegrations(env){
 if(liveDeployment(env))return;
 if(productionMain(env)&&env.NODE_ENV==='production'&&env.TMC_DEPLOYMENT_PREVIEW===undefined){
  console.warn('TMC_DEPLOYMENT_PREVIEW is unset; disabling live integrations. Set TMC_DEPLOYMENT_PREVIEW=false explicitly for production.');
 }
 for(const name of Object.keys(env)){
  if(/^(RESEND_|VAPID_|GOOGLE_|SQUARE_|PLAID_|WHATSAPP_|DISCORD_|TMC_GA4_|TMC_RESEND_)/.test(name))delete env[name];
 }
 if(!isPreview(env))delete env.TMC_WEBSITE_EDITOR_KEY;
}
module.exports={deploymentBranch,isPreview,productionMain,releaseCommit,liveDeployment,isolateIntegrations};

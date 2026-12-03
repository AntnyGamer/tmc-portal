'use strict';

// The production host supplies platform-independent settings. Retain the old
// names as fallbacks for existing deployments and preview isolation.
const deploymentBranch=(env=process.env)=>env.TMC_DEPLOYMENT_BRANCH??env.RENDER_GIT_BRANCH;
const isPreview=(env=process.env)=>env.TMC_DEPLOYMENT_PREVIEW==='true'||env.RENDER_IS_PULL_REQUEST==='true';
const productionMain=(env=process.env)=>deploymentBranch(env)==='main'&&!isPreview(env);
const releaseCommit=(env=process.env)=>env.TMC_RELEASE_COMMIT??env.RENDER_GIT_COMMIT??'';
module.exports={deploymentBranch,isPreview,productionMain,releaseCommit};

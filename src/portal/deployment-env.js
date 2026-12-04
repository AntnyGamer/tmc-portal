'use strict';

const deploymentBranch=(env=process.env)=>env.TMC_DEPLOYMENT_BRANCH;
const isPreview=(env=process.env)=>env.TMC_DEPLOYMENT_PREVIEW==='true';
const productionMain=(env=process.env)=>deploymentBranch(env)==='main'&&!isPreview(env);
const releaseCommit=(env=process.env)=>env.TMC_RELEASE_COMMIT??'';
module.exports={deploymentBranch,isPreview,productionMain,releaseCommit};

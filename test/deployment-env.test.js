'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {deploymentBranch,isPreview,productionMain,releaseCommit}=require('../src/portal/deployment-env');
test('explicit platform-independent settings preserve production and preview boundaries',()=>{
 assert.equal(productionMain({TMC_DEPLOYMENT_BRANCH:'main'}),true);
 assert.equal(productionMain({TMC_DEPLOYMENT_BRANCH:'main',TMC_DEPLOYMENT_PREVIEW:'true'}),false);
 assert.equal(productionMain({TMC_DEPLOYMENT_BRANCH:'preview'}),false);
 assert.equal(productionMain({}),false);
 assert.equal(deploymentBranch({TMC_DEPLOYMENT_BRANCH:'main'}),'main');
 assert.equal(isPreview({TMC_DEPLOYMENT_PREVIEW:'true'}),true);
 assert.equal(releaseCommit({TMC_RELEASE_COMMIT:'new'}),'new');
});

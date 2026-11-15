'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const root=path.resolve(__dirname,'..');

test('container preserves the Node server and runs as a non-root user',()=>{
 const docker=fs.readFileSync(path.join(root,'Dockerfile'),'utf8');
 assert.match(docker,/FROM node:24-alpine/);
 assert.match(docker,/ENV NODE_ENV=production/);
 assert.match(docker,/PORT=3000/);
 assert.match(docker,/npm ci --omit=dev --ignore-scripts/);
 assert.match(docker,/RUN npm run test:server && npm run build/);
 assert.match(docker,/USER node\s+EXPOSE 3000\s+CMD \["node", "server\.js"\]/);
 assert.doesNotMatch(docker,/DATABASE_URL=|SESSION_KEY=|VIEW_PASSWORD_HASH=|OTHER_PASSWORD_HASH=/);
});

test('container build context excludes local secrets and dependencies',()=>{
 const ignore=fs.readFileSync(path.join(root,'.dockerignore'),'utf8').split(/\r?\n/);
 for(const entry of ['.git','node_modules','.env','.env.*'])assert.ok(ignore.includes(entry),`Missing Docker ignore for ${entry}`);
 const server=fs.readFileSync(path.join(root,'server.js'),'utf8');
 assert.match(server,/app\.get\('\/health'/);
 assert.match(server,/app\.listen\(PORT,'0\.0\.0\.0'/);
});

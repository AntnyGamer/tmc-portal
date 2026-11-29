'use strict';
const fs=require('node:fs');
const path=require('node:path');
const root=path.join(__dirname,'..');
const data=JSON.parse(fs.readFileSync(path.join(root,'content/roles.json'),'utf8'));
const HTML_ESCAPES=Object.freeze({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'});
const escape=value=>String(value).replace(/[&<>"']/g,c=>HTML_ESCAPES[c]);
const logo='/assets/tmc-logo-74.3e213b97ea2f.webp';
const navigation=data.roles.map((role,i)=>`<li><a href="#${escape(role.slug)}">${escape(role.name)} <span>(#${i+1})</span></a></li>`).join('\n');
const profiles=data.roles.map((role,i)=>`<article class="role-profile" id="${escape(role.slug)}" aria-labelledby="${escape(role.slug)}-title">
 <h2 id="${escape(role.slug)}-title">${escape(role.name)} <span class="role-position">(#${i+1})</span></h2>
 ${role.description.split('\n\n').map(paragraph=>`<p>${escape(paragraph)}</p>`).join('\n')}
 <h3>Example duties</h3>
 <ul>${role.duties.map(duty=>`<li>${escape(duty)}</li>`).join('')}</ul>
</article>`).join('\n');
const html=`<!doctype html>
<html lang="en">
<head>
 <meta charset="utf-8">
 <meta name="viewport" content="width=device-width, initial-scale=1">
 <meta name="theme-color" content="#ffffff">
 <title>Leadership Roles · The Moral Coalition</title>
 <meta name="description" content="The Moral Coalition's leadership positions, responsibilities, example duties, and leadership hierarchy.">
 <link rel="canonical" href="https://portal.themoralcoalition.org/roles">
 <link rel="icon" type="image/png" sizes="32x32" href="/assets/tmc-logo-32.3cc2ed40f555.png">
 <link rel="stylesheet" href="/style.css?v=8">
</head>
<body class="roles-page" id="top">
 <a class="skip-link" href="#role-content">Skip to role descriptions</a>
 <header class="public-header"><a class="public-brand" href="/roles"><img src="${logo}" width="42" height="42" alt="The Moral Coalition flag logo"><span>The Moral Coalition<small>Leadership &amp; responsibilities</small></span></a><a class="portal-link" href="/">Team portal <svg class="ui-arrow" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M7 17 17 7 M7 7h10v10"/></svg></a></header>
 <main class="roles-content" id="role-content">
  <div class="roles-intro"><h1>Leadership Roles</h1><p class="roles-lead">Responsibilities and example duties for each position, listed in order of authority.</p></div>
  <section class="authority-note" aria-labelledby="authority-heading"><h2 id="authority-heading">${escape(data.authorityTitle)}</h2><p>${escape(data.authority)}</p></section>
  <div class="roles-layout"><aside class="role-index"><details open><summary>Jump to a role</summary><nav aria-label="Leadership positions"><ol>${navigation}</ol></nav></details></aside><div class="role-profiles">${profiles}</div></div>
 </main>
 <footer class="public-footer"><span>The Moral Coalition</span><a href="#top">Back to top <svg class="ui-arrow" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M12 19V5 M5 12l7-7 7 7"/></svg></a></footer>
</body>
</html>
`;
fs.writeFileSync(path.join(root,'public/roles.html'),html);

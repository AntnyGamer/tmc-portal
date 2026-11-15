'use strict';
const fs=require('node:fs');
const path=require('node:path');
const root=path.join(__dirname,'..');
const data=JSON.parse(fs.readFileSync(path.join(root,'content/roles.json'),'utf8'));
const escape=value=>String(value).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const logo='/assets/tmc-logo-74.3e213b97ea2f.webp';
const navigation=data.roles.map((role,i)=>`<li><a href="#${escape(role.slug)}"><span>${String(i+1).padStart(2,'0')}</span>${escape(role.name)}</a></li>`).join('\n');
const profiles=data.roles.map((role,i)=>`<article class="role-profile" id="${escape(role.slug)}" aria-labelledby="${escape(role.slug)}-title">
 <p class="role-number">POSITION ${String(i+1).padStart(2,'0')}</p>
 <h2 id="${escape(role.slug)}-title">${escape(role.name)}</h2>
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
 <meta name="description" content="Explore The Moral Coalition's 19 leadership positions, their responsibilities, example duties, and leadership hierarchy.">
 <link rel="canonical" href="https://tmc-leadership-portal.onrender.com/roles">
 <link rel="icon" type="image/png" sizes="32x32" href="/assets/tmc-logo-32.3cc2ed40f555.png">
 <link rel="stylesheet" href="/style.css?v=8">
</head>
<body class="roles-page" id="top">
 <a class="skip-link" href="#role-content">Skip to role descriptions</a>
 <header class="public-header"><a class="public-brand" href="/roles"><img src="${logo}" width="42" height="42" alt="The Moral Coalition flag logo"><span>The Moral Coalition<small>Leadership &amp; responsibilities</small></span></a><a class="portal-link" href="/">Team portal <span aria-hidden="true">↗</span></a></header>
 <main class="roles-content" id="role-content">
  <div class="roles-intro"><p class="eyebrow">THE PEOPLE BEHIND THE MISSION</p><h1>Leadership roles</h1><p class="roles-lead">Explore the responsibilities of our 19 leadership positions, ranked from highest to lowest authority.</p></div>
  <section class="authority-note" aria-labelledby="authority-heading"><h2 id="authority-heading">${escape(data.authorityTitle)}</h2><p>${escape(data.authority)}</p></section>
  <div class="roles-layout"><aside class="role-index"><details open><summary>Jump to a role</summary><nav aria-label="Leadership positions"><ol>${navigation}</ol></nav></details></aside><div class="role-profiles">${profiles}</div></div>
 </main>
 <footer class="public-footer"><span>The Moral Coalition</span><a href="#top">Back to top ↑</a></footer>
</body>
</html>
`;
fs.writeFileSync(path.join(root,'public/roles.html'),html);

'use strict';
const HTML_ESCAPES=Object.freeze({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'});
const escapeHtml=value=>String(value).replace(/[&<>"']/g,c=>HTML_ESCAPES[c]);
const lines=value=>escapeHtml(value).replace(/\r\n?|\n/g,'<br>');
const paragraph=value=>'<p style="margin:0 0 16px">'+(typeof value==='string'?lines(value):'<strong>'+lines(value.bold)+'</strong>'+lines(value.rest??''))+'</p>';
const LOGO='https://www.themoralcoalition.org/media/341bf8_5da41766a9864e7c8802bc6522c5ac0f~mv2.png';

function renderEmail({title,paragraphs=[],details=[],code,steps=[],action,links=[],footer=[],bodyHtml='',unsubscribeUrl}){
 const renderButton=action=>'<p style="margin:24px 0"><a href="'+escapeHtml(action.url)+'" style="display:inline-block;background-color:#563164;border:12px solid #563164;border-left-width:20px;border-right-width:20px;border-radius:9px;color:#ffffff;font-weight:bold;text-decoration:none">'+escapeHtml(action.label)+'</a></p>';
 return '<div style="font:16px Arial,sans-serif;line-height:1.6;color:#25212b;max-width:600px;margin:0 auto;padding:20px;overflow-wrap:anywhere">'+
  '<img src="'+LOGO+'" width="100" alt="The Moral Coalition logo" style="display:block;max-width:100%;height:auto;margin:0 0 24px">'+
  '<h1 style="font-size:25px;line-height:1.25;color:#563164;margin:0 0 20px">'+lines(title)+'</h1>'+
  paragraphs.map(paragraph).join('')+bodyHtml+
  (details.length?'<div style="background:#f7f4f8;border:1px solid #e7dfea;border-radius:8px;padding:14px;margin:0 0 16px">'+
   details.map(([label,value])=>'<div style="margin:4px 0"><strong>'+escapeHtml(label)+':</strong> '+lines(value)+'</div>').join('')+'</div>':'')+
  (code?'<div style="background:#f7f4f8;border:1px solid #e7dfea;border-radius:8px;padding:16px;margin:0 0 20px"><strong>Your one-time activation code:</strong><div style="font: bold 28px/1.5 monospace;letter-spacing:3px;color:#563164">'+escapeHtml(code)+'</div></div>':'')+
  (steps.length?'<ol style="margin:0 0 16px;padding-left:24px">'+steps.map(step=>'<li style="margin:0 0 8px">'+lines(step)+'</li>').join('')+'</ol>':'')+
  (action?renderButton(action):'')+
  links.map(renderButton).join('')+
  (footer.length||unsubscribeUrl?'<div style="font-size:14px;line-height:1.6;border-top:1px solid #e7dfea;padding-top:16px;margin-top:24px">'+
   footer.map(paragraph).join('')+(unsubscribeUrl?'<a href="'+escapeHtml(unsubscribeUrl)+'">Unsubscribe</a>':'')+'</div>':'')+
  '</div>';
}
function renderPortalPage({title,body,description='',robots='noindex',colorScheme=false,styles=['/verify-email.css'],head='',brand=false,eyebrow=''}){
 const meta=[
  '<meta charset="utf-8">',
  '<meta name="viewport" content="width=device-width,initial-scale=1">',
  description?`<meta name="description" content="${escapeHtml(description)}">`:'',
  robots?`<meta name="robots" content="${robots}">`:'',
  colorScheme?'<meta name="color-scheme" content="light dark">':'',
  `<title>${escapeHtml(title)} · The Moral Coalition</title>`,
  ...styles.map(href=>`<link rel="stylesheet" href="${href}">`),
  head
 ].filter(Boolean).join('');
 const header=(brand?'<div class="brand"><img src="/assets/tmc-logo-74.3e213b97ea2f.webp" width="44" height="44" alt="">The Moral Coalition</div>':'')+
  (eyebrow?`<p class="eyebrow">${escapeHtml(eyebrow)}</p>`:'');
 return `<!doctype html><html lang="en"><head>${meta}</head><body><main>${header}<h1>${escapeHtml(title)}</h1>${body}</main></body></html>`;
}
module.exports={renderEmail,renderPortalPage,escapeHtml,lines};

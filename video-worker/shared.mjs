const VIDEO_TYPES=new Set(['video/mp4','video/webm','video/quicktime']);
export const isVideoMime=mime=>VIDEO_TYPES.has(mime);

export function workerOrigin(raw){
 try{
  const url=new URL(raw);
  return url.protocol==='https:'&&!url.username&&!url.password&&!url.search&&!url.hash&&url.pathname==='/'?url.origin:null;
 }catch{return null;}
}
export function configuredWorkerOrigin(raw,secret){
 const base=workerOrigin(raw);
 return base&&typeof secret==='string'&&secret.length>=32?base:null;
}

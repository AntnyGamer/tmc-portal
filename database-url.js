'use strict';

// Preserve node-postgres's existing certificate and hostname verification when
// its legacy sslmode aliases change meaning in a future driver release.
function databaseUrl(raw){
 if(!raw)return raw;
 let url;try{url=new URL(raw);}catch{throw Error('Invalid database connection URL');}
 if(url.searchParams.get('uselibpqcompat')!=='true'&&['prefer','require','verify-ca'].includes(url.searchParams.get('sslmode'))){
  url.searchParams.set('sslmode','verify-full');return url.toString();
 }
 return raw;
}

module.exports={databaseUrl};

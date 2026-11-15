'use strict';

// Require full certificate and hostname verification for TLS connections.
function databaseUrl(raw){
 if(!raw)return raw;
 let url;try{url=new URL(raw);}catch{throw Error('Invalid database connection URL');}
 if(url.searchParams.get('uselibpqcompat')!=='true'&&['prefer','require','verify-ca'].includes(url.searchParams.get('sslmode'))){
  url.searchParams.set('sslmode','verify-full');return url.toString();
 }
 return raw;
}

module.exports={databaseUrl};

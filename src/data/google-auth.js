'use strict';
const {UserRefreshClient,JWT}=require('google-auth-library');

const OWNER_EMAIL='themoralcoalition@gmail.com';

function parseAuthorizedUser(credentialJson){
 const credentials=JSON.parse(credentialJson||'null');
 const valid=credentials?.type==='authorized_user'&&typeof credentials.refresh_token==='string'&&Boolean(credentials.refresh_token)&&
  typeof credentials.client_id==='string'&&Boolean(credentials.client_id)&&typeof credentials.client_secret==='string'&&Boolean(credentials.client_secret);
 return valid?credentials:null;
}

function parseServiceAccount(raw,{errorMessage='Invalid Google service account credentials.'}={}){
 let credentials;
 try{credentials=JSON.parse(raw||'null');}catch{throw Error(errorMessage);}
 if(credentials?.type!=='service_account'||typeof credentials.client_email!=='string'||!credentials.client_email||
  typeof credentials.private_key!=='string'||!credentials.private_key)throw Error(errorMessage);
 return credentials;
}

function createServiceAccountClient(credentials,scopes){
 return new JWT({email:credentials.client_email,key:credentials.private_key,scopes});
}

function createGoogleOwnerClient({credentialJson,verifyIdentity,timeoutMs=10000,allowServiceAccountScopes=null,onError=null}={}){
 let clientPromise=null;
 let verified=false;
 function reset(){clientPromise=null;verified=false;}
 async function getClient(){
  if(!clientPromise){
   clientPromise=(async()=>{
    const owner=parseAuthorizedUser(credentialJson);
    if(owner){
     const connected=new UserRefreshClient({clientId:owner.client_id,clientSecret:owner.client_secret,refreshToken:owner.refresh_token});
     await verifyIdentity(connected);
     verified=true;
     return connected;
    }
    if(allowServiceAccountScopes){
     const service=parseServiceAccount(credentialJson,{errorMessage:'Missing Google authorization'});
     const connected=createServiceAccountClient(service,allowServiceAccountScopes);
     verified=true;
     return connected;
    }
    throw Error('Missing Google authorization');
   })();
  }
  return clientPromise;
 }
 async function request(options){
  try{
   const connected=await getClient();
   return await connected.request({...options,timeout:options.timeout??timeoutMs,retry:false});
  }catch(error){
   reset();
   if(onError)throw onError(error);
   throw error;
  }
 }
 async function verify({force=false}={}){
  if(verified&&!force)return;
  try{
   const connected=await getClient();
   if(force&&verified)await verifyIdentity(connected);
  }catch(error){reset();if(onError)throw onError(error);throw error;}
 }
 return {request,verify,reset,getClient,hasClient:()=>Boolean(clientPromise)};
}

module.exports={OWNER_EMAIL,parseAuthorizedUser,parseServiceAccount,createServiceAccountClient,createGoogleOwnerClient};

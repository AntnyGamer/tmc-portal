'use strict';

// NULL keeps existing administrator and leadership defaults. An explicit list
// replaces them, including when the owner selects no elevated actions.
const labels={
 members:'Manage accounts and applications',
 assignments:'Manage assignments',
 announcements:'Manage announcements',
 activities:'Manage events and opportunities',
 engagement:'Manage polls and feedback',
 content:'Edit member rules and offers',
 resources:'Manage resource files',
 website:'Manage website content, redirects and analytics',
 campaigns:'Manage email campaigns and subscribers',
 automations:'Manage automations',
 automationEmail:'Edit automation emails',
 register:'Operate the fundraiser register',
 fundraisers:'Manage fundraisers, register access, financial reports and refunds',
 reports:'View activity and export Portal data'
};
const keys=Object.keys(labels);
const ownerId=/^\d{1,18}$/.test(process.env.TMC_OWNER_PERSON_ID||'')?process.env.TMC_OWNER_PERSON_ID.replace(/^0+/,''):'';
const isOwner=user=>Boolean(ownerId&&user?.personId===ownerId&&(user.level==='admin'||user.is_admin));
function allowed(user,key){
 if(!user||!Object.hasOwn(labels,key))return false;
 if(isOwner(user))return true;
 return user.extra_permissions==null?user.level==='admin'||user.is_admin===true:user.extra_permissions.includes(key);
}
function requirePermission(...keys){
 return (req,res,next)=>keys.some(key=>allowed(req.user,key))?next():res.status(403).json({error:'You do not have permission to manage this section.'});
}
function validPermissions(value){
 return value===null||Array.isArray(value)&&value.length<=keys.length&&new Set(value).size===value.length&&
  value.every(key=>typeof key==='string'&&Object.hasOwn(labels,key));
}
const canDelegate=user=>Boolean(isOwner(user)||((user?.level==='admin'||user?.is_admin===true)&&allowed(user,'members')));
const delegable=(user,key)=>isOwner(user)||canDelegate(user)&&key!=='fundraisers'&&allowed(user,key);
function sessionAccess(user){
 if(!user)return {};
 return {permissions:keys.filter(key=>allowed(user,key)),owner:isOwner(user),
  ...(canDelegate(user)?{permissionLabels:Object.fromEntries(Object.entries(labels).filter(([key])=>delegable(user,key)))}:{})};
}
// Aliases come from the query, never from a request.
function activeAccountSql(alias=''){
 const p=alias?alias+'.':'';
 return `${p}is_active AND ${p}password_hash IS NOT NULL`;
}

// For writes that include an authorization predicate in the same statement.
function permissionSql(key,alias=''){
 if(!Object.hasOwn(labels,key))throw Error('Unknown permission');
 const p=alias?alias+'.':'';
 const owner=ownerId?`(${p}id=${ownerId} AND ${p}is_admin) OR `:'';
 return `(${owner}COALESCE('${key}'=ANY(${p}extra_permissions),${p}is_admin))`;
}
module.exports={activeAccountSql,canDelegate,delegable,permissionSql,allowed,requirePermission,validPermissions,sessionAccess,isOwner,ownerId};

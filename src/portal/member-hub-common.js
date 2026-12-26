'use strict';
const {httpError:problem}=require('../http-error');
const {allowed}=require('./permissions');
const {withTransaction}=require('../data/transaction');

const UUID=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const UUID_INSENSITIVE=new RegExp(UUID.source,'i');
const PUBLIC_CALENDAR_PATH = '/tmc-events.ics';
const publicCalendarFeed = () => (process.env.TMC_PUBLIC_CALENDAR ?? 'true') === 'true' ? PUBLIC_CALENDAR_PATH : null;

const sharedManagerRoles = ['President', 'Vice President', 'Executive Director'];
const managerRoles = {
 events: [...sharedManagerRoles, 'Events Director'],
 opportunities: [...sharedManagerRoles, 'Volunteer Coordinator'],
 membership: [...sharedManagerRoles, 'Chief Membership Officer', 'Membership Director'],
 engagement: [...sharedManagerRoles, 'Chief Communications Officer', 'Communications Director']
};

function requiredId(value, safeId) {
 const id = safeId(value);
 if (!id) throw problem('Invalid ID.');
 return id;
}

function field(value, label, max, required = false) {
 const text = typeof value === 'string' ? value.trim() : '';
 if ((required && !text) || text.length > max) throw problem(`Enter ${label} of up to ${max} characters.`);
 return text;
}

function choice(value, options, label) {
 if (!options.includes(value)) throw problem(`Choose a valid ${label}.`);
 return value;
}

function amount(value, max, label, min = 1) {
 if (value == null || value === '') return null;
 if (!Number.isInteger(value) || value < min || value > max) throw problem(`Enter ${label} between ${min} and ${max}.`);
 return value;
}

function webUrl(value, label) {
 const text = field(value, label, 2000);
 if (!text) return '';
 const candidate = /^https?:\/\//i.test(text) ? text : text.startsWith('//') ? 'https:' + text : 'https://' + text;
 let url;
 try { url = new URL(candidate); } catch { throw problem(`Enter a valid HTTPS ${label}.`); }
 if (url.protocol !== 'https:' || url.username || url.password || !url.hostname ||
     (!url.hostname.includes('.') && url.hostname !== 'localhost')) throw problem(`Enter a valid HTTPS ${label}.`);
 return url.href;
}

function canManage(user, area) {
 const key=area==='membership'?'members':area==='engagement'?'engagement':'activities';
 return allowed(user,key) || (user.extra_permissions==null && user.gateType === 'leadership' && managerRoles[area].some(role => user.roles?.includes(role)));
}

function requireManager(area) {
 return (req, res, next) => canManage(req.user, area) ? next() : next(problem('You do not have permission to manage this section.', 403));
}

function transaction(pool, user, work, area) {
 return withTransaction(pool, async db => {
  const {rows:[actor]} = await db.query(`SELECT id::text AS "personId", name, is_admin, extra_permissions, roles,
   portal_type AS "gateType" FROM people WHERE id=$1 AND credential_version=$2
   AND is_active AND password_hash IS NOT NULL FOR SHARE`, [user.personId, user.version]);
  if (!actor) throw problem('Please sign in again.', 401);
  actor.level = actor.is_admin ? 'admin' : 'member';
  if (area && !canManage(actor, area)) throw problem('You do not have permission to manage this section.', 403);
  return work(db, actor);
 });
}

function isoDate(value, label) {
 if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value < '1900-01-01') throw problem(`Enter a valid ${label}.`);
 const date = new Date(value + 'T00:00:00Z');
 if (!Number.isFinite(+date) || date.toISOString().slice(0, 10) !== value) throw problem(`Enter a valid ${label}.`);
 return value;
}

const zonedFormatters = new Map();
function zonedInstant(value, zone, occurrence = 'earlier', optional = false) {
 const absent=optional&&(value==null||value==='');
 if (!absent) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value)) throw problem('Enter a local date and time.');
  isoDate(value.slice(0, 10), 'date');
 }
 choice(occurrence, ['earlier', 'later'], 'clock-change occurrence');
 if (typeof zone !== 'string' || zone.length > 80 || !/^[A-Za-z][A-Za-z0-9_+/-]*$/.test(zone)) throw problem('Enter an IANA time zone such as America/New_York.');
 let formatter = zonedFormatters.get(zone);
 if (!formatter) {
  try {
   formatter = new Intl.DateTimeFormat('sv-SE', {timeZone: zone, year:'numeric', month:'2-digit', day:'2-digit', hour:'2-digit', minute:'2-digit', hourCycle:'h23'});
  } catch { throw problem('Enter a valid IANA time zone.'); }
  if (zonedFormatters.size >= 64) zonedFormatters.delete(zonedFormatters.keys().next().value);
  zonedFormatters.set(zone, formatter);
 }
 if(absent)return null;
 const wallTime = instant => formatter.format(instant).replace(' ', 'T');
 const reference = Date.parse(value + 'Z');
 if (!Number.isFinite(reference)) throw problem('Enter a valid local date and time.');
 const offsets = new Set([-86400000, 0, 86400000].map(delta => {
  const sample = reference + delta;
  return Date.parse(wallTime(sample) + 'Z') - sample;
 }));
 const matches = [...offsets].map(offset => reference - offset).filter(candidate => wallTime(candidate) === value).sort((a,b) => a-b);
 if (!matches.length) throw problem('This local time does not exist because of a clock change. Choose another time.');
 return new Date(occurrence === 'later' ? matches.at(-1) : matches[0]);
}

module.exports = {UUID, UUID_INSENSITIVE, problem, requiredId, field, choice, amount, webUrl, canManage, requireManager, transaction, isoDate, zonedInstant,
 publicCalendarFeed, PUBLIC_CALENDAR_PATH, managerRoles};

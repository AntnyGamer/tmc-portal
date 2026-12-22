'use strict';
const {problem, requiredId, publicCalendarFeed, PUBLIC_CALENDAR_PATH} = require('./member-hub-common');
const {listActivities} = require('./member-activities');
const {publicPortalOrigin} = require('../notifications/email-delivery');
const {canRegister}=require('./public-event-registration');
const {END_NOTE,PLACEHOLDER_DURATION_MS}=require('./google-calendar-sync');

function calendarText(value) {
 return String(value ?? '').replaceAll('\\','\\\\').replace(/\r\n?|\n/g,'\\n').replaceAll(';','\\;').replaceAll(',','\\,')
  .replace(/[\u0000-\u0008\u000B-\u001F\u007F]/g,'');
}

function foldLine(line) {
 if (Buffer.byteLength(line) <= 75) return line;
 let result = '', bytes = 0;
 for (const char of line) {
  const length = Buffer.byteLength(char);
  if (bytes + length > 75) {
   result += '\r\n ';
   bytes = 1;
  }
  result += char;
  bytes += length;
 }
 return result;
}

function calendarTime(date) {
 return new Date(date).toISOString().replace(/[-:]|\.\d{3}/g, '');
}

function nextDay(date) {
 return new Date(Date.parse(date + 'T00:00Z') + 86400000).toISOString().slice(0,10);
}

// Keep existing calendar UIDs stable when the public portal hostname changes.
const CALENDAR_UID_HOST = 'tmc-leadership-portal.onrender.com';

function calendarEntry(kind, item, origin) {
 const isEvent = kind === 'event';
 const allDay = !isEvent && !item.due_at && Boolean(item.due_date);
 const start = isEvent ? item.starts_at : item.due_at || item.due_date;
 const end = isEvent ? item.ends_at : allDay ? nextDay(start) : new Date(+new Date(start) + 30 * 60000);
 const date = value => allDay ? value.replaceAll('-', '') : calendarTime(value);
 return {
  title: item.title, start:date(start), end:end == null ? null : date(end),
  placeholderEnd:isEvent && end == null ? calendarTime(+new Date(start) + PLACEHOLDER_DURATION_MS) : null,
  allDay, location:isEvent ? item.location || '' : '',
  url: origin + '/#' + kind + '-' + item.id, uid: 'tmc-' + kind + '-' + item.id + '@' + CALENDAR_UID_HOST,
  updated:calendarTime(item.updated_at), revision:item.revision ?? 0,
  cancelled:Boolean(item.archived_at), reminder:isEvent && !item.archived_at
 };
}

function renderCalendar(entries) {
 const lines = ['BEGIN:VCALENDAR','VERSION:2.0','PRODID:-//The Moral Coalition//Member Portal//EN',
  'CALSCALE:GREGORIAN','X-WR-CALNAME:The Moral Coalition'];
 for (const entry of entries) {
  const {allDay, start, end, revision, uid, title, updated, url, cancelled, reminder, location} = entry;
  const type = allDay ? ';VALUE=DATE' : '';
  lines.push('BEGIN:VEVENT','UID:' + uid,'DTSTAMP:' + updated,'LAST-MODIFIED:' + updated,
   'SEQUENCE:' + revision,'DTSTART' + type + ':' + start);
  if (end) lines.push('DTEND' + type + ':' + end);
  lines.push('SUMMARY:' + calendarText(title));
  if (location) lines.push('LOCATION:' + calendarText(location));
  lines.push('URL:' + url,'STATUS:' + (cancelled ? 'CANCELLED' : 'CONFIRMED'));
  if (reminder) lines.push('BEGIN:VALARM','ACTION:DISPLAY','TRIGGER:-P1D','DESCRIPTION:TMC event tomorrow','END:VALARM');
  lines.push('END:VEVENT');
 }
 lines.push('END:VCALENDAR');
 return lines.map(foldLine).join('\r\n') + '\r\n';
}

function googleUrl(entry, title) {
 const missingEnd = entry.end == null && Boolean(entry.placeholderEnd);
 const url = new URL('https://calendar.google.com/calendar/render');
 url.search = new URLSearchParams({action:'TEMPLATE',text:title,dates:entry.start + '/' + (entry.end || entry.placeholderEnd || entry.start),
  details:missingEnd ? entry.url + '\n\n' + END_NOTE : entry.url,...(entry.location?{location:entry.location}:{})});
 return url.href;
}

function registerCalendar(app, {pool, session, requireMember, safeId}) {
 app.get('/api/hub/calendar/:kind/:id', session, requireMember, async (req, res) => {
  const kind = req.params.kind;
  const id = requiredId(req.params.id, safeId);
  let item;
  if (kind === 'event') {
   [item] = await listActivities(pool, req.user, kind, {focus:id,calendar:true});
  } else if (kind === 'task') {
   const {rows} = await pool.query(`SELECT id::text,title,due_at,to_char(due_date,'YYYY-MM-DD') AS due_date,
    updated_at,progress_version AS revision FROM tasks WHERE id=$1 AND person_id=$2 AND deleted_at IS NULL
    AND (due_at IS NOT NULL OR due_date IS NOT NULL)`, [id,req.user.personId]);
   [item] = rows;
  }
  if (!item) throw problem('This calendar item is unavailable.', 404);
  const entry = calendarEntry(kind, item, publicPortalOrigin());
  if (req.query.format === 'google') {
   if (entry.cancelled) throw problem('This event was cancelled.',404);
   return res.redirect(303, googleUrl(item.published ? entry : {...entry,location:''},
    item.published ? entry.title : kind === 'event' ? 'TMC event' : 'TMC assignment deadline'));
  }
  res.attachment('tmc-' + kind + '.ics').type('text/calendar; charset=utf-8').send(renderCalendar([entry]));
 });
 // This read-only feed intentionally excludes participation, meeting links and private events.
 app.get('/tmc-events.json', async (req,res) => {
  res.set('Cache-Control','no-store');
  if (!publicCalendarFeed()) return res.sendStatus(404);
  const {rows} = await pool.query(`SELECT id::text,title,description,location,mode,event_tag,time_zone,starts_at,ends_at,CASE WHEN octet_length(photo_data)>0 THEN '/tmc-event-photo/'||id||'?v='||revision END AS photo_url,
   ($1::boolean AND COALESCE(registration_deadline,starts_at)>NOW() AND starts_at>NOW()) AS registration_open,
   ($1::boolean AND registration_required) AS registration_required,
   CASE WHEN COALESCE(ends_at,starts_at)<=NOW() THEN recap_description ELSE '' END AS recap_description,
   CASE WHEN COALESCE(ends_at,starts_at)<=NOW() AND recap_description<>'' AND octet_length(recap_photo_data)>0 THEN '/tmc-event-recap-photo/'||id||'?v='||revision END AS recap_photo_url
   FROM hub_activities WHERE kind='event' AND published AND audience='all' AND review_status='approved' AND archived_at IS NULL
   ORDER BY starts_at,id`,[Boolean(canRegister(process.env))]);
  res.set('Access-Control-Allow-Origin','*').json({items:rows});
 });
 app.get('/tmc-event-placeholder.svg', (req,res) => {
  res.set('Cache-Control','public, max-age=86400').type('svg').send('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1000 1000"><rect width="1000" height="1000" fill="#f2eff6"/><g fill="none" stroke="#756984" stroke-width="14" stroke-linecap="round" stroke-linejoin="round"><rect x="300" y="340" width="400" height="320" rx="30"/><path d="M300 425h400M395 305v70M605 305v70"/><path d="M390 500h40m50 0h40m50 0h40M390 570h40m50 0h40m50 0h40"/></g></svg>');
 });
 app.get(['/tmc-event-photo/:id','/tmc-event-recap-photo/:id'], async (req,res) => {
  res.set('Cache-Control','no-store');
  if (!publicCalendarFeed()) return res.sendStatus(404);
  const id=requiredId(req.params.id,safeId);
  const recap=req.path.toLowerCase().startsWith('/tmc-event-recap-photo/');
  const {rows:[item]}=await pool.query(`SELECT CASE WHEN $2 THEN recap_photo_data ELSE photo_data END AS photo_data
   FROM hub_activities WHERE id=$1 AND kind='event' AND published AND audience='all' AND archived_at IS NULL
   AND (NOT $2 OR (COALESCE(ends_at,starts_at)<=NOW() AND recap_description<>''))
   AND octet_length(CASE WHEN $2 THEN recap_photo_data ELSE photo_data END)>0`,[id,recap]);
  if (!item) return res.sendStatus(404);
  res.type('jpeg').send(Buffer.from(item.photo_data,'base64'));
 });
 app.get(PUBLIC_CALENDAR_PATH, async (req, res) => {
  if (!publicCalendarFeed()) return res.sendStatus(404);
  const {rows} = await pool.query(`SELECT id::text,
   CASE WHEN archived_at IS NULL THEN title ELSE 'TMC event removed from public calendar' END AS title,
   starts_at,ends_at,updated_at,archived_at,revision,
   CASE WHEN archived_at IS NULL THEN location ELSE '' END AS location
   FROM hub_activities WHERE kind='event' AND published AND audience='all'
    AND COALESCE(archived_at,ends_at,starts_at)>NOW()-INTERVAL '90 days'
   UNION ALL
   SELECT item_id::text,'TMC event removed from public calendar',starts_at,ends_at,withdrawn_at,withdrawn_at,revision,''::text AS location
    FROM hub_calendar_withdrawals WHERE withdrawn_at>NOW()-INTERVAL '90 days'
   ORDER BY starts_at,id`);
  const origin=rows.length?publicPortalOrigin():null;
  res.set('Cache-Control','public, max-age=300').type('text/calendar; charset=utf-8')
   .send(renderCalendar(rows.map(item => ({...calendarEntry('event', item, origin),reminder:false}))));
 });
}

module.exports = {calendarEntry, renderCalendar, registerCalendar};

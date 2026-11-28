'use strict';
const {problem, requiredId, publicCalendarFeed, PUBLIC_CALENDAR_PATH} = require('./member-hub-common');
const {listActivities} = require('./member-activities');
const {publicPortalOrigin} = require('../notifications/email-delivery');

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
  title: item.title, start:date(start), end:end == null ? null : date(end), allDay, location:isEvent ? item.location || '' : '',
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
   'SEQUENCE:' + revision,'DTSTART' + type + ':' + start,...(end ? ['DTEND' + type + ':' + end] : []),
   'SUMMARY:' + calendarText(title),...(location ? ['LOCATION:' + calendarText(location)] : []),
   'URL:' + url,'STATUS:' + (cancelled ? 'CANCELLED' : 'CONFIRMED'));
  if (reminder) lines.push('BEGIN:VALARM','ACTION:DISPLAY','TRIGGER:-P1D','DESCRIPTION:TMC event tomorrow','END:VALARM');
  lines.push('END:VEVENT');
 }
 lines.push('END:VCALENDAR');
 return lines.map(foldLine).join('\r\n') + '\r\n';
}

function googleUrl(entry, title) {
 const url = new URL('https://calendar.google.com/calendar/render');
 url.search = new URLSearchParams({action:'TEMPLATE',text:title,dates:entry.start + '/' + (entry.end || entry.start),
  details:entry.url,...(entry.location?{location:entry.location}:{})});
 return url.href;
}

function registerCalendar(app, {pool, session, requireMember, safeId}) {
 app.get('/api/hub/calendar/:kind/:id', session, requireMember, async (req, res) => {
  const kind = req.params.kind;
  const id = requiredId(req.params.id, safeId);
  let item;
  if (kind === 'event') {
   [item] = await listActivities(pool, req.user, kind, {focus:id});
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
 app.get(PUBLIC_CALENDAR_PATH, async (req, res) => {
  if (!publicCalendarFeed()) return res.sendStatus(404);
  const {rows} = await pool.query(`SELECT id::text,title,starts_at,ends_at,updated_at,archived_at,revision,location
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

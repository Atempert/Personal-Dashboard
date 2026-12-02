import test from 'node:test';
import assert from 'node:assert/strict';
import { parseIcs, occurrences, toItem, dedupe, zonedToUtc } from '../src/ics.js';

const wrap = (body) => `BEGIN:VCALENDAR\r\nVERSION:2.0\r\n${body}END:VCALENDAR\r\n`;
const iso = (s) => Date.parse(s);

test('timezone conversion handles DST', () => {
  // 9:00 New York local on Jan 15 (EST, UTC-5) and Jul 15 (EDT, UTC-4)
  assert.equal(new Date(zonedToUtc(Date.UTC(2026, 0, 15, 9), 'America/New_York')).toISOString(), '2026-01-15T14:00:00.000Z');
  assert.equal(new Date(zonedToUtc(Date.UTC(2026, 6, 15, 9), 'America/New_York')).toISOString(), '2026-07-15T13:00:00.000Z');
  // Arizona never observes DST
  assert.equal(new Date(zonedToUtc(Date.UTC(2026, 6, 15, 9), 'America/Phoenix')).toISOString(), '2026-07-15T16:00:00.000Z');
});

test('single events: UTC, TZID and all-day', () => {
  const ev = parseIcs(wrap(
    'BEGIN:VEVENT\r\nUID:a\r\nSUMMARY:Dentist\\, Dr. Lee\r\nDTSTART:20260310T150000Z\r\nDTEND:20260310T160000Z\r\nEND:VEVENT\r\n' +
    'BEGIN:VEVENT\r\nUID:b\r\nSUMMARY:Lunch\r\nDTSTART;TZID=America/New_York:20260310T120000\r\nDTEND;TZID=America/New_York:20260310T130000\r\nEND:VEVENT\r\n' +
    'BEGIN:VEVENT\r\nUID:c\r\nSUMMARY:Holiday\r\nDTSTART;VALUE=DATE:20260311\r\nDTEND;VALUE=DATE:20260312\r\nEND:VEVENT\r\n'));
  const occ = occurrences(ev, iso('2026-03-01T00:00:00Z'), iso('2026-04-01T00:00:00Z'));
  const items = occ.map((o) => toItem(o, 'X'));
  assert.equal(items.length, 3);
  assert.equal(items.find((i) => i.title.startsWith('Dentist')).title, 'Dentist, Dr. Lee');
  assert.equal(items.find((i) => i.title === 'Lunch').start, '2026-03-10T16:00:00.000Z'); // EDT after Mar 8
  const hol = items.find((i) => i.title === 'Holiday');
  assert.equal(hol.allDay, true);
  assert.equal(hol.start, '2026-03-11');
  assert.equal(hol.end, '2026-03-12');
});

test('weekly recurrence with BYDAY, EXDATE and a moved occurrence', () => {
  const ev = parseIcs(wrap(
    'BEGIN:VEVENT\r\nUID:w\r\nSUMMARY:Lab meeting\r\nDTSTART;TZID=America/New_York:20260105T100000\r\nDTEND;TZID=America/New_York:20260105T110000\r\n' +
    'RRULE:FREQ=WEEKLY;BYDAY=MO,WE;UNTIL=20260131T235959Z\r\nEXDATE;TZID=America/New_York:20260114T100000\r\nEND:VEVENT\r\n' +
    'BEGIN:VEVENT\r\nUID:w\r\nSUMMARY:Lab meeting (moved)\r\nRECURRENCE-ID;TZID=America/New_York:20260119T100000\r\nDTSTART;TZID=America/New_York:20260119T150000\r\nDTEND;TZID=America/New_York:20260119T160000\r\nEND:VEVENT\r\n'));
  const items = occurrences(ev, iso('2026-01-01T00:00:00Z'), iso('2026-03-01T00:00:00Z')).map((o) => toItem(o, 'X'));
  const starts = items.map((i) => i.start).sort();
  // Mon/Wed Jan 5..28: 5,7,12,(14 excluded),19 moved,21,26,28
  assert.equal(items.length, 7);
  assert.ok(!starts.includes('2026-01-14T15:00:00.000Z'));
  assert.ok(!starts.includes('2026-01-19T15:00:00.000Z')); // original 10:00 slot replaced
  assert.ok(starts.includes('2026-01-19T20:00:00.000Z')); // moved to 15:00 EST
  assert.ok(items.some((i) => i.title === 'Lab meeting (moved)'));
});

test('monthly (last Friday) and yearly and COUNT', () => {
  const ev = parseIcs(wrap(
    'BEGIN:VEVENT\r\nUID:m\r\nSUMMARY:Report due\r\nDTSTART;VALUE=DATE:20260130\r\nRRULE:FREQ=MONTHLY;BYDAY=-1FR\r\nEND:VEVENT\r\n' +
    'BEGIN:VEVENT\r\nUID:y\r\nSUMMARY:Birthday\r\nDTSTART;VALUE=DATE:20200229\r\nRRULE:FREQ=YEARLY\r\nEND:VEVENT\r\n' +
    'BEGIN:VEVENT\r\nUID:c\r\nSUMMARY:Three times\r\nDTSTART:20260101T120000Z\r\nRRULE:FREQ=DAILY;COUNT=3\r\nEND:VEVENT\r\n'));
  const items = occurrences(ev, iso('2026-01-01T00:00:00Z'), iso('2026-04-01T00:00:00Z')).map((o) => toItem(o, 'X'));
  const due = items.filter((i) => i.title === 'Report due').map((i) => i.start).sort();
  assert.deepEqual(due, ['2026-01-30', '2026-02-27', '2026-03-27']);
  assert.equal(items.filter((i) => i.title === 'Birthday').length, 0); // Feb 29 doesn't exist in 2026
  assert.equal(items.filter((i) => i.title === 'Three times').length, 3);
});

test('duplicates across calendars collapse and keep both sources', () => {
  const a = toItem({ title: 'Team  Sync!', location: '', allDay: false, startUtc: iso('2026-03-10T15:00:00Z'), endUtc: iso('2026-03-10T16:00:00Z') }, 'Personal');
  const b = toItem({ title: 'team sync', location: 'Room 4', allDay: false, startUtc: iso('2026-03-10T15:00:00Z'), endUtc: iso('2026-03-10T15:30:00Z') }, 'School');
  const c = toItem({ title: 'team sync', location: '', allDay: false, startUtc: iso('2026-03-11T15:00:00Z'), endUtc: iso('2026-03-11T16:00:00Z') }, 'School');
  const out = dedupe([a, b, c]);
  assert.equal(out.length, 2);
  assert.deepEqual(out[0].sources, ['Personal', 'School']);
  assert.equal(out[0].location, 'Room 4');
});

test('different events at the same time are NOT merged', () => {
  const mk = (title, src) => toItem({ title, location: '', allDay: false, startUtc: iso('2026-03-10T15:00:00Z'), endUtc: iso('2026-03-10T16:00:00Z') }, src);
  const out = dedupe([mk('Gym', 'Personal'), mk('Dinner with Sam', 'Added by Claude'), mk('Café', 'A'), mk('Cafe', 'B')]);
  assert.equal(out.length, 4);
});

const ev = (title, start, src = 'Alex', allDay = false) =>
  toItem({ title, location: '', allDay, startUtc: iso(start), endUtc: iso(start) + 3600000 }, src);

test('flight duplicates collapse, keeping the non-"Flight to" version', () => {
  const out = dedupe([
    ev('Flight to Charlotte (AA 5386)', '2026-12-06T06:00:00Z'),       // Gmail auto copy, 5h off
    ev('✈ MLB→CLT • AA 5386', '2026-12-06T11:00:00Z'),
    ev('Flight to San Francisco (AA 2651)', '2026-12-06T09:30:00Z'),
    ev('✈ CLT→SFO • AA 2651', '2026-12-06T14:30:00Z'),
  ]);
  assert.deepEqual(out.map((o) => o.title), ['✈ MLB→CLT • AA 5386', '✈ CLT→SFO • AA 2651']);
  assert.deepEqual(out[0].alsoListedAs, ['Flight to Charlotte (AA 5386)']);
});

test('flight merge works regardless of input order and with 3 copies', () => {
  const out = dedupe([
    ev('✈ MLB→CLT • AA 5386', '2026-12-06T11:00:00Z'),
    ev('Flight to Charlotte (AA 5386)', '2026-12-06T06:00:00Z'),
    ev('Flight to Charlotte (AA 5386)', '2026-12-06T06:00:00Z', 'Other'),
  ]);
  assert.equal(out.length, 1);
  assert.equal(out[0].title, '✈ MLB→CLT • AA 5386');
  assert.ok(out[0].sources.includes('Other'));
});

test('flight merge does NOT hit different flights, other days, or non-flight titles', () => {
  const out = dedupe([
    ev('Flight to Charlotte (AA 5386)', '2026-12-06T06:00:00Z'),
    ev('Flight to Denver (AA 2651)', '2026-12-06T07:00:00Z'),         // different code
    ev('✈ MLB→CLT • AA 5386', '2026-12-13T11:00:00Z'),               // same code, a week later
    ev('Q4 review 2026 planning', '2026-12-06T15:00:00Z'),            // looks code-ish, not a flight
    ev('Q4 review 2026 planning', '2026-12-06T16:00:00Z'),
  ]);
  assert.equal(out.length, 5);
});

test('if no non-"Flight to" copy exists, one entry is still kept', () => {
  const out = dedupe([
    ev('Flight to Charlotte (AA 5386)', '2026-12-06T06:00:00Z'),
    ev('Flight to CLT (AA 5386)', '2026-12-06T07:00:00Z'),
  ]);
  assert.equal(out.length, 1);
});

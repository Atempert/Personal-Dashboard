import test from 'node:test';
import assert from 'node:assert/strict';
import { pickPlace, placeLabel, activeTrip, digestLocations, formatWeatherLine, scheduledKind, normalizePlace, HOME } from '../src/places.js';

// Shape of Open-Meteo's geocoding response (https://geocoding-api.open-meteo.com/v1/search), best match first.
const SF_RESULTS = [
  { name: 'San Francisco', latitude: 37.77493, longitude: -122.41942, timezone: 'America/Los_Angeles', admin1: 'California', country: 'United States', country_code: 'US' },
  { name: 'San Francisco', latitude: 9.4, longitude: -83.5, timezone: 'America/Costa_Rica', admin1: 'San José', country: 'Costa Rica', country_code: 'CR' },
  { name: 'San Francisco', latitude: -31.4, longitude: -62.1, timezone: 'America/Argentina/Cordoba', admin1: 'Córdoba', country: 'Argentina', country_code: 'AR' },
];

test('place picking: no qualifier takes the best match; state abbreviations and countries narrow it', () => {
  assert.equal(pickPlace(SF_RESULTS, '').country_code, 'US');
  assert.equal(pickPlace(SF_RESULTS, 'CA').admin1, 'California');          // state abbreviation
  assert.equal(pickPlace(SF_RESULTS, 'california').admin1, 'California');
  assert.equal(pickPlace(SF_RESULTS, 'USA').country_code, 'US');
  assert.equal(pickPlace(SF_RESULTS, 'Costa Rica').country_code, 'CR');
  assert.equal(pickPlace(SF_RESULTS, 'Argentina').admin1, 'Córdoba');
  assert.equal(pickPlace(SF_RESULTS, 'TX'), null);                          // asked for Texas: don't silently guess
  assert.equal(pickPlace([], 'CA'), null);
  assert.equal(placeLabel(SF_RESULTS[0]), 'San Francisco, California, US');
  assert.equal(normalizePlace('Kingman, AZ'), normalizePlace('kingman  az'));
});

test('active trip: inclusive dates, latest start wins on overlap, none outside', () => {
  const trips = [
    { id: 1, label: 'San Francisco, California, US', start: '2026-12-06', end: '2026-12-10' },
    { id: 2, label: 'Napa', start: '2026-12-08', end: '2026-12-09' },
  ];
  assert.equal(activeTrip(trips, '2026-12-05'), null);
  assert.equal(activeTrip(trips, '2026-12-06').id, 1);   // first day counts
  assert.equal(activeTrip(trips, '2026-12-08').id, 2);   // overlap: later start wins
  assert.equal(activeTrip(trips, '2026-12-10').id, 1);   // last day counts
  assert.equal(activeTrip(trips, '2026-12-11'), null);
  assert.equal(activeTrip([], '2026-12-06'), null);
});

test('digest locations: home when not travelling, trip only mid-trip, both on travel days', () => {
  const trip = { label: 'San Francisco, California, US', lat: 37.77, lon: -122.42, tz: 'America/Los_Angeles', start: '2026-12-06', end: '2026-12-10' };
  assert.deepEqual(digestLocations(HOME, null, '2026-12-04').map((l) => l.name), ['Melbourne, FL']);
  assert.deepEqual(digestLocations(HOME, trip, '2026-12-06').map((l) => l.name), ['Melbourne, FL', 'San Francisco, California, US']);
  assert.deepEqual(digestLocations(HOME, trip, '2026-12-08').map((l) => l.name), ['San Francisco, California, US']);
  assert.deepEqual(digestLocations(HOME, trip, '2026-12-10').map((l) => l.name), ['Melbourne, FL', 'San Francisco, California, US']);
});

test('weather line formatting', () => {
  const line = formatWeatherLine({
    name: 'San Francisco, California, US',
    current: { temperature_2m: 53.6, weather_code: 2 },
    daily: [{ high: 58.2, low: 48.7, precip: 10 }],
  });
  assert.equal(line, '• **San Francisco, California, US**: ⛅ 54°F now, partly cloudy · today 58°/49° · 10% rain');
  // missing optional fields don't produce "undefined"/"NaN"
  assert.equal(formatWeatherLine({ name: 'X', current: { temperature_2m: 70, weather_code: 0 }, daily: [] }), '• **X**: ☀️ 70°F now, clear');
});

test('scheduled posting stays at 7:00 ET year-round (winter and summer ticks)', () => {
  const tz = 'America/New_York';
  // winter: 7:00 EST = 12:00 UTC
  assert.equal(scheduledKind(new Date('2026-12-04T12:00:00Z'), tz), 'digest');
  assert.equal(scheduledKind(new Date('2026-12-04T11:00:00Z'), tz), null);     // 6:00 EST: the other cron tick must stay quiet
  // summer: 7:00 EDT = 11:00 UTC
  assert.equal(scheduledKind(new Date('2026-07-15T11:00:00Z'), tz), 'digest');
  assert.equal(scheduledKind(new Date('2026-07-15T12:00:00Z'), tz), null);     // 8:00 EDT
  // DST switch days: Mar 8 2026 (spring forward) and Nov 1 2026 (fall back)
  assert.equal(scheduledKind(new Date('2026-03-08T11:00:00Z'), tz), 'digest'); // 7:00 EDT
  assert.equal(scheduledKind(new Date('2026-03-08T12:00:00Z'), tz), null);
  assert.equal(scheduledKind(new Date('2026-11-01T12:00:00Z'), tz), 'digest'); // 7:00 EST
  assert.equal(scheduledKind(new Date('2026-11-01T11:00:00Z'), tz), null);     // 6:00 EST
});

test('weekly review: 9:00 ET on Sundays only, in both seasons; digest wins at 7', () => {
  const tz = 'America/New_York';
  assert.equal(scheduledKind(new Date('2026-12-06T14:00:00Z'), tz), 'review'); // Sun 9:00 EST
  assert.equal(scheduledKind(new Date('2026-12-06T13:00:00Z'), tz), null);     // Sun 8:00 EST
  assert.equal(scheduledKind(new Date('2026-07-12T13:00:00Z'), tz), 'review'); // Sun 9:00 EDT
  assert.equal(scheduledKind(new Date('2026-07-12T14:00:00Z'), tz), null);     // Sun 10:00 EDT
  assert.equal(scheduledKind(new Date('2026-12-08T14:00:00Z'), tz), null);     // Tuesday 9:00: no review
  assert.equal(scheduledKind(new Date('2026-12-06T12:00:00Z'), tz), 'digest'); // Sunday 7:00 still sends the digest
});

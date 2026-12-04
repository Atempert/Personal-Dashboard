// Pure helpers (no I/O) for locations, trips, digest weather text and post timing. Unit-tested in test/places.test.mjs.

export const WEATHER_LOCATIONS = [
  { name: 'Melbourne, FL', lat: 28.0836, lon: -80.6081, tz: 'America/New_York' },
  { name: 'Kingman, AZ', lat: 35.1894, lon: -114.053, tz: 'America/Phoenix' },
  { name: 'Pittsburgh, PA', lat: 40.4406, lon: -79.9959, tz: 'America/New_York' },
];
export const HOME = WEATHER_LOCATIONS[0];

const STATES = {
  AL: 'Alabama', AK: 'Alaska', AZ: 'Arizona', AR: 'Arkansas', CA: 'California', CO: 'Colorado', CT: 'Connecticut',
  DE: 'Delaware', DC: 'District of Columbia', FL: 'Florida', GA: 'Georgia', HI: 'Hawaii', ID: 'Idaho', IL: 'Illinois',
  IN: 'Indiana', IA: 'Iowa', KS: 'Kansas', KY: 'Kentucky', LA: 'Louisiana', ME: 'Maine', MD: 'Maryland',
  MA: 'Massachusetts', MI: 'Michigan', MN: 'Minnesota', MS: 'Mississippi', MO: 'Missouri', MT: 'Montana',
  NE: 'Nebraska', NV: 'Nevada', NH: 'New Hampshire', NJ: 'New Jersey', NM: 'New Mexico', NY: 'New York',
  NC: 'North Carolina', ND: 'North Dakota', OH: 'Ohio', OK: 'Oklahoma', OR: 'Oregon', PA: 'Pennsylvania',
  RI: 'Rhode Island', SC: 'South Carolina', SD: 'South Dakota', TN: 'Tennessee', TX: 'Texas', UT: 'Utah',
  VT: 'Vermont', VA: 'Virginia', WA: 'Washington', WV: 'West Virginia', WI: 'Wisconsin', WY: 'Wyoming',
};

export const normalizePlace = (s) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

export function placeLabel(r) {
  return [r.name, r.admin1, r.country_code].filter(Boolean).join(', ');
}

// Choose among Open-Meteo geocoding results. `qualifier` is the text after the first comma, e.g. "CA", "California", "USA".
export function pickPlace(results, qualifier = '') {
  if (!Array.isArray(results) || !results.length) return null;
  let q = normalizePlace(qualifier);
  if (!q) return results[0];
  if (q === 'usa' || q === 'united states' || q === 'united states of america') q = 'us';
  if (/^[a-z]{2}$/.test(q) && STATES[q.toUpperCase()]) q = normalizePlace(STATES[q.toUpperCase()]);
  return results.find((r) =>
    normalizePlace(r.admin1 || '') === q || normalizePlace(r.country || '') === q || normalizePlace(r.country_code || '') === q) || null;
}

// A trip covers start..end inclusive (YYYY-MM-DD strings compare correctly as text). Latest start wins on overlap.
export function activeTrip(trips, today) {
  return (trips || [])
    .filter((t) => t.start <= today && today <= t.end)
    .sort((a, b) => b.start.localeCompare(a.start))[0] || null;
}

export const tripLocation = (t) => ({ name: t.label || t.place, lat: t.lat, lon: t.lon, tz: t.tz });

// Where to report weather. Normally just where you are. On a trip's first and last day you are in transit,
// so both home and the trip location are shown.
export function digestLocations(home, trip, today) {
  if (!trip) return [home];
  const loc = tripLocation(trip);
  return today === trip.start || today === trip.end ? [home, loc] : [loc];
}

const WX = [
  [[0], '☀️', 'clear'], [[1], '🌤️', 'mostly clear'], [[2], '⛅', 'partly cloudy'], [[3], '☁️', 'overcast'],
  [[45, 48], '🌫️', 'fog'], [[51, 53, 55, 56, 57], '🌦️', 'drizzle'], [[61, 63, 65, 66, 67], '🌧️', 'rain'],
  [[71, 73, 75, 77], '🌨️', 'snow'], [[80, 81, 82], '🌧️', 'showers'], [[85, 86], '🌨️', 'snow showers'],
  [[95, 96, 99], '⛈️', 'thunderstorm'],
];
export function describeCode(code) {
  const m = WX.find(([codes]) => codes.includes(code));
  return m ? { icon: m[1], text: m[2] } : { icon: '❔', text: 'unknown' };
}

// item: { name, current: {temperature_2m, weather_code}, daily: [{high, low, precip}, ...] }
export function formatWeatherLine(item) {
  const now = describeCode(item.current?.weather_code);
  const today = item.daily?.[0] || {};
  const bits = [`${now.icon} ${Math.round(item.current.temperature_2m)}°F now, ${now.text}`];
  if (today.high != null) bits.push(`today ${Math.round(today.high)}°/${Math.round(today.low)}°`);
  if (today.precip != null) bits.push(`${today.precip}% rain`);
  return `• **${item.name}**: ${bits.join(' · ')}`;
}

// What should a cron tick at `now` post? The cron fires at both the EST and EDT UTC hours; only the tick where the
// local clock reads the target hour posts, so the post stays at 7:00 (digest) / 9:00 Sunday (review) all year.
export function scheduledKind(now, tz) {
  const parts = {};
  for (const p of new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', hour: '2-digit', weekday: 'short' }).formatToParts(now)) {
    parts[p.type] = p.value;
  }
  const hour = Number(parts.hour) % 24;
  if (hour === 7) return 'digest';
  if (parts.weekday === 'Sun' && hour === 9) return 'review';
  return null;
}

/**
 * Where a member is and what the weather is like there, so the AI playlists can suit the place: a week in Puerto Rico
 * gets sunny, sea and island songs; a snowy day at home gets cosy ones.
 *
 * The place comes free with every request (Cloudflare's `request.cf`, from the IP address; no permission prompt, no
 * app change). Only the position rounded to 0.1 degree (about 11 km) and the place name are stored, and only that
 * rounded position goes to the weather service (Open-Meteo, no key). It is as good as IP geolocation: roaming data or a
 * VPN can put someone in the wrong city, which is why "away" needs a clear distance from home.
 */

const HOUR = 3600 * 1000;
const DAY = 24 * HOUR;
/** The place is looked at most this often. */
const SEEN_EVERY = HOUR;
/** Farther than this from home counts as travelling (IP positions can be off by a city or two). */
export const AWAY_KM = 250;
/** After this long in one new place, that place becomes home. */
const HOME_MOVES_AFTER = 14 * DAY;
const WEATHER_TTL = 2 * HOUR;
/** A place not seen for this long is not used (the member has not opened the app). */
const STALE = 7 * DAY;

/** The location fields of `request.cf` that are used. */
export interface Cf {
  latitude?: string | number;
  longitude?: string | number;
  city?: string;
  region?: string;
  country?: string;
  timezone?: string;
}

export interface Weather {
  /** Now. */
  temp: number;
  code: number;
  night: boolean;
  /** Today's forecast. */
  high: number;
  low: number;
  dayCode: number;
}

interface PlaceRow {
  uid: string; lat: number; lon: number; place: string; tz: string; seen_at: number;
  home_lat: number; home_lon: number; away_since: number; wx: string; wx_at: number; ctx_key: string;
}

export function distanceKm(aLat: number, aLon: number, bLat: number, bLon: number): number {
  const rad = Math.PI / 180;
  const dLat = (bLat - aLat) * rad;
  const dLon = (bLon - aLon) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(aLat * rad) * Math.cos(bLat * rad) * Math.sin(dLon / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.min(1, Math.sqrt(h)));
}

const round1 = (n: number) => Math.round(n * 10) / 10;

/** "San Juan, Puerto Rico"; the region is added when it adds something ("Boston, Massachusetts, United States"). */
export function placeName(cf: Cf): string {
  let country = cf.country ?? "";
  try {
    if (country) country = new Intl.DisplayNames(["en"], { type: "region" }).of(country) ?? country;
  } catch { /* unknown code: keep it as is */ }
  const parts: string[] = [];
  for (const p of [cf.city, cf.region, country]) {
    const s = (p ?? "").trim();
    if (s && !parts.some((x) => x.toLowerCase() === s.toLowerCase() || x.toLowerCase().includes(s.toLowerCase()))) parts.push(s);
  }
  return parts.join(", ").slice(0, 80);
}

/** WMO weather codes (Open-Meteo) in plain words. */
export function describeWeather(code: number): string {
  if (code === 0) return "clear and sunny";
  if (code === 1) return "mostly sunny";
  if (code === 2) return "partly cloudy";
  if (code === 3) return "overcast";
  if (code === 45 || code === 48) return "foggy";
  if (code >= 51 && code <= 57) return "drizzly";
  if (code >= 61 && code <= 67) return "rainy";
  if (code >= 71 && code <= 77) return "snowy";
  if (code >= 80 && code <= 82) return "rain showers";
  if (code === 85 || code === 86) return "snow showers";
  if (code >= 95) return "stormy";
  return "mixed";
}

const f = (c: number) => Math.round((c * 9) / 5 + 32);
const temp = (c: number) => `${Math.round(c)}°C (${f(Math.round(c))}°F)`;

function season(lat: number, month: number): string {
  const north = ["winter", "winter", "spring", "spring", "spring", "summer", "summer", "summer", "autumn", "autumn", "autumn", "winter"][month]!;
  if (lat >= 0) return north;
  return { winter: "summer", summer: "winter", spring: "autumn", autumn: "spring" }[north]!;
}

export interface SituationInput {
  place: string;
  lat: number;
  away: boolean;
  /** How far from home, when away. */
  km: number;
  tz: string;
  now: number;
  weather: Weather | null;
  /** "now" for a playlist made on the spot; "day" for the nightly mixes (built at night, listened to during the day). */
  when: "now" | "day";
}

/** The paragraph that goes into the AI prompt. */
export function situation(s: SituationInput): string {
  let month: number;
  let monthName: string;
  try {
    const d = new Date(s.now);
    monthName = new Intl.DateTimeFormat("en", { month: "long", timeZone: s.tz || undefined }).format(d);
    month = Number(new Intl.DateTimeFormat("en", { month: "numeric", timeZone: s.tz || undefined }).format(d)) - 1;
  } catch {
    const d = new Date(s.now);
    monthName = d.toLocaleString("en", { month: "long" });
    month = d.getMonth();
  }
  const w = s.weather;
  let wx = "";
  if (w) {
    wx = s.when === "now"
      ? ` Weather right now: ${temp(w.temp)}, ${describeWeather(w.code)}${w.night ? ", after dark" : ""}.`
      : ` Today's forecast: high ${temp(w.high)}, low ${temp(w.low)}, ${describeWeather(w.dayCode)}.`;
  }
  const when = `It is ${monthName} (${season(s.lat, month)} there).`;
  if (!s.away) {
    return w ? `Weather where the listener lives: ${wx.trim()} ${when} Let it colour the mood lightly (cosy on a cold or rainy day, brighter on a warm sunny one) without changing their usual taste.` : "";
  }
  return (
    `The listener is travelling: they are in ${s.place}, about ${Math.round(s.km)} km from home.${wx} ${when} ` +
    "Make the playlist feel like this place and moment: for somewhere warm, sunny or by the sea, favour songs about sun, sea, beach, islands, summer and warm days and an easy, happy, rhythmic feel; " +
    "for cold or snowy weather favour cosy, wintry songs; for rain, mellow ones. If the candidates include music from or about this region or its language, include a good share of it. " +
    "The listener's taste still comes first, and a specific request above wins."
  );
}

/** Today's weather at a position (rounded by the caller). Null when the service does not answer. */
export async function fetchWeather(lat: number, lon: number): Promise<Weather | null> {
  try {
    const url = `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}&current=temperature_2m,weather_code,is_day` +
      "&daily=weather_code,temperature_2m_max,temperature_2m_min&forecast_days=1&timezone=auto";
    const res = await fetch(url, { signal: AbortSignal.timeout(3000) });
    if (!res.ok) return null;
    const j = (await res.json()) as {
      current?: { temperature_2m?: number; weather_code?: number; is_day?: number };
      daily?: { weather_code?: number[]; temperature_2m_max?: number[]; temperature_2m_min?: number[] };
    };
    const c = j.current;
    const d = j.daily;
    if (typeof c?.temperature_2m !== "number" || typeof c.weather_code !== "number") return null;
    return {
      temp: c.temperature_2m, code: c.weather_code, night: c.is_day === 0,
      high: d?.temperature_2m_max?.[0] ?? c.temperature_2m, low: d?.temperature_2m_min?.[0] ?? c.temperature_2m,
      dayCode: d?.weather_code?.[0] ?? c.weather_code,
    };
  } catch {
    return null;
  }
}

/**
 * Remembers where the caller is (at most once an hour). Returns true when the place the nightly mixes were built for
 * is no longer where the caller is (they left home, came back, or went somewhere else), so the mixes want a rebuild.
 */
export async function noteLocation(db: D1Database, uid: string, cf: Cf | undefined, now = Date.now()): Promise<boolean> {
  const lat = Number(cf?.latitude);
  const lon = Number(cf?.longitude);
  if (!cf || cf.latitude === undefined || cf.longitude === undefined || !Number.isFinite(lat) || !Number.isFinite(lon)) return false;
  const [la, lo] = [round1(lat), round1(lon)];
  const place = placeName(cf) || `${la}, ${lo}`;
  const tz = (cf.timezone ?? "").slice(0, 60);
  const row = await db.prepare("SELECT * FROM member_places WHERE uid = ?").bind(uid).first<PlaceRow>();
  if (!row) {
    await db.prepare("INSERT OR IGNORE INTO member_places (uid, lat, lon, place, tz, seen_at, home_lat, home_lon) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
      .bind(uid, la, lo, place, tz, now, la, lo).run();
    return false;
  }
  if (now - row.seen_at < SEEN_EVERY) return false;

  let [homeLat, homeLon, awaySince] = [row.home_lat, row.home_lon, row.away_since];
  if (distanceKm(la, lo, homeLat, homeLon) > AWAY_KM) {
    awaySince = awaySince || now;
    if (now - awaySince >= HOME_MOVES_AFTER) [homeLat, homeLon, awaySince] = [la, lo, 0]; // they live here now
  } else {
    awaySince = 0;
  }
  const moved = distanceKm(la, lo, row.lat, row.lon) > 25;
  await db.prepare(
    "UPDATE member_places SET lat = ?, lon = ?, place = ?, tz = ?, seen_at = ?, home_lat = ?, home_lon = ?, away_since = ?, wx_at = CASE WHEN ? THEN 0 ELSE wx_at END WHERE uid = ?",
  ).bind(la, lo, place, tz, now, homeLat, homeLon, awaySince, moved ? 1 : 0, uid).run();
  return (awaySince ? place : "") !== row.ctx_key;
}

/** What to tell the AI about where the member is; empty when nothing is known. `key` names the place the text is for. */
export async function situationFor(db: D1Database, uid: string, when: "now" | "day", now = Date.now()): Promise<{ text: string; key: string }> {
  const row = await db.prepare("SELECT * FROM member_places WHERE uid = ?").bind(uid).first<PlaceRow>();
  if (!row || now - row.seen_at > STALE) return { text: "", key: "" };
  let weather: Weather | null = null;
  try {
    if (row.wx && now - row.wx_at < WEATHER_TTL) weather = JSON.parse(row.wx) as Weather;
  } catch { /* refetch */ }
  if (!weather) {
    weather = await fetchWeather(row.lat, row.lon);
    if (weather) await db.prepare("UPDATE member_places SET wx = ?, wx_at = ? WHERE uid = ?").bind(JSON.stringify(weather), now, uid).run();
  }
  const away = row.away_since > 0;
  const text = situation({
    place: row.place, lat: row.lat, away, km: distanceKm(row.lat, row.lon, row.home_lat, row.home_lon), tz: row.tz, now, weather, when,
  });
  return { text, key: away ? row.place : "" };
}

/** Marks the place the nightly mixes were just built for. */
export async function markMixesBuilt(db: D1Database, uid: string, key: string): Promise<void> {
  await db.prepare("UPDATE member_places SET ctx_key = ? WHERE uid = ?").bind(key, uid).run();
}

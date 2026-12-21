/// <reference types="node" />
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import { describeWeather, distanceKm, markMixesBuilt, noteLocation, placeName, situation, situationFor } from "./place";

function database() {
  const sql = new DatabaseSync(":memory:");
  const dir = join(process.cwd(), "migrations");
  for (const f of readdirSync(dir).filter((x) => x.endsWith(".sql")).sort()) sql.exec(readFileSync(join(dir, f), "utf8"));
  const prepare = (query: string) => {
    let args: SQLInputValue[] = [];
    const stmt = {
      bind: (...a: SQLInputValue[]) => ((args = a), stmt),
      all: async () => ({ results: sql.prepare(query).all(...args) as unknown[] }),
      first: async () => (sql.prepare(query).get(...args) as unknown) ?? null,
      run: async () => ({ meta: { changes: Number(sql.prepare(query).run(...args).changes) } }),
    };
    return stmt;
  };
  return { sql, db: { prepare } as unknown as D1Database };
}

const BOSTON = { latitude: "42.36", longitude: "-71.06", city: "Boston", region: "Massachusetts", country: "US", timezone: "America/New_York" };
const SAN_JUAN = { latitude: "18.47", longitude: "-66.12", city: "San Juan", region: "San Juan", country: "PR", timezone: "America/Puerto_Rico" };
const DAY = 24 * 3600 * 1000;
const T0 = Date.UTC(2026, 11, 20, 15);

afterEach(() => vi.unstubAllGlobals());

describe("helpers", () => {
  it("measures distance", () => {
    expect(distanceKm(42.4, -71.1, 18.5, -66.1)).toBeGreaterThan(2500);
    expect(distanceKm(42.4, -71.1, 42.4, -71.1)).toBe(0);
  });
  it("names a place once", () => {
    expect(placeName(SAN_JUAN)).toBe("San Juan, Puerto Rico");
    expect(placeName(BOSTON)).toBe("Boston, Massachusetts, United States");
    expect(placeName({})).toBe("");
  });
  it("describes weather codes", () => {
    expect(describeWeather(0)).toBe("clear and sunny");
    expect(describeWeather(73)).toBe("snowy");
    expect(describeWeather(95)).toBe("stormy");
  });
});

describe("situation", () => {
  const weather = { temp: 30, code: 1, night: false, high: 31, low: 24, dayCode: 1 };
  it("tells the AI about a trip", () => {
    const text = situation({ place: "San Juan, Puerto Rico", lat: 18.5, away: true, km: 2900, tz: "America/Puerto_Rico", now: T0, weather, when: "now" });
    expect(text).toContain("travelling");
    expect(text).toContain("San Juan, Puerto Rico");
    expect(text).toContain("30°C (86°F), mostly sunny");
    expect(text).toContain("December (winter there)");
    expect(text).toMatch(/sea, beach/);
  });
  it("uses the day's forecast for the nightly mixes and flips the season in the south", () => {
    const text = situation({ place: "Lima, Peru", lat: -12, away: true, km: 5000, tz: "America/Lima", now: T0, weather, when: "day" });
    expect(text).toContain("Today's forecast: high 31°C (88°F), low 24°C (75°F)");
    expect(text).toContain("(summer there)");
  });
  it("is light at home, and empty without weather", () => {
    const home = situation({ place: "Boston", lat: 42, away: false, km: 0, tz: "", now: T0, weather, when: "now" });
    expect(home).toContain("lightly");
    expect(home).not.toContain("travelling");
    expect(situation({ place: "Boston", lat: 42, away: false, km: 0, tz: "", now: T0, weather: null, when: "now" })).toBe("");
  });
});

describe("noteLocation", () => {
  it("treats the first place as home", async () => {
    const { db, sql } = database();
    expect(await noteLocation(db, "u1", BOSTON, T0)).toBe(false);
    const r = sql.prepare("SELECT * FROM member_places WHERE uid = 'u1'").get() as { home_lat: number; away_since: number };
    expect(r.home_lat).toBe(42.4);
    expect(r.away_since).toBe(0);
  });

  it("ignores requests without a position, and looks at most once an hour", async () => {
    const { db, sql } = database();
    expect(await noteLocation(db, "u1", undefined, T0)).toBe(false);
    expect(await noteLocation(db, "u1", {}, T0)).toBe(false);
    await noteLocation(db, "u1", BOSTON, T0);
    expect(await noteLocation(db, "u1", SAN_JUAN, T0 + 1000)).toBe(false); // too soon
    expect((sql.prepare("SELECT place FROM member_places").get() as { place: string }).place).toContain("Boston");
  });

  it("notices a trip, then the way back, and asks for the mixes to be rebuilt each time", async () => {
    const { db } = database();
    await noteLocation(db, "u1", BOSTON, T0);
    expect(await noteLocation(db, "u1", SAN_JUAN, T0 + 2 * 3600000)).toBe(true); // left home
    await markMixesBuilt(db, "u1", "San Juan, Puerto Rico");
    expect(await noteLocation(db, "u1", SAN_JUAN, T0 + 5 * 3600000)).toBe(false); // already built for here
    expect(await noteLocation(db, "u1", BOSTON, T0 + 5 * DAY)).toBe(true); // back home
    await markMixesBuilt(db, "u1", "");
    expect(await noteLocation(db, "u1", BOSTON, T0 + 6 * DAY)).toBe(false);
  });

  it("makes a new place home after two weeks, and a nearby city is not a trip", async () => {
    const { db } = database();
    await noteLocation(db, "u1", BOSTON, T0);
    await noteLocation(db, "u1", { ...BOSTON, latitude: "42.37", longitude: "-71.20", city: "Cambridge" }, T0 + 2 * 3600000);
    expect((await situationFor(db, "u1", "now", T0 + 3 * 3600000)).key).toBe("");
    await noteLocation(db, "u1", SAN_JUAN, T0 + DAY);
    vi.stubGlobal("fetch", async () => new Response("{}", { status: 500 }));
    expect((await situationFor(db, "u1", "now", T0 + DAY + 1000)).key).toBe("San Juan, Puerto Rico");
    await noteLocation(db, "u1", SAN_JUAN, T0 + 16 * DAY);
    expect((await situationFor(db, "u1", "now", T0 + 16 * DAY + 1000)).key).toBe(""); // it is home now
  });
});

describe("situationFor", () => {
  it("is empty for someone never seen, or not seen for a week", async () => {
    const { db } = database();
    expect(await situationFor(db, "nobody", "now", T0)).toEqual({ text: "", key: "" });
    await noteLocation(db, "u1", SAN_JUAN, T0);
    expect((await situationFor(db, "u1", "now", T0 + 8 * DAY)).text).toBe("");
  });

  it("fetches the weather once and reuses it for two hours", async () => {
    const { db } = database();
    await noteLocation(db, "u1", BOSTON, T0);
    await noteLocation(db, "u1", SAN_JUAN, T0 + 2 * 3600000);
    const fetchMock = vi.fn(async (_url: string) => new Response(JSON.stringify({
      current: { temperature_2m: 29.6, weather_code: 0, is_day: 1 },
      daily: { weather_code: [1], temperature_2m_max: [31], temperature_2m_min: [25] },
    })));
    vi.stubGlobal("fetch", fetchMock);
    const a = await situationFor(db, "u1", "now", T0 + 3 * 3600000);
    expect(a.key).toBe("San Juan, Puerto Rico");
    expect(a.text).toContain("30°C (86°F), clear and sunny");
    expect(String(fetchMock.mock.calls[0]![0])).toContain("latitude=18.5&longitude=-66.1");
    const b = await situationFor(db, "u1", "day", T0 + 4 * 3600000);
    expect(b.text).toContain("Today's forecast: high 31°C");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("still works when the weather service is down", async () => {
    const { db } = database();
    await noteLocation(db, "u1", BOSTON, T0);
    await noteLocation(db, "u1", SAN_JUAN, T0 + 2 * 3600000);
    vi.stubGlobal("fetch", async () => { throw new Error("offline"); });
    const r = await situationFor(db, "u1", "now", T0 + 3 * 3600000);
    expect(r.text).toContain("travelling");
    expect(r.text).not.toContain("°C");
  });
});

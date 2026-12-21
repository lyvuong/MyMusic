-- Where each member was last seen (from the request's Cloudflare location, rounded to about 11 km) and what the weather
-- was there, so the AI playlists can suit the place (a trip to the coast gets beach songs). Only the rounded position
-- and the place name are kept, never anything more precise.
--  * home_*: where the member usually is. It moves to a new place only after 14 days there; until then the member is "away".
--  * ctx_key: the place the nightly mixes were last built for ('' = home), so a change of place rebuilds them.
CREATE TABLE member_places (
  uid        TEXT PRIMARY KEY,
  lat        REAL NOT NULL,
  lon        REAL NOT NULL,
  place      TEXT NOT NULL,
  tz         TEXT NOT NULL DEFAULT '',
  seen_at    INTEGER NOT NULL,
  home_lat   REAL NOT NULL,
  home_lon   REAL NOT NULL,
  away_since INTEGER NOT NULL DEFAULT 0,
  wx         TEXT NOT NULL DEFAULT '',
  wx_at      INTEGER NOT NULL DEFAULT 0,
  ctx_key    TEXT NOT NULL DEFAULT ''
);

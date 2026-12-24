-- The public copy of everything. The chain holds the fingerprints and the weights.
CREATE TABLE rounds (
  id TEXT PRIMARY KEY,
  state TEXT NOT NULL,
  opens TEXT,
  closes TEXT,
  summary TEXT NOT NULL,
  doc TEXT NOT NULL,
  updated TEXT NOT NULL
);

CREATE TABLE files (
  round TEXT NOT NULL,
  hotkey TEXT NOT NULL,
  nonce TEXT NOT NULL,
  received TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  signature TEXT NOT NULL,
  body TEXT NOT NULL, -- base64: D1 turns raw bytes into a list of numbers, which costs too much time
  PRIMARY KEY (round, hotkey)
);

CREATE TABLE promises (
  round TEXT NOT NULL,
  buoy TEXT NOT NULL,
  km INTEGER NOT NULL,
  state TEXT NOT NULL,
  promised REAL,
  crossed REAL,
  lat REAL NOT NULL,
  lon REAL NOT NULL,
  PRIMARY KEY (round, buoy, km)
);

CREATE TABLE hotkeys (
  hotkey TEXT PRIMARY KEY,
  uid INTEGER NOT NULL
);

CREATE TABLE incidents (
  id TEXT PRIMARY KEY,
  created TEXT NOT NULL,
  asked TEXT NOT NULL,
  open INTEGER NOT NULL DEFAULT 1,
  visitor TEXT NOT NULL,
  example INTEGER NOT NULL,
  zone TEXT NOT NULL,
  sightings TEXT NOT NULL,
  place TEXT NOT NULL,
  answers TEXT NOT NULL DEFAULT '[]',
  plan TEXT,
  clock TEXT -- only the saved example has one: the time at which it stands still
);
CREATE INDEX incidents_open ON incidents (open) WHERE open = 1;
CREATE INDEX incidents_created ON incidents (created);

-- question = how many sightings the incident had when the miners were asked
CREATE TABLE forecasts (
  incident TEXT NOT NULL,
  question INTEGER NOT NULL,
  hotkey TEXT NOT NULL,
  received TEXT NOT NULL,
  paths TEXT NOT NULL,
  PRIMARY KEY (incident, question, hotkey)
);

-- single values: the miners' ranking, the subnet's status, when the validator was last seen, today's salt
CREATE TABLE kept (
  name TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

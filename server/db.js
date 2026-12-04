// SQLite data layer. All SQL lives in server/ so the backing store can be
// swapped (e.g. Postgres) later without touching the React app.
import Database from 'better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';
import { PROCESS_TAG_NAMES, STAFFING_EVENTS, EARLIER_FIELDS } from '../src/lib/process.js';

const dbPath = process.env.DATABASE_PATH || path.resolve('server/data/kit.db');
fs.mkdirSync(path.dirname(dbPath), { recursive: true });

export const db = new Database(dbPath);
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

// has_word(text, term) in SQL: is the term in the text as whole words, anywhere in it and in any case? Punctuation breaks words,
// so CIA is in "CIA Directorate" and "a@cia.gov" but not "Patricia" or "Artificial". A term of several words matches as a phrase.
let word = { term: null, regex: null }; // SQLite calls this once per row, usually with one term
db.function('has_word', { deterministic: true }, (text, term) => {
  const t = String(term ?? '').trim();
  if (text == null || !t) return 0;
  if (word.term !== t) {
    const body = t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+');
    word = { term: t, regex: new RegExp(`(?<![\\p{L}\\p{N}])${body}(?![\\p{L}\\p{N}])`, 'iu') };
  }
  return word.regex.test(String(text)) ? 1 : 0;
});

// While the sample data is hidden, temporary views stand in for the tables (see server/sample/registry.js), and views
// can't be written to. So every write names the real table: "UPDATE tickets" runs as "UPDATE main.tickets".
const WRITE = /^(\s*(?:INSERT(?:\s+OR\s+\w+)?\s+INTO|REPLACE\s+INTO|UPDATE(?:\s+OR\s+\w+)?|DELETE\s+FROM)\s+)("?)(\w+)\2(?![\w.])/i;
const prepare = db.prepare.bind(db);
db.prepare = (sql) => prepare(sql.replace(WRITE, (m, verb, q, name) => `${verb}main.${q}${name}${q}`));

export const TEAMS = ['BD', 'Operations', 'Technical Solutioning', 'Marketing', 'Admin', 'Google', 'Proposal Mgmt', 'Finance', 'Exec Ldr'];

export const DEFAULT_SETTINGS = {
  // GSA FY2027 standard CONUS rate (overwritten by the GSA file on import).
  // The POV mileage rate is set per calendar year; verify the 2027 rate.
  gsa_fiscal_year: '2027',
  conus_lodging: '113',
  conus_mie: '68',
  pov_mileage_rate: '0.725',
};

db.exec(`
CREATE TABLE IF NOT EXISTS teams (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  checkin_dow INTEGER NOT NULL DEFAULT 1 -- 0=Sun ... 6=Sat
);

CREATE TABLE IF NOT EXISTS approved_accounts (
  email TEXT PRIMARY KEY COLLATE NOCASE,
  role TEXT NOT NULL DEFAULT 'member',
  added_by INTEGER,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY,
  first_name TEXT NOT NULL,
  last_name TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE COLLATE NOCASE,
  phone TEXT,
  phone_digits TEXT UNIQUE,
  username TEXT NOT NULL UNIQUE COLLATE NOCASE,
  title TEXT,
  team_id INTEGER REFERENCES teams(id),
  role TEXT NOT NULL DEFAULT 'member',
  password_hash TEXT NOT NULL,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT
);

CREATE TABLE IF NOT EXISTS gsa_rates (
  id INTEGER PRIMARY KEY,
  fiscal_year INTEGER NOT NULL,
  state TEXT NOT NULL,
  destination TEXT NOT NULL,
  county TEXT,
  season_begin TEXT, -- MM-DD
  season_end TEXT,   -- MM-DD
  lodging REAL NOT NULL,
  mie REAL NOT NULL
);
CREATE INDEX IF NOT EXISTS gsa_rates_lookup ON gsa_rates(fiscal_year, state, destination);

CREATE TABLE IF NOT EXISTS gsa_cache (
  key TEXT PRIMARY KEY,
  json TEXT NOT NULL,
  fetched_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS trips (
  id INTEGER PRIMARY KEY,
  traveler_id INTEGER NOT NULL REFERENCES users(id),
  purposes TEXT NOT NULL DEFAULT '[]',
  location_from TEXT NOT NULL DEFAULT '{}',
  location_to TEXT NOT NULL DEFAULT '{}',
  details TEXT,
  date_from TEXT NOT NULL,
  date_to TEXT NOT NULL,
  quarter TEXT NOT NULL,
  airfare TEXT NOT NULL DEFAULT '{}',
  train REAL,
  pov TEXT NOT NULL DEFAULT '{}',
  car TEXT NOT NULL DEFAULT '{}',
  lodging TEXT NOT NULL DEFAULT '[]',
  mie TEXT NOT NULL DEFAULT '{}',
  total_estimate REAL,
  created_by INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- A ticket is the larger assignment / opportunity. Priority cards are the
-- weekly steps taken against it.
CREATE TABLE IF NOT EXISTS tickets (
  id INTEGER PRIMARY KEY,
  opportunity_title TEXT NOT NULL,
  organization TEXT,
  pipeline_status TEXT,
  value REAL,
  created_by INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS priority_cards (
  id INTEGER PRIMARY KEY,
  ticket_id INTEGER NOT NULL REFERENCES tickets(id),
  team_id INTEGER NOT NULL REFERENCES teams(id),
  week_start TEXT NOT NULL, -- YYYY-MM-DD, the team's check-in date
  title TEXT,
  due_date TEXT,
  checklist TEXT NOT NULL DEFAULT '[]',
  notes TEXT,
  is_planned INTEGER NOT NULL DEFAULT 1, -- 0 = new work added after check-in
  completed INTEGER NOT NULL DEFAULT 0,
  created_by INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS cards_week ON priority_cards(team_id, week_start);

CREATE TABLE IF NOT EXISTS card_assignees (
  card_id INTEGER NOT NULL REFERENCES priority_cards(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id),
  position INTEGER NOT NULL DEFAULT 0, -- 0 = top priority (left-most)
  PRIMARY KEY (card_id, user_id)
);

-- Each note on a priority card is its own entry.
CREATE TABLE IF NOT EXISTS card_notes (
  id INTEGER PRIMARY KEY,
  card_id INTEGER NOT NULL REFERENCES priority_cards(id) ON DELETE CASCADE,
  body TEXT NOT NULL,
  author_id INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT
);
CREATE INDEX IF NOT EXISTS card_notes_card ON card_notes(card_id);

-- Questions and comments on a master ticket, optionally about one priority card.
-- Replies point at their thread with parent_id.
CREATE TABLE IF NOT EXISTS ticket_comments (
  id INTEGER PRIMARY KEY,
  ticket_id INTEGER NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
  card_id INTEGER REFERENCES priority_cards(id) ON DELETE SET NULL,
  parent_id INTEGER REFERENCES ticket_comments(id) ON DELETE CASCADE,
  kind TEXT NOT NULL DEFAULT 'comment', -- question | comment | reply
  body TEXT NOT NULL,
  author_id INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS ticket_comments_ticket ON ticket_comments(ticket_id);

-- A team's planning for a week is open until someone closes it. While closed,
-- new cards are work tickets (is_planned = 0) instead of priorities.
CREATE TABLE IF NOT EXISTS week_planning (
  team_id INTEGER NOT NULL REFERENCES teams(id),
  week_start TEXT NOT NULL,
  closed_at TEXT NOT NULL DEFAULT (datetime('now')),
  closed_by INTEGER REFERENCES users(id),
  PRIMARY KEY (team_id, week_start)
);

-- Additional work: actions someone took while their team's planning for the week
-- was closed (notes, documents, questions, comments, replies, finished tasks...).
CREATE TABLE IF NOT EXISTS work_log (
  id INTEGER PRIMARY KEY,
  team_id INTEGER NOT NULL REFERENCES teams(id),
  week_start TEXT NOT NULL,
  user_id INTEGER NOT NULL REFERENCES users(id),
  kind TEXT NOT NULL, -- note | file | question | comment | reply | task | completed | ticket | step
  ticket_id INTEGER REFERENCES tickets(id) ON DELETE CASCADE,
  card_id INTEGER REFERENCES priority_cards(id) ON DELETE SET NULL,
  ref_id INTEGER, -- the note, file or comment the action created
  summary TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS work_log_week ON work_log(team_id, week_start);

-- Documents uploaded to a master ticket. Files live in server/data/uploads.
CREATE TABLE IF NOT EXISTS ticket_files (
  id INTEGER PRIMARY KEY,
  ticket_id INTEGER NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
  original_name TEXT NOT NULL,
  stored_name TEXT NOT NULL,
  mime_type TEXT,
  size INTEGER,
  uploaded_by INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
`);

db.exec(`
-- Conferences, industry days, and other events people may attend.
CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  date_from TEXT NOT NULL,
  date_to TEXT NOT NULL,
  description TEXT,
  goal TEXT,          -- goal or benefit of attending
  fee REAL,
  website TEXT,
  poc_name TEXT,
  poc_phone TEXT,
  address TEXT,       -- street address
  location TEXT NOT NULL DEFAULT '{}', -- { intl, city, state, country }, used for travel estimates
  created_by INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT
);
-- Requests for marketing support at an event. Marketing turns each into a work ticket.
CREATE TABLE IF NOT EXISTS event_support_requests (
  id INTEGER PRIMARY KEY,
  event_id INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  details TEXT NOT NULL,
  requested_by INTEGER REFERENCES users(id),
  status TEXT NOT NULL DEFAULT 'open', -- open | accepted
  ticket_id INTEGER REFERENCES tickets(id) ON DELETE SET NULL,
  accepted_by INTEGER REFERENCES users(id),
  accepted_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS event_attendees (
  event_id INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (event_id, user_id)
);
`);

db.exec(`
-- CRM: people we know, where they work, and how well we know them.
CREATE TABLE IF NOT EXISTS contacts (
  id INTEGER PRIMARY KEY,
  first_name TEXT NOT NULL,
  last_name TEXT,
  organization TEXT,   -- where they work
  role TEXT,           -- their title or role there
  email TEXT,
  phone TEXT,
  relationship INTEGER NOT NULL DEFAULT 0, -- 0 never spoke … 5 close personal relationship
  notes TEXT,          -- standing notes about the relationship
  created_by INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT
);
-- A log of interactions with a contact, newest first.
CREATE TABLE IF NOT EXISTS contact_interactions (
  id INTEGER PRIMARY KEY,
  contact_id INTEGER NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
  body TEXT NOT NULL,
  author_id INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS contact_interactions_contact ON contact_interactions(contact_id);
-- Which tickets a contact is involved in.
CREATE TABLE IF NOT EXISTS ticket_contacts (
  ticket_id INTEGER NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
  contact_id INTEGER NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
  added_by INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (ticket_id, contact_id)
);
`);

/** A setting's saved value, for one-time migrations that run before the settings helpers are defined. */
const getSettingRaw = (key) => db.prepare('SELECT value FROM settings WHERE key = ?').get(key)?.value;
// Columns added after the first release of a table.
function addColumn(table, column, type) {
  if (!db.prepare(`PRAGMA table_info(${table})`).all().some((c) => c.name === column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`);
}
// A comment can sit under any timeline item: a priority card, note, file, or the ticket itself.
addColumn('ticket_comments', 'target_type', 'TEXT');
addColumn('ticket_comments', 'target_id', 'INTEGER');
addColumn('ticket_comments', 'updated_at', 'TEXT');
// The customer branch a master ticket belongs to (see ACCOUNT_TYPES).
addColumn('tickets', 'account_type', 'TEXT');
// bid: a ticket to win a contract (has a value and pipeline stage). work: everything else.
addColumn('tickets', 'ticket_type', "TEXT NOT NULL DEFAULT 'bid'");
// Capture planning on a ticket: free-text win strategy and the scored win assessment (JSON, see src/lib/assessment.js).
addColumn('tickets', 'strategy', 'TEXT');
addColumn('tickets', 'strategy_updated_at', 'TEXT');
addColumn('tickets', 'strategy_updated_by', 'INTEGER');
db.exec(`
-- A pipeline ticket's strategy is a list of obstacles, each with the strategies for getting past it (server/strategy.js).
-- One that's overcome is crossed off: resolved_at is set, with what came of it in outcome, and it's kept for context.
CREATE TABLE IF NOT EXISTS ticket_obstacles (
  id INTEGER PRIMARY KEY,
  ticket_id INTEGER NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
  body TEXT NOT NULL DEFAULT '',
  position INTEGER NOT NULL DEFAULT 0,
  resolved_at TEXT,
  resolved_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  outcome TEXT,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT
);
CREATE INDEX IF NOT EXISTS ticket_obstacles_ticket ON ticket_obstacles(ticket_id);
CREATE TABLE IF NOT EXISTS ticket_strategies (
  id INTEGER PRIMARY KEY,
  obstacle_id INTEGER NOT NULL REFERENCES ticket_obstacles(id) ON DELETE CASCADE,
  body TEXT NOT NULL,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT
);
CREATE INDEX IF NOT EXISTS ticket_strategies_obstacle ON ticket_strategies(obstacle_id);
`);
addColumn('tickets', 'assessment', 'TEXT');
addColumn('tickets', 'assessment_updated_at', 'TEXT');
addColumn('tickets', 'assessment_updated_by', 'INTEGER');
// A trip planned from an event links back to it.
addColumn('trips', 'event_id', 'INTEGER REFERENCES events(id) ON DELETE SET NULL');
addColumn('events', 'notes', 'TEXT'); // anything else worth knowing: who we're going with, sponsorships, overlaps
// Knexus Event Rep/POC: the people at Knexus who own an event (not necessarily attending).
db.exec(`CREATE TABLE IF NOT EXISTS event_reps (
  event_id INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  PRIMARY KEY (event_id, user_id)
)`);
// Potential events the event scout (Gemini with Google Search) has found, waiting for someone to add them to the
// Events list. Refreshing appends to it; nothing is deleted. Dismissed ones stay so the scout doesn't suggest them again.
db.exec(`CREATE TABLE IF NOT EXISTS event_candidates (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  date_from TEXT,       -- may be unknown until the organizer announces it
  date_to TEXT,
  description TEXT,
  goal TEXT,            -- value to Knexus: who we'd meet, which pursuits it supports
  notes TEXT,           -- deadlines, sponsorship, how sure the dates are
  fee REAL,
  website TEXT,
  poc_name TEXT,
  poc_phone TEXT,
  address TEXT,
  location TEXT NOT NULL DEFAULT '{}',
  relevance INTEGER,    -- 1 (marginal) … 5 (must attend)
  source TEXT NOT NULL DEFAULT 'refresh', -- refresh | search
  prompt TEXT,          -- the search that found it
  status TEXT NOT NULL DEFAULT 'open',    -- open | added | dismissed
  event_id INTEGER REFERENCES events(id) ON DELETE SET NULL,
  created_by INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
)`);
// Signed up for an event as going, or as a maybe. Either way they have a travel request for it.
addColumn('event_attendees', 'status', "TEXT NOT NULL DEFAULT 'going'"); // going | maybe
// A saved trip is a travel request: a lead of one of the traveler's teams approves or declines it. NULL on trips
// from before approvals, until someone saves them again.
addColumn('trips', 'approval', 'TEXT'); // pending | approved | declined
addColumn('trips', 'approved_by', 'INTEGER REFERENCES users(id)');
addColumn('trips', 'approved_at', 'TEXT');
addColumn('trips', 'approval_note', 'TEXT');
// Where someone usually travels from, filled into new trips: { location, airport }. Asked once, after their first trip.
addColumn('users', 'travel_from', 'TEXT');
addColumn('users', 'travel_from_asked', 'INTEGER NOT NULL DEFAULT 0');
// A trip's event fees: [{ id, event_id, name, fee }]. A trip planned from an event starts with that event's fee.
addColumn('trips', 'events', "TEXT NOT NULL DEFAULT '[]'");
// A trip's locked estimate: { costs: { airfare, train, pov, car, lodging, mie, events }, override, total }. While set,
// total_estimate holds its total, and neither re-pricing nor edits to the trip change it. NULL when unlocked.
addColumn('trips', 'locked_estimate', 'TEXT');
// What a trip is for, beyond its general purpose: { outcomes, meeting, lined_up } (see PURPOSE_FIELDS). An approver reads
// these on the request's decision page.
addColumn('trips', 'purpose', "TEXT NOT NULL DEFAULT '{}'");
// Swim lanes on the Tickets page (todo | in_work | stale | done). Work tickets keep the lane people put them in;
// pipeline tickets move on their own from their activity unless lane_locked holds them where they are.
addColumn('tickets', 'lane', 'TEXT');
addColumn('tickets', 'lane_locked', 'INTEGER NOT NULL DEFAULT 0');
addColumn('tickets', 'done_at', 'TEXT');      // when it reached Done; a work ticket archives 14 days later
addColumn('tickets', 'archived_at', 'TEXT');  // archived early by hand
db.exec(`
-- A pipeline ticket that's won or lost is done: it moves to Done, unlocked. Reopening it brings it back.
CREATE TRIGGER IF NOT EXISTS tickets_lane_on_close AFTER UPDATE OF pipeline_status ON tickets
WHEN NEW.ticket_type = 'bid' AND NEW.pipeline_status IN ('Awarded', 'Lost')
  AND (OLD.pipeline_status IS NULL OR OLD.pipeline_status NOT IN ('Awarded', 'Lost'))
BEGIN
  UPDATE tickets SET done_at = datetime('now'), lane = NULL, lane_locked = 0, archived_at = NULL WHERE id = NEW.id;
END;
CREATE TRIGGER IF NOT EXISTS tickets_lane_on_reopen AFTER UPDATE OF pipeline_status ON tickets
WHEN NEW.ticket_type = 'bid' AND OLD.pipeline_status IN ('Awarded', 'Lost')
  AND (NEW.pipeline_status IS NULL OR NEW.pipeline_status NOT IN ('Awarded', 'Lost'))
BEGIN
  UPDATE tickets SET done_at = NULL, archived_at = NULL WHERE id = NEW.id;
END;
CREATE TRIGGER IF NOT EXISTS tickets_lane_on_insert AFTER INSERT ON tickets
WHEN NEW.ticket_type = 'bid' AND NEW.pipeline_status IN ('Awarded', 'Lost')
BEGIN
  UPDATE tickets SET done_at = datetime('now') WHERE id = NEW.id;
END;
`);
// Pipeline tickets already closed before lanes existed are done as of their last update.
db.exec(`UPDATE tickets SET done_at = updated_at WHERE ticket_type = 'bid' AND pipeline_status IN ('Awarded', 'Lost') AND done_at IS NULL`);

// A work ticket made from an event's marketing support request links back to the event.
addColumn('tickets', 'event_id', 'INTEGER REFERENCES events(id) ON DELETE SET NULL');

db.exec(`
-- To-dos on a ticket as a whole, not tied to any priority card.
CREATE TABLE IF NOT EXISTS ticket_tasks (
  id INTEGER PRIMARY KEY,
  ticket_id INTEGER NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
  text TEXT NOT NULL,
  done INTEGER NOT NULL DEFAULT 0,
  position INTEGER NOT NULL DEFAULT 0,
  created_by INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  done_at TEXT
);
CREATE INDEX IF NOT EXISTS ticket_tasks_ticket ON ticket_tasks(ticket_id);

-- Next major steps in pursuing a ticket: a broad-stroke log, newest on top unless reordered.
-- One step at a time can be flagged as the next step; it feeds the win assessment's next milestone.
CREATE TABLE IF NOT EXISTS ticket_steps (
  id INTEGER PRIMARY KEY,
  ticket_id INTEGER NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
  text TEXT NOT NULL,
  done INTEGER NOT NULL DEFAULT 0,
  done_at TEXT,
  is_next INTEGER NOT NULL DEFAULT 0,
  position INTEGER NOT NULL DEFAULT 0,
  author_id INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT
);
CREATE INDEX IF NOT EXISTS ticket_steps_ticket ON ticket_steps(ticket_id);

-- Process flow on a pipeline ticket: RFI, RFP, gate reviews, ROM, proposal and so on, in the order they happen.
-- reviews is JSON keyed by review area (technical, pricing, strategy, support): { people: [user ids], notes }.
CREATE TABLE IF NOT EXISTS ticket_process_steps (
  id INTEGER PRIMARY KEY,
  ticket_id INTEGER NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
  step_type TEXT NOT NULL,
  step_date TEXT,
  reviews TEXT,
  notes TEXT,
  author_id INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT,
  updated_by INTEGER REFERENCES users(id)
);
CREATE INDEX IF NOT EXISTS ticket_process_steps_ticket ON ticket_process_steps(ticket_id);
`);
// A gate review's decision (Proceed, Revise, No-Bid) and the price considerations taken into it.
addColumn('ticket_process_steps', 'decision', 'TEXT');
addColumn('ticket_process_steps', 'pricing', 'TEXT');
db.exec(`
-- People asking for KIT access from the sign-in page. An admin approves (adding the email to approved_accounts) or declines.
CREATE TABLE IF NOT EXISTS access_requests (
  id INTEGER PRIMARY KEY,
  first_name TEXT NOT NULL,
  last_name TEXT NOT NULL,
  email TEXT NOT NULL COLLATE NOCASE,
  reason TEXT,
  status TEXT NOT NULL DEFAULT 'pending', -- pending | approved | declined
  handled_by INTEGER REFERENCES users(id),
  handled_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS access_requests_status ON access_requests(status);
`);
const hadUserTeams = !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'user_teams'").get();
db.exec(`
-- The teams each person is on; someone can be on several, as a member or as the team's lead. No team ranks above another.
CREATE TABLE IF NOT EXISTS user_teams (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  team_id INTEGER NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
  role TEXT NOT NULL DEFAULT 'member', -- member | lead
  PRIMARY KEY (user_id, team_id)
);
CREATE INDEX IF NOT EXISTS user_teams_team ON user_teams(team_id);
`);
// Before people could be on several teams, users.team_id held their one team. Carry it over once, when the table is new;
// users.team_id is not used after that.
if (!hadUserTeams) db.exec('INSERT OR IGNORE INTO user_teams (user_id, team_id) SELECT id, team_id FROM users WHERE team_id IS NOT NULL');
addColumn('user_teams', 'role', "TEXT NOT NULL DEFAULT 'member'");
// What someone's membership counts toward (all on by default). in_numbers: on BD, they're a BD director in the money
// reporting (report card, Tactical Meeting Report, targets, compensation). in_priorities: they have a lane on the team's
// Weekly Priorities. in_travel: their trips count in the team's travel. BD leads and admins switch these on BD Team.
addColumn('user_teams', 'in_numbers', 'INTEGER NOT NULL DEFAULT 1');
addColumn('user_teams', 'in_priorities', 'INTEGER NOT NULL DEFAULT 1');
addColumn('user_teams', 'in_travel', 'INTEGER NOT NULL DEFAULT 1');
// Teams used to be ordered, the first one "primary"; that order is gone.
if (db.prepare('PRAGMA table_info(user_teams)').all().some((c) => c.name === 'position')) db.exec('ALTER TABLE user_teams DROP COLUMN position');

// ---- Territories: the customer areas BD directors cover. Admins and BD team leads keep the list.
const hadTerritories = !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'territories'").get();
db.exec(`
CREATE TABLE IF NOT EXISTS territories (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL UNIQUE COLLATE NOCASE,
  position INTEGER NOT NULL DEFAULT 0, -- display order
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
-- The territories each person (usually a BD director) covers.
CREATE TABLE IF NOT EXISTS user_territories (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  territory_id INTEGER NOT NULL REFERENCES territories(id) ON DELETE CASCADE,
  PRIMARY KEY (user_id, territory_id)
);
`);
// Each pipeline ticket belongs to one BD director and one territory.
addColumn('tickets', 'bd_director_id', 'INTEGER REFERENCES users(id) ON DELETE SET NULL');
addColumn('tickets', 'territory_id', 'INTEGER REFERENCES territories(id) ON DELETE SET NULL');
addColumn('tickets', 'work_team_id', 'INTEGER REFERENCES teams(id) ON DELETE SET NULL'); // the team a work ticket is for; pipeline tickets are always BD's
// Territories are the options of Pipedrive's "Account" deal field, named as Pipedrive names them (the sync keeps them so).
addColumn('territories', 'pipedrive_id', 'INTEGER');
export const TERRITORY_RENAMES = {
  'Navy / Marine Corps': 'Navy/USMC', 'Air Force & Space Force': 'USAF/USSF', 'DHS & FBI': 'DHS/DOJ',
  'Intelligence Community (Agencies)': 'Intel', 'FedCiv & Other': 'FedCiv (Other)',
};
if (!hadTerritories) {
  const add = db.prepare('INSERT INTO territories (name, position) VALUES (?, ?)');
  ['Army', 'Navy/USMC', 'USAF/USSF', 'DoD 4th Estate', 'DHS/DOJ', 'Intel', 'FedCiv (Other)']
    .forEach((name, i) => add.run(name, i));
  // Existing pipeline tickets: territory from their account type, BD director from whoever created them if they're on BD.
  db.exec(`
    UPDATE tickets SET territory_id = (SELECT id FROM territories WHERE name = CASE tickets.account_type
      WHEN 'Army' THEN 'Army' WHEN 'Air Force' THEN 'USAF/USSF' WHEN 'Navy / Marine' THEN 'Navy/USMC' END)
    WHERE ticket_type = 'bid' AND territory_id IS NULL;
    UPDATE tickets SET bd_director_id = created_by
    WHERE ticket_type = 'bid' AND bd_director_id IS NULL AND created_by IN
      (SELECT ut.user_id FROM user_teams ut JOIN teams t ON t.id = ut.team_id WHERE t.name = 'BD');
  `);
}
{
  const rename = db.prepare('UPDATE main.territories SET name = ? WHERE name = ? AND NOT EXISTS (SELECT 1 FROM main.territories WHERE name = ?)');
  Object.entries(TERRITORY_RENAMES).forEach(([from, to]) => rename.run(to, from, to));
}

// Archived priority cards leave the boards (and close-out counts) but keep everything on them until deleted for good.
addColumn('priority_cards', 'archived_at', 'TEXT');
db.exec(`
-- A dataset made by a full reset: every ticket and priority card that was live at the time, archived together so they
-- can be loaded back or deleted as one.
CREATE TABLE IF NOT EXISTS archive_sets (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
`);
addColumn('tickets', 'archive_set_id', 'INTEGER REFERENCES archive_sets(id) ON DELETE SET NULL');
addColumn('priority_cards', 'archive_set_id', 'INTEGER REFERENCES archive_sets(id) ON DELETE SET NULL');

// ---- BD financials: when wins are expected, how the pipeline moves, money on won contracts, goals, and account plans.

// When a pipeline ticket is expected to be won, or flagged as not yet known (the "undetermined" pool).
addColumn('tickets', 'projected_win_date', 'TEXT'); // YYYY-MM-DD
addColumn('tickets', 'win_date_undetermined', 'INTEGER NOT NULL DEFAULT 0');

// One row each time a pipeline ticket's stage, value, director, territory or projected win date changes, so the pipeline
// can be shown as it stood on any past date (latest row on or before that date). Triggers catch every way of editing.
const hadHistory = !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'ticket_history'").get();

// Why a pipeline ticket was lost, as Pipedrive records it (a lost deal's lost reason).
addColumn('tickets', 'lost_reason', 'TEXT');

// Stages named as Pipedrive names them: Identified → Prospecting, Submitted → Under Evaluation, and No Bid → Lost (with
// "No Bid" kept as the lost reason). Every saved copy of a stage is renamed in place. The history trigger is dropped
// first (it's recreated just below) so a rename isn't logged as a stage change, which would reset time in stage.
const STAGE_RENAMES = { Identified: 'Prospecting', Submitted: 'Under Evaluation', 'No Bid': 'Lost' };
const oldStages = Object.keys(STAGE_RENAMES).map((s) => `'${s}'`).join(', ');
if (db.prepare(`SELECT 1 FROM tickets WHERE pipeline_status IN (${oldStages})`).get()) {
  const has = (t) => !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(t);
  const rename = `CASE pipeline_status ${Object.entries(STAGE_RENAMES).map(([a, b]) => `WHEN '${a}' THEN '${b}'`).join(' ')} END`;
  db.transaction(() => {
    db.exec('DROP TRIGGER IF EXISTS ticket_history_on_update');
    db.exec("UPDATE tickets SET lost_reason = 'No Bid' WHERE pipeline_status = 'No Bid' AND lost_reason IS NULL");
    for (const t of ['tickets', 'ticket_history', 'forecast_snapshots'].filter(has)) {
      db.exec(`UPDATE ${t} SET pipeline_status = ${rename} WHERE pipeline_status IN (${oldStages})`);
    }
  })();
}
db.exec(`
CREATE TABLE IF NOT EXISTS ticket_history (
  id INTEGER PRIMARY KEY,
  ticket_id INTEGER NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
  pipeline_status TEXT,
  value REAL,
  bd_director_id INTEGER,
  territory_id INTEGER,
  projected_win_date TEXT,
  win_date_undetermined INTEGER NOT NULL DEFAULT 0,
  changed_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS ticket_history_ticket ON ticket_history(ticket_id, changed_at);
CREATE TRIGGER IF NOT EXISTS ticket_history_on_insert AFTER INSERT ON tickets WHEN NEW.ticket_type = 'bid'
BEGIN
  INSERT INTO ticket_history (ticket_id, pipeline_status, value, bd_director_id, territory_id, projected_win_date, win_date_undetermined)
  VALUES (NEW.id, NEW.pipeline_status, NEW.value, NEW.bd_director_id, NEW.territory_id, NEW.projected_win_date, NEW.win_date_undetermined);
END;
CREATE TRIGGER IF NOT EXISTS ticket_history_on_update
AFTER UPDATE OF pipeline_status, value, bd_director_id, territory_id, projected_win_date, win_date_undetermined ON tickets
WHEN NEW.ticket_type = 'bid' AND (OLD.pipeline_status IS NOT NEW.pipeline_status OR OLD.value IS NOT NEW.value
  OR OLD.bd_director_id IS NOT NEW.bd_director_id OR OLD.territory_id IS NOT NEW.territory_id
  OR OLD.projected_win_date IS NOT NEW.projected_win_date OR OLD.win_date_undetermined IS NOT NEW.win_date_undetermined)
BEGIN
  INSERT INTO ticket_history (ticket_id, pipeline_status, value, bd_director_id, territory_id, projected_win_date, win_date_undetermined)
  VALUES (NEW.id, NEW.pipeline_status, NEW.value, NEW.bd_director_id, NEW.territory_id, NEW.projected_win_date, NEW.win_date_undetermined);
END;
`);
// History starts now. Pipeline tickets that already exist get one starting row, dated when they were created, with today's values.
if (!hadHistory) {
  db.exec(`INSERT INTO ticket_history (ticket_id, pipeline_status, value, bd_director_id, territory_id, projected_win_date, win_date_undetermined, changed_at)
    SELECT id, pipeline_status, value, bd_director_id, territory_id, projected_win_date, win_date_undetermined, created_at FROM tickets WHERE ticket_type = 'bid'`);
}

db.exec(`
-- Money recorded against a won contract: funding received (what's funded of its value) and revenue billed.
CREATE TABLE IF NOT EXISTS program_entries (
  id INTEGER PRIMARY KEY,
  program_id INTEGER NOT NULL REFERENCES delivery_programs(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('funding', 'billing')),
  amount REAL NOT NULL,
  entry_date TEXT NOT NULL, -- YYYY-MM-DD: when the funding came in, or the end of the period billed
  note TEXT,
  created_by INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS program_entries_program ON program_entries(program_id, kind);

-- Booking goals per BD director: quarter 1-4, or 0 for the whole year.
CREATE TABLE IF NOT EXISTS booking_targets (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  year INTEGER NOT NULL,
  quarter INTEGER NOT NULL CHECK (quarter BETWEEN 0 AND 4),
  amount REAL NOT NULL,
  updated_by INTEGER REFERENCES users(id),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (user_id, year, quarter)
);

-- Qualified pipeline goals per BD director: how much Qualified+ pipeline each should hold in a quarter (1-4), or at year end (0).
CREATE TABLE IF NOT EXISTS qualified_targets (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  year INTEGER NOT NULL,
  quarter INTEGER NOT NULL CHECK (quarter BETWEEN 0 AND 4),
  amount REAL NOT NULL,
  updated_by INTEGER REFERENCES users(id),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (user_id, year, quarter)
);

-- Account development: what a BD director is working toward with a customer (access, relationships, shaping demand).
CREATE TABLE IF NOT EXISTS account_objectives (
  id INTEGER PRIMARY KEY,
  organization TEXT NOT NULL,
  territory_id INTEGER REFERENCES territories(id) ON DELETE SET NULL,
  owner_id INTEGER REFERENCES users(id) ON DELETE SET NULL, -- the BD director working it
  objective TEXT NOT NULL,
  target_date TEXT,
  status TEXT NOT NULL DEFAULT 'Not started', -- Not started | In progress | Achieved | Missed
  notes TEXT,
  created_by INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT,
  completed_at TEXT
);

-- What each open pipeline ticket was forecast to bring in, captured at the start of the quarter it was expected to close in,
-- so actual bookings can be checked against the forecast (forecast reliability).
CREATE TABLE IF NOT EXISTS forecast_snapshots (
  id INTEGER PRIMARY KEY,
  quarter TEXT NOT NULL, -- "2026 Q4", the quarter forecast
  taken_on TEXT NOT NULL, -- YYYY-MM-DD
  ticket_id INTEGER REFERENCES tickets(id) ON DELETE SET NULL,
  opportunity_title TEXT,
  bd_director_id INTEGER,
  territory_id INTEGER,
  pipeline_status TEXT,
  value REAL,
  pwin REAL, -- 0-1, or NULL when the pipeline ticket had no assessment
  weighted REAL -- value × pwin, or the full value without one
);
CREATE INDEX IF NOT EXISTS forecast_snapshots_quarter ON forecast_snapshots(quarter);
`);
// Teams an admin assigns to an approved email before the person activates it (JSON array of team ids).
addColumn('approved_accounts', 'team_ids', 'TEXT');
// Site Dev (the developer flag) set on an approved email before the person activates it; it becomes users.developer.
addColumn('approved_accounts', 'developer', 'INTEGER NOT NULL DEFAULT 0');
// Documents uploaded to a process step are still ticket documents; this says which step they belong to.
addColumn('ticket_files', 'process_step_id', 'INTEGER REFERENCES ticket_process_steps(id) ON DELETE SET NULL');

db.exec(`
-- Notifications for a user, e.g. someone @mentioned them.
CREATE TABLE IF NOT EXISTS alerts (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id),
  actor_id INTEGER REFERENCES users(id),
  kind TEXT NOT NULL DEFAULT 'mention',
  ticket_id INTEGER REFERENCES tickets(id) ON DELETE CASCADE,
  card_id INTEGER REFERENCES priority_cards(id) ON DELETE SET NULL,
  comment_id INTEGER REFERENCES ticket_comments(id) ON DELETE CASCADE,
  note_id INTEGER REFERENCES card_notes(id) ON DELETE CASCADE,
  excerpt TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  read_at TEXT
);
CREATE INDEX IF NOT EXISTS alerts_user ON alerts(user_id, created_at);
`);

// Alerts about an event's marketing support request.
addColumn('alerts', 'event_id', 'INTEGER REFERENCES events(id) ON DELETE CASCADE');
addColumn('alerts', 'request_id', 'INTEGER REFERENCES event_support_requests(id) ON DELETE CASCADE');

// Marketing support can be asked for from the Marketing page too, not only from an event, so event_id may be null.
// SQLite can't drop NOT NULL in place: rebuild the table, with foreign keys off so alerts pointing at it aren't cascaded away.
if (db.prepare('PRAGMA table_info(event_support_requests)').all().find((c) => c.name === 'event_id')?.notnull) {
  db.pragma('foreign_keys = OFF');
  db.transaction(() => {
    db.exec(`CREATE TABLE event_support_requests_new (
      id INTEGER PRIMARY KEY,
      event_id INTEGER REFERENCES events(id) ON DELETE CASCADE,
      details TEXT NOT NULL,
      requested_by INTEGER REFERENCES users(id),
      status TEXT NOT NULL DEFAULT 'open',
      ticket_id INTEGER REFERENCES tickets(id) ON DELETE SET NULL,
      accepted_by INTEGER REFERENCES users(id),
      accepted_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    INSERT INTO event_support_requests_new (id, event_id, details, requested_by, status, ticket_id, accepted_by, accepted_at, created_at)
      SELECT id, event_id, details, requested_by, status, ticket_id, accepted_by, accepted_at, created_at FROM event_support_requests;
    DROP TABLE event_support_requests;
    ALTER TABLE event_support_requests_new RENAME TO event_support_requests;`);
  })();
  db.pragma('foreign_keys = ON');
}
addColumn('event_support_requests', 'title', 'TEXT');
addColumn('event_support_requests', 'category', 'TEXT');
addColumn('event_support_requests', 'due_date', 'TEXT');

db.exec(`
-- Marketing library: logos, images, and files anyone can download. Marketing keeps it up to date.
CREATE TABLE IF NOT EXISTS marketing_assets (
  id INTEGER PRIMARY KEY,
  kind TEXT NOT NULL,  -- logo | image | file
  title TEXT NOT NULL,
  description TEXT,
  original_name TEXT NOT NULL,
  stored_name TEXT NOT NULL,
  mime_type TEXT,
  size INTEGER,
  uploaded_by INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT
);
-- Approved text copy: boilerplate, taglines, bios, capability blurbs, ready to paste.
CREATE TABLE IF NOT EXISTS marketing_copy (
  id INTEGER PRIMARY KEY,
  title TEXT NOT NULL,
  category TEXT,
  body TEXT NOT NULL,
  created_by INTEGER REFERENCES users(id),
  updated_by INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT
);
`);

// These tables were first named ops_*; carry over anything saved under the old names.
for (const [from, to] of [['ops_programs', 'delivery_programs'], ['ops_program_team', 'delivery_team']]) {
  const has = (n) => db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(n);
  if (has(from) && !has(to)) db.exec(`ALTER TABLE ${from} RENAME TO ${to}`);
}
db.exec('DROP TRIGGER IF EXISTS ops_on_award_insert; DROP TRIGGER IF EXISTS ops_on_award_update;');

db.exec(`
-- Delivery: won contracts. When a pipeline ticket reaches Awarded, it's copied here to be staffed and delivered.
CREATE TABLE IF NOT EXISTS delivery_programs (
  id INTEGER PRIMARY KEY,
  ticket_id INTEGER UNIQUE REFERENCES tickets(id) ON DELETE SET NULL, -- the pipeline ticket it was won from
  name TEXT NOT NULL,
  organization TEXT,
  account_type TEXT,
  value REAL,
  awarded_at TEXT NOT NULL DEFAULT (datetime('now')),
  program_manager_id INTEGER REFERENCES users(id),
  status TEXT NOT NULL DEFAULT 'Active', -- Active | Complete
  notes TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT
);
-- The delivery team on a program: KIT users, or names of people outside KIT (user_id null).
CREATE TABLE IF NOT EXISTS delivery_team (
  id INTEGER PRIMARY KEY,
  program_id INTEGER NOT NULL REFERENCES delivery_programs(id) ON DELETE CASCADE,
  user_id INTEGER REFERENCES users(id),
  name TEXT,
  role TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

`);
// (A ticket used to become a contract when its stage reached Awarded; now it does when its deal is won. See the delivery_on_won triggers below.)
// Alerts telling someone they've been put on a won contract.
addColumn('alerts', 'program_id', 'INTEGER REFERENCES delivery_programs(id) ON DELETE CASCADE');
addColumn('delivery_programs', 'technical_lead_id', 'INTEGER REFERENCES users(id)');
// The government's people on the contract: names, since they have no KIT account.
addColumn('delivery_programs', 'contracting_officer', 'TEXT');
addColumn('delivery_programs', 'cor', 'TEXT'); // Contracting Officer's Representative
addColumn('delivery_programs', 'gov_tech_lead', 'TEXT');
db.exec(`
-- A contract's documents: RFI, proposal, PO and so on, or Additional. Kept apart from ticket_files, which can go to Pipedrive.
CREATE TABLE IF NOT EXISTS delivery_files (
  id INTEGER PRIMARY KEY,
  program_id INTEGER NOT NULL REFERENCES delivery_programs(id) ON DELETE CASCADE,
  doc_type TEXT NOT NULL,
  original_name TEXT NOT NULL,
  stored_name TEXT NOT NULL,
  mime_type TEXT,
  size INTEGER,
  uploaded_by INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS delivery_files_program ON delivery_files(program_id);
`);
// A contract whose pipeline ticket leaves Awarded is deleted if nothing was added to it. Otherwise it's held: kept with
// everything on it, but out of the numbers, until an admin keeps it (kept_at) or deletes it. Awarded again, it comes back
// on its own (or, if it was deleted, is made anew).
addColumn('delivery_programs', 'held_at', 'TEXT');
addColumn('delivery_programs', 'kept_at', 'TEXT');
addColumn('delivery_programs', 'completed_at', 'TEXT'); // when delivery finished: set by marking the contract Complete
const NOTHING_ADDED = `program_manager_id IS NULL AND technical_lead_id IS NULL AND status = 'Active' AND TRIM(COALESCE(notes, '')) = ''
    AND TRIM(COALESCE(contracting_officer, '')) = '' AND TRIM(COALESCE(cor, '')) = '' AND TRIM(COALESCE(gov_tech_lead, '')) = ''
    AND id NOT IN (SELECT program_id FROM delivery_team) AND id NOT IN (SELECT program_id FROM program_entries) AND id NOT IN (SELECT program_id FROM delivery_files)`;

// Travel request alerts: a lead has one to approve (travel_request), or the traveler's was decided (travel_decision).
addColumn('alerts', 'trip_id', 'INTEGER REFERENCES trips(id) ON DELETE CASCADE');

db.exec(`
-- Support someone needs with their week's work, asked from their lane on Weekly Priorities. Everyone @mentioned in it,
-- one by one or as a whole team, is alerted. Anyone can turn it into a work ticket; someone who wants their own ticket
-- can make another, so a request can have several. It stays on the board each week until its requester closes it.
CREATE TABLE IF NOT EXISTS support_needs (
  id INTEGER PRIMARY KEY,
  body TEXT NOT NULL,
  requested_by INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  card_id INTEGER REFERENCES priority_cards(id) ON DELETE SET NULL, -- the priority it's for, if any
  closed_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS support_needs_user ON support_needs(requested_by, created_at);
CREATE TABLE IF NOT EXISTS support_need_tickets (
  need_id INTEGER NOT NULL REFERENCES support_needs(id) ON DELETE CASCADE,
  ticket_id INTEGER NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
  created_by INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (need_id, ticket_id)
);
`);
// Support alerts: you were asked for support (support_need), or a work ticket was made from your request (support_ticket).
addColumn('alerts', 'support_id', 'INTEGER REFERENCES support_needs(id) ON DELETE CASCADE');
// A mention that reached someone through their team ("@BD") rather than by name keeps the team, so the alert can say so.
addColumn('alerts', 'team_id', 'INTEGER REFERENCES teams(id) ON DELETE SET NULL');


// Move the old single notes field on each card into its first note entry.
db.transaction(() => {
  db.prepare(`INSERT INTO card_notes (card_id, body, author_id, created_at)
    SELECT id, trim(notes), created_by, updated_at FROM priority_cards WHERE trim(COALESCE(notes, '')) != ''`).run();
  db.prepare(`UPDATE priority_cards SET notes = NULL WHERE notes IS NOT NULL`).run();
})();

// ---- Pipedrive: a home on pipeline tickets for everything a Pipedrive deal holds, so deals can be brought over whole.
// pipedrive_id on each row is the Pipedrive record it came from, so a sync can match it again instead of duplicating it.
addColumn('tickets', 'pipedrive_id', 'INTEGER');
addColumn('tickets', 'currency', 'TEXT');        // ISO code; null means USD
addColumn('tickets', 'probability', 'INTEGER');  // Pipedrive's hand-set deal probability, 0-100 (apart from KIT's PWIN)
addColumn('tickets', 'labels', 'TEXT');          // JSON array of label names
addColumn('tickets', 'source', 'TEXT');          // where the deal came from (Pipedrive's source / origin channel)
addColumn('tickets', 'custom_fields', 'TEXT');   // JSON array of { name, value }: Pipedrive custom fields, and any others
db.exec(`
-- Pipelines beyond KIT's own, each with its own stages, made to match Pipedrive's pipelines when they're synced.
-- A ticket with no pipeline_id is on KIT's own pipeline, whose stages are the pipeline_stages rows with no pipeline_id.
CREATE TABLE IF NOT EXISTS pipelines (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  position INTEGER NOT NULL DEFAULT 0,
  pipedrive_id INTEGER UNIQUE,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS pipeline_stages (
  id INTEGER PRIMARY KEY,
  pipeline_id INTEGER REFERENCES pipelines(id) ON DELETE CASCADE, -- null: a stage of KIT's own pipeline
  name TEXT NOT NULL,
  position INTEGER NOT NULL DEFAULT 0,
  pipedrive_id INTEGER UNIQUE
);
CREATE INDEX IF NOT EXISTS pipeline_stages_pipeline ON pipeline_stages(pipeline_id, position);
`);
addColumn('tickets', 'pipeline_id', 'INTEGER REFERENCES pipelines(id) ON DELETE SET NULL');
// Pipedrive's per-pipeline "deal probability" switch: off, and Pipedrive refuses a probability on that pipeline's deals.
addColumn('pipelines', 'deal_probability', 'INTEGER NOT NULL DEFAULT 1');
// Stages can be added, renamed, moved and deleted in KIT (BD Pipeline › Settings › Stages) as well as in Pipedrive.
// position is the order KIT shows them in; pipedrive_order is where Pipedrive had the stage at the last pull, and
// pipedrive_name the name it has there (a stage renamed in KIT differs until the rename is sent). A stage made in KIT has
// no pipedrive_id until it's sent, and one deleted in KIT waits in stage_deletes until it's deleted in Pipedrive.
addColumn('pipeline_stages', 'pipedrive_order', 'INTEGER');
addColumn('pipeline_stages', 'pipedrive_name', 'TEXT');
// Two choices made for a stage added in KIT (see routes/stages.js and pipelines.js):
//   sync: whether it goes to Pipedrive as a stage of that pipeline with the next send. Off (the default for a stage made
//     in KIT), it's KIT's own: in Pipedrive, a ticket's deal moves to the standard stage reports_as names (see
//     pipedriveStage in pipelines.js), or stays in the stage it was in when reports_as names none.
//   reports_as: how reports count tickets in it. A standard stage's name blends them into that stage; 'own' makes the
//     stage a step of its own in the reports; null leaves them out (as with any stage Pipedrive has that isn't standard).
addColumn('pipeline_stages', 'sync', 'INTEGER NOT NULL DEFAULT 1');
addColumn('pipeline_stages', 'reports_as', 'TEXT');
// Personal stage aliases (see routes/stages.js): a column only its owner sees on the board, tied to one real stage of
// the pipeline (pipeline_id null: KIT's own). A ticket placed in one stays in that real stage for everyone else and in
// every report; the placement holds only while the ticket is in the alias's stage.
db.exec(`CREATE TABLE IF NOT EXISTS stage_aliases (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  pipeline_id INTEGER REFERENCES pipelines(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  stage TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS stage_alias_tickets (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  ticket_id INTEGER NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
  alias_id INTEGER NOT NULL REFERENCES stage_aliases(id) ON DELETE CASCADE,
  PRIMARY KEY (user_id, ticket_id)
);`);
// Where a pipeline ticket sits in its stage's column when the BD Pipeline board is sorted by priority order: lowest
// first, tickets nobody has placed (null) after them, newest first. It's the board's own order, shared by everyone, and
// has nothing to do with anyone's priority tickets or the weekly priorities.
addColumn('tickets', 'board_position', 'INTEGER');
// KIT's own pipeline keeps its stages here too (pipeline_id null), so they can be added to, renamed, moved and deleted like
// any other's. Databases from before that had pipeline_id NOT NULL: the table is rebuilt once to allow it.
if (db.prepare('PRAGMA table_info(pipeline_stages)').all().find((c) => c.name === 'pipeline_id')?.notnull) {
  db.pragma('foreign_keys = OFF');
  db.transaction(() => {
    db.exec(`CREATE TABLE pipeline_stages_new (
      id INTEGER PRIMARY KEY,
      pipeline_id INTEGER REFERENCES pipelines(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      position INTEGER NOT NULL DEFAULT 0,
      pipedrive_id INTEGER UNIQUE,
      pipedrive_order INTEGER,
      pipedrive_name TEXT,
      sync INTEGER NOT NULL DEFAULT 1,
      reports_as TEXT
    );
    INSERT INTO pipeline_stages_new (id, pipeline_id, name, position, pipedrive_id, pipedrive_order, pipedrive_name, sync, reports_as)
      SELECT id, pipeline_id, name, position, pipedrive_id, pipedrive_order, pipedrive_name, sync, reports_as FROM pipeline_stages;
    DROP TABLE pipeline_stages;
    ALTER TABLE pipeline_stages_new RENAME TO pipeline_stages;
    CREATE INDEX IF NOT EXISTS pipeline_stages_pipeline ON pipeline_stages(pipeline_id, position);`);
  })();
  db.pragma('foreign_keys = ON');
}
// KIT's own pipeline starts with the standard stages (Lost isn't a stage: it's how a ticket closes).
if (!db.prepare('SELECT 1 FROM pipeline_stages WHERE pipeline_id IS NULL').get()) {
  ['Prospecting', 'Qualified', 'Capture', 'Proposal', 'Under Evaluation', 'Awarded']
    .forEach((name, i) => db.prepare('INSERT INTO pipeline_stages (pipeline_id, name, position, sync) VALUES (NULL, ?, ?, 0)').run(name, i));
}
db.exec(`
UPDATE pipeline_stages SET pipedrive_order = position WHERE pipedrive_order IS NULL AND pipedrive_id IS NOT NULL;
UPDATE pipeline_stages SET pipedrive_name = name WHERE pipedrive_name IS NULL AND pipedrive_id IS NOT NULL;
CREATE TABLE IF NOT EXISTS stage_deletes (
  pipedrive_id INTEGER PRIMARY KEY,
  name TEXT,
  deleted_at TEXT NOT NULL DEFAULT (datetime('now'))
);
`);
// Accounts the Pipedrive sync made for deal owners with no KIT account: they exist so tickets can name them, and the
// person claims the account (sets a password) by activating with that email.
addColumn('users', 'pending_activation', 'INTEGER NOT NULL DEFAULT 0');
addColumn('users', 'pipedrive_id', 'INTEGER');
// Sidebar pages this person hid from their own sidebar (Settings): a JSON array of paths. They stay under More.
addColumn('users', 'hidden_nav', "TEXT NOT NULL DEFAULT '[]'");
// Focus (Settings): while on, the main pages show this person only what they're tied to or mentioned in (see server/focus.js).
addColumn('users', 'focus', 'INTEGER NOT NULL DEFAULT 0');
// Alerts also go out by email and as a Google Chat direct message (see services/alertDelivery.js). Each person can
// switch either off in Settings. chat_space is their direct message with the KIT Chat app, learned when they open the
// app in Google Chat (see services/googleChat.js); without one there's nowhere to send a chat message.
addColumn('users', 'alert_email', 'INTEGER NOT NULL DEFAULT 1');
addColumn('users', 'alert_chat', 'INTEGER NOT NULL DEFAULT 1');
addColumn('users', 'chat_space', 'TEXT');
// When each channel was done with an alert: sent, or passed over (already read, switched off, too old). Alerts from
// before delivery existed are marked done, so turning it on never sends old ones.
if (!db.prepare('PRAGMA table_info(alerts)').all().some((c) => c.name === 'emailed_at')) {
  db.exec("ALTER TABLE alerts ADD COLUMN emailed_at TEXT; ALTER TABLE alerts ADD COLUMN chatted_at TEXT; UPDATE alerts SET emailed_at = datetime('now'), chatted_at = datetime('now')");
}
// KIT → Pipedrive goes only when an admin sends it. pipedrive_pending marks a KIT edit (or pin) to a Pipedrive note that
// hasn't been sent yet; pipedrive_note_id is the Pipedrive note a linked (not uploaded) document went to.
addColumn('ticket_comments', 'pipedrive_pending', 'INTEGER NOT NULL DEFAULT 0');
addColumn('ticket_files', 'pipedrive_note_id', 'INTEGER');
db.exec(`
-- Tags (Pipedrive's deal labels), each with its color. Tickets keep the names they carry in tickets.labels. Labels from
-- Pipedrive have a pipedrive_id; ones made in KIT don't until one is on a deal sent to Pipedrive, which makes it a label there.
CREATE TABLE IF NOT EXISTS labels (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL UNIQUE COLLATE NOCASE,
  color TEXT NOT NULL DEFAULT 'gray', -- Pipedrive's colors: green, blue, red, yellow, purple, gray, orange, brown, pink, dark-gray
  position INTEGER NOT NULL DEFAULT 0,
  pipedrive_id INTEGER UNIQUE,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
`);
// A change to a Pipedrive deal's labels made in KIT that hasn't been sent to Pipedrive yet.
addColumn('tickets', 'labels_pending', 'INTEGER NOT NULL DEFAULT 0');
db.exec(`
-- What travel actually cost: one total per entry, per traveler, dated by when it was spent. No breakdown needed.
CREATE TABLE IF NOT EXISTS travel_actuals (
  id INTEGER PRIMARY KEY,
  traveler_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  spent_on TEXT NOT NULL,   -- YYYY-MM-DD
  amount REAL NOT NULL,
  note TEXT,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT
);
CREATE INDEX IF NOT EXISTS travel_actuals_date ON travel_actuals(spent_on);
`);
// Locking a trip's estimate is how its actual costs are entered: the locked total is recorded here as one actual cost
// entry for the trip, kept in step with the lock and gone when the trip is unlocked or deleted.
addColumn('travel_actuals', 'trip_id', 'INTEGER REFERENCES trips(id) ON DELETE CASCADE');
db.exec('CREATE UNIQUE INDEX IF NOT EXISTS travel_actuals_trip ON travel_actuals(trip_id)');
// Trips locked before that get their entry.
db.exec(`INSERT INTO travel_actuals (traveler_id, spent_on, amount, note, created_by, trip_id)
  SELECT t.traveler_id, t.date_from, t.total_estimate, 'Trip: ' || COALESCE((SELECT e.name FROM events e WHERE e.id = t.event_id),
      NULLIF(TRIM(COALESCE(json_extract(t.location_to, '$.city'), '') || CASE WHEN json_extract(t.location_to, '$.state') IS NOT NULL
        AND json_extract(t.location_to, '$.city') IS NOT NULL THEN ', ' ELSE '' END || COALESCE(json_extract(t.location_to, '$.state'), '')), ''), 'trip'),
    t.created_by, t.id
  FROM trips t WHERE t.locked_estimate IS NOT NULL AND t.total_estimate > 0 AND NOT EXISTS (SELECT 1 FROM travel_actuals a WHERE a.trip_id = t.id)`);
// Labels tickets already carry get a place in the list.
db.exec(`INSERT OR IGNORE INTO labels (name) SELECT DISTINCT j.value FROM tickets t, json_each(t.labels) j
  WHERE t.labels IS NOT NULL AND json_valid(t.labels) AND TRIM(j.value) != ''`);
db.exec(`
-- Pipedrive notes, files and activities deleted in KIT: never imported again, and deleted in Pipedrive when an admin sends.
-- Deals whose ticket was deleted in KIT are here too, but only so a pull skips them: a send never deletes a deal.
CREATE TABLE IF NOT EXISTS pipedrive_deletes (
  kind TEXT NOT NULL, -- note | file | activity | deal
  pipedrive_id INTEGER NOT NULL,
  PRIMARY KEY (kind, pipedrive_id)
);
`);
db.exec(`
-- Site feedback: what people typed into the KITT widget (bottom-right of every page), with the page they were on.
CREATE TABLE IF NOT EXISTS site_feedback (
  id INTEGER PRIMARY KEY,
  user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  message TEXT NOT NULL,
  path TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
-- The KITT race (right-click the car). Tokens are a ledger: finishing a task pays in, a race takes one out. A task
-- pays once however often it's checked and unchecked, which the unique index on (reason, ref) enforces.
CREATE TABLE IF NOT EXISTS game_tokens (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  delta INTEGER NOT NULL,
  reason TEXT NOT NULL, -- task | subtask | check | delivery | priority | race
  ref TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE UNIQUE INDEX IF NOT EXISTS game_tokens_once ON game_tokens(user_id, reason, ref) WHERE ref IS NOT NULL;
-- Clean runs only (the car never touched a wall); each track keeps its twenty best.
CREATE TABLE IF NOT EXISTS race_times (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  track TEXT NOT NULL,
  ms INTEGER NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS race_times_track ON race_times(track, ms);
`);
// Site feedback works like a ticket on the Site Dev tab of Settings: checked off when done, then archived.
addColumn('site_feedback', 'done_at', 'TEXT');
addColumn('site_feedback', 'done_by', 'INTEGER REFERENCES users(id) ON DELETE SET NULL');
addColumn('site_feedback', 'archived_at', 'TEXT');
// Developers work the site feedback (the Site Dev tab of Settings). Separate from role, so an admin or a
// member can also be one.
addColumn('users', 'developer', 'INTEGER NOT NULL DEFAULT 0');
addColumn('ticket_contacts', 'is_primary', 'INTEGER NOT NULL DEFAULT 0'); // the deal's main contact person
addColumn('contacts', 'pipedrive_id', 'INTEGER');
addColumn('ticket_comments', 'pinned', 'INTEGER NOT NULL DEFAULT 0'); // kind 'note' is a Pipedrive note; notes can be pinned
// A note written from the SSAC list is about one staffing event; it's still an ordinary note on the ticket (and goes to Pipedrive as one).
addColumn('ticket_comments', 'process_step_id', 'INTEGER REFERENCES ticket_process_steps(id) ON DELETE SET NULL');
addColumn('ticket_comments', 'pipedrive_id', 'INTEGER');
// Pipedrive activities are tasks with a type (call, meeting, task, deadline, email, lunch), a due date and an assignee.
addColumn('ticket_tasks', 'activity_type', 'TEXT');
addColumn('ticket_tasks', 'due_date', 'TEXT');   // YYYY-MM-DD
addColumn('ticket_tasks', 'due_time', 'TEXT');   // HH:MM
addColumn('ticket_tasks', 'duration', 'TEXT');   // HH:MM
addColumn('ticket_tasks', 'assignee_id', 'INTEGER REFERENCES users(id) ON DELETE SET NULL');
addColumn('ticket_tasks', 'location', 'TEXT');
addColumn('ticket_tasks', 'note', 'TEXT');
addColumn('ticket_tasks', 'pipedrive_id', 'INTEGER');
// The rest of a Pipedrive activity's fields, plus a few of KIT's own, for the Activity section on a pipeline ticket.
addColumn('ticket_tasks', 'video_call', 'TEXT');   // a meeting link
addColumn('ticket_tasks', 'description', 'TEXT');
addColumn('ticket_tasks', 'priority', 'TEXT');     // High | Medium | Low
addColumn('ticket_tasks', 'organization', 'TEXT');
addColumn('ticket_tasks', 'phone', 'TEXT');
addColumn('ticket_tasks', 'email', 'TEXT');
addColumn('ticket_tasks', 'goals', 'TEXT');
addColumn('ticket_tasks', 'flagged', 'INTEGER NOT NULL DEFAULT 0');
// The ball is in the client's court: shown on the ticket and its priority card, and left out of completion rates.
addColumn('ticket_tasks', 'waiting_client', 'INTEGER NOT NULL DEFAULT 0');
// A ticket's open activities are in the default order (weekly priorities first, then the nearest due date; see
// activityOrderSql in activities.js) until someone drags them into an order of their own: then ticket_tasks.position holds.
addColumn('tickets', 'activity_order_manual', 'INTEGER NOT NULL DEFAULT 0');
// Greenfield: an ongoing step that has no due date on purpose (a relationship kept warm, a standing check-in). It's one
// or the other: a greenfield activity has no due date, and giving it one takes greenfield off.
addColumn('ticket_tasks', 'greenfield', 'INTEGER NOT NULL DEFAULT 0');
db.exec(`
-- The people (contacts) taking part in an activity: Pipedrive's participants.
CREATE TABLE IF NOT EXISTS task_participants (
  task_id INTEGER NOT NULL REFERENCES ticket_tasks(id) ON DELETE CASCADE,
  contact_id INTEGER NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
  PRIMARY KEY (task_id, contact_id)
);
`);
addColumn('ticket_files', 'url', 'TEXT');        // a linked file (Google Drive, OneDrive…) rather than an upload
addColumn('ticket_files', 'pipedrive_id', 'INTEGER');
db.exec(`
-- People who follow a ticket (Pipedrive deal followers).
CREATE TABLE IF NOT EXISTS ticket_followers (
  ticket_id INTEGER NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  PRIMARY KEY (ticket_id, user_id)
);
-- Emails linked to a ticket (Pipedrive's synced mail on a deal). Attachments are ticket_files with email_id set.
CREATE TABLE IF NOT EXISTS ticket_emails (
  id INTEGER PRIMARY KEY,
  ticket_id INTEGER NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
  subject TEXT,
  from_address TEXT,
  to_addresses TEXT,
  cc_addresses TEXT,
  body TEXT,
  sent_at TEXT NOT NULL,
  pipedrive_id INTEGER,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS ticket_emails_ticket ON ticket_emails(ticket_id);
-- Products on a ticket (Pipedrive deal products): what's being sold, how many, and at what price.
CREATE TABLE IF NOT EXISTS ticket_products (
  id INTEGER PRIMARY KEY,
  ticket_id INTEGER NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  quantity REAL NOT NULL DEFAULT 1,
  item_price REAL NOT NULL DEFAULT 0,
  discount REAL NOT NULL DEFAULT 0,   -- percent off
  comments TEXT,
  position INTEGER NOT NULL DEFAULT 0,
  pipedrive_id INTEGER
);
CREATE INDEX IF NOT EXISTS ticket_products_ticket ON ticket_products(ticket_id);
`);
addColumn('ticket_files', 'email_id', 'INTEGER REFERENCES ticket_emails(id) ON DELETE CASCADE');
// What Pipedrive held at the last pull, for the fields KIT and Pipedrive share (JSON). A field whose KIT value differs is
// a KIT change waiting to be sent; one whose Pipedrive value differs was changed in Pipedrive since.
addColumn('tickets', 'pipedrive_snapshot', 'TEXT');
// Each deal's followers and people as they were last sent to Pipedrive, so auto-send knows when they've changed.
addColumn('tickets', 'pipedrive_followers_sent', 'TEXT');
addColumn('tickets', 'pipedrive_people_sent', 'TEXT');
addColumn('ticket_tasks', 'pipedrive_snapshot', 'TEXT');
addColumn('pipedrive_deletes', 'deal_id', 'INTEGER'); // the deal it was on, so a send to some deals only takes theirs

// ---- Activities are a ticket's priorities, in order: the top open one is the ticket's next step. A priority card on the
// Weekly Priorities board is one activity placed in someone's week (its title, due date, checklist and completion are
// kept in step with the activity), and an activity's checklist is its subtasks. Next steps and card notes were folded in.
db.exec(`
CREATE TABLE IF NOT EXISTS activity_subtasks (
  id INTEGER PRIMARY KEY,
  task_id INTEGER NOT NULL REFERENCES ticket_tasks(id) ON DELETE CASCADE,
  text TEXT NOT NULL,
  done INTEGER NOT NULL DEFAULT 0,
  done_at TEXT,
  position INTEGER NOT NULL DEFAULT 0,
  created_by INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS activity_subtasks_task ON activity_subtasks(task_id);
CREATE INDEX IF NOT EXISTS ticket_tasks_order ON ticket_tasks(ticket_id, done, position);
`);
addColumn('priority_cards', 'activity_id', 'INTEGER REFERENCES ticket_tasks(id) ON DELETE SET NULL');
// A priority can be one subtask of its activity rather than the whole of it: the card then follows that subtask alone.
addColumn('priority_cards', 'subtask_id', 'INTEGER REFERENCES activity_subtasks(id) ON DELETE CASCADE');
addColumn('priority_cards', 'locked_rank', 'INTEGER'); // the activity's place on its ticket when the week's planning closed
// A priority left unfinished when its week ends rolls into the next week (rollUnfinished in routes/priorities.js).
addColumn('priority_cards', 'rolled_at', 'TEXT');    // on the card left behind: when it rolled. It stays as it stood that week.
addColumn('priority_cards', 'rolled_since', 'TEXT'); // on the card it rolled into: the week the priority was first set for
migrateToActivities();

db.exec(`
-- Marketing spend: money spent on marketing, as specific as it's known. Any of the links can be empty: an entry can be
-- for an event, a pipeline ticket, a person (usually a BD director), a territory or an account (organization), or just generic.
CREATE TABLE IF NOT EXISTS marketing_spend (
  id INTEGER PRIMARY KEY,
  spent_on TEXT NOT NULL,   -- YYYY-MM-DD
  amount REAL NOT NULL,
  description TEXT NOT NULL,
  category TEXT,
  vendor TEXT,
  event_id INTEGER REFERENCES events(id) ON DELETE SET NULL,
  ticket_id INTEGER REFERENCES tickets(id) ON DELETE SET NULL,
  user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  territory_id INTEGER REFERENCES territories(id) ON DELETE SET NULL,
  organization TEXT,
  note TEXT,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT
);
CREATE INDEX IF NOT EXISTS marketing_spend_date ON marketing_spend(spent_on);

-- Each person's priority accounts, in tiers (Tier 1, Tier 2, …: tiers, not a ranking), the pipeline tickets that matter at
-- each account, and their own ordered list of priority tickets picked from those.
CREATE TABLE IF NOT EXISTS priority_tiers (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  position INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS priority_tiers_user ON priority_tiers(user_id);
CREATE TABLE IF NOT EXISTS priority_accounts (
  id INTEGER PRIMARY KEY,
  tier_id INTEGER NOT NULL REFERENCES priority_tiers(id) ON DELETE CASCADE,
  name TEXT NOT NULL,       -- the agency, department or organization
  position INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS priority_account_tickets (
  account_id INTEGER NOT NULL REFERENCES priority_accounts(id) ON DELETE CASCADE,
  ticket_id INTEGER NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
  position INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (account_id, ticket_id)
);
CREATE TABLE IF NOT EXISTS priority_list_tickets (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  ticket_id INTEGER NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
  position INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (user_id, ticket_id)
);
`);
addColumn('priority_accounts', 'ticket_id', 'INTEGER REFERENCES tickets(id) ON DELETE SET NULL'); // a hidden ticket (type account) that holds the account's activities
addColumn('priority_accounts', 'strategy', 'TEXT'); // no longer used: moved to account_strategies
addColumn('priority_list_tickets', 'direct', 'INTEGER NOT NULL DEFAULT 0'); // no longer used: the priority list doesn't depend on accounts
// The owner's strategies for gaining a foothold at an account, top priority first, each with a status they write.
db.exec(`
CREATE TABLE IF NOT EXISTS account_strategies (
  id INTEGER PRIMARY KEY,
  account_id INTEGER NOT NULL REFERENCES priority_accounts(id) ON DELETE CASCADE,
  body TEXT NOT NULL,
  status TEXT,
  position INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS account_strategies_account ON account_strategies(account_id);
`);
// An account's one strategy from before becomes the first on its list. The old column is left as it was.
if (!getSettingRaw('account_strategies_split')) {
  db.transaction(() => {
    db.exec(`INSERT INTO account_strategies (account_id, body) SELECT a.id, a.strategy FROM priority_accounts a
      WHERE TRIM(COALESCE(a.strategy, '')) != '' AND NOT EXISTS (SELECT 1 FROM account_strategies s WHERE s.account_id = a.id)`);
    db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('account_strategies_split', '1')").run();
  })();
}

function migrateToActivities() {
  const hasTable = (t) => !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(t);
  const steps = db.prepare('SELECT * FROM ticket_steps ORDER BY ticket_id, is_next DESC, position, id DESC').all();
  const cards = db.prepare('SELECT * FROM priority_cards WHERE activity_id IS NULL ORDER BY week_start, id').all();
  const notes = db.prepare('SELECT * FROM card_notes ORDER BY created_at, id').all();
  if (!steps.length && !cards.length && !notes.length) return;
  // Rows made from sample (or reset-archived) rows go with them.
  const sample = hasTable('sample_rows');
  const archived = hasTable('archived_rows');
  const follow = (fromTbl, fromId, toTbl, toId) => {
    if (sample) db.prepare('INSERT INTO sample_rows (tbl, row_id) SELECT ?, ? WHERE EXISTS (SELECT 1 FROM sample_rows WHERE tbl = ? AND row_id = ?)').run(toTbl, toId, fromTbl, fromId);
    if (archived) db.prepare('INSERT INTO archived_rows (set_id, tbl, row_id) SELECT set_id, ?, ? FROM archived_rows WHERE tbl = ? AND row_id = ?').run(toTbl, toId, fromTbl, fromId);
  };
  const forget = (tbl, id) => {
    if (sample) db.prepare('DELETE FROM sample_rows WHERE tbl = ? AND row_id = ?').run(tbl, id);
    if (archived) db.prepare('DELETE FROM archived_rows WHERE tbl = ? AND row_id = ?').run(tbl, id);
  };
  const addTask = db.prepare(`INSERT INTO ticket_tasks (ticket_id, text, activity_type, due_date, done, done_at, assignee_id, created_by, created_at, position)
    VALUES (@ticket_id, @text, 'Task', @due_date, @done, @done_at, @assignee_id, @created_by, @created_at, 0)`);

  db.transaction(() => {
    // Next steps become the first activities on their ticket, the flagged one on top.
    const touched = new Set();
    const fromSteps = new Map(); // ticket id → its former steps' activity ids, in order
    steps.forEach((s) => {
      const id = addTask.run({ ticket_id: s.ticket_id, text: s.text, due_date: null, done: s.done, done_at: s.done_at, assignee_id: null, created_by: s.author_id, created_at: s.created_at }).lastInsertRowid;
      follow('ticket_steps', s.id, 'ticket_tasks', id);
      forget('ticket_steps', s.id);
      touched.add(s.ticket_id);
      fromSteps.set(s.ticket_id, [...(fromSteps.get(s.ticket_id) || []), id]);
    });
    db.prepare('DELETE FROM ticket_steps').run();

    // Each priority card becomes an activity on its ticket, its checklist the activity's subtasks.
    const firstAssignee = db.prepare('SELECT user_id FROM card_assignees WHERE card_id = ? ORDER BY position LIMIT 1');
    const ticketTitle = db.prepare('SELECT opportunity_title FROM tickets WHERE id = ?');
    const addSub = db.prepare('INSERT INTO activity_subtasks (task_id, text, done, done_at, position, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)');
    cards.forEach((c) => {
      const id = addTask.run({
        ticket_id: c.ticket_id, text: c.title || ticketTitle.get(c.ticket_id)?.opportunity_title || 'Priority', due_date: c.due_date,
        done: c.completed, done_at: c.completed ? c.updated_at : null, assignee_id: firstAssignee.get(c.id)?.user_id ?? null, created_by: c.created_by, created_at: c.created_at,
      }).lastInsertRowid;
      follow('priority_cards', c.id, 'ticket_tasks', id);
      let list = [];
      try { list = JSON.parse(c.checklist || '[]') || []; } catch { /* no checklist */ }
      list.forEach((i, n) => {
        const sub = addSub.run(id, String(i.text || ''), i.done ? 1 : 0, i.done ? c.updated_at : null, n, c.created_by, c.created_at).lastInsertRowid;
        follow('priority_cards', c.id, 'activity_subtasks', sub);
      });
      db.prepare('UPDATE priority_cards SET activity_id = ? WHERE id = ?').run(id, c.id);
      touched.add(c.ticket_id);
    });
    // Comments left on a priority card are now about its activity.
    db.prepare(`UPDATE ticket_comments SET target_type = 'activity', target_id = (SELECT activity_id FROM priority_cards WHERE id = ticket_comments.target_id)
      WHERE target_type = 'card' AND target_id IN (SELECT id FROM priority_cards WHERE activity_id IS NOT NULL)`).run();

    // Card notes (status updates) become comments on the card's activity; comments under a note become its replies.
    notes.forEach((n) => {
      const c = db.prepare('SELECT ticket_id, activity_id FROM priority_cards WHERE id = ?').get(n.card_id);
      if (!c) return;
      const id = db.prepare(`INSERT INTO ticket_comments (ticket_id, card_id, kind, body, author_id, created_at, updated_at, target_type, target_id)
        VALUES (?, ?, 'comment', ?, ?, ?, ?, 'activity', ?)`).run(c.ticket_id, n.card_id, n.body, n.author_id, n.created_at, n.updated_at, c.activity_id).lastInsertRowid;
      follow('card_notes', n.id, 'ticket_comments', id);
      forget('card_notes', n.id);
      db.prepare("UPDATE ticket_comments SET parent_id = ?, kind = 'reply', target_type = NULL, target_id = NULL WHERE target_type = 'note' AND target_id = ? AND parent_id IS NULL").run(id, n.id);
      db.prepare('UPDATE alerts SET comment_id = ?, note_id = NULL WHERE note_id = ?').run(id, n.id);
      db.prepare("UPDATE work_log SET kind = 'comment', ref_id = ? WHERE kind = 'note' AND ref_id = ?").run(id, n.id);
    });
    db.prepare('DELETE FROM card_notes').run();

    // Order each ticket touched: its former next steps as they were, then the other open activities soonest first, then
    // the done ones, latest first.
    const others = db.prepare(`SELECT id FROM ticket_tasks WHERE ticket_id = ? AND id NOT IN (SELECT value FROM json_each(?))
      ORDER BY done, due_date IS NULL, due_date, CASE WHEN done THEN done_at END DESC, id`);
    const isDone = db.prepare('SELECT done FROM ticket_tasks WHERE id = ?');
    const setPos = db.prepare('UPDATE ticket_tasks SET position = ? WHERE id = ?');
    touched.forEach((t) => {
      const first = (fromSteps.get(t) || []).filter((id) => !isDone.get(id).done);
      const rest = others.all(t, JSON.stringify(first)).map((k) => k.id);
      [...first, ...rest].forEach((id, i) => setPos.run(i, id));
    });
  })();
}

// ---- Lessons Learned. A lesson's id is its Lesson Learned number; AUTOINCREMENT keeps a deleted number from coming back.
// A retrospective sends its items here: retro_date is the retro's date, and source and source_id say which item it was.
db.exec(`
CREATE TABLE IF NOT EXISTS lessons (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  kind TEXT NOT NULL,   -- good (Good/Keep) | bad (Bad/Change)
  action TEXT NOT NULL, -- continue | change; bad is always change
  context TEXT,
  problem TEXT,
  solution TEXT,
  retro_date TEXT,      -- YYYY-MM-DD
  source TEXT NOT NULL DEFAULT 'manual', -- manual | retro
  source_id INTEGER,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS lessons_source ON lessons(source, source_id) WHERE source_id IS NOT NULL;
-- Tags for lessons, separate from labels: those are Pipedrive's, and a tag named like a Pipedrive label becomes that label.
CREATE TABLE IF NOT EXISTS lesson_tags (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL UNIQUE COLLATE NOCASE,
  tag_group TEXT NOT NULL,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS lesson_tag_links (
  lesson_id INTEGER NOT NULL REFERENCES lessons(id) ON DELETE CASCADE,
  tag_id INTEGER NOT NULL REFERENCES lesson_tags(id) ON DELETE CASCADE,
  PRIMARY KEY (lesson_id, tag_id)
);
`);
// Lessons used to have their own scope and stage. Tags do that job now; a lesson's stage carries over as a tag.
if (db.prepare('PRAGMA table_info(lessons)').all().some((c) => c.name === 'scope')) {
  db.transaction(() => {
    db.exec(`
      INSERT OR IGNORE INTO lesson_tags (name, tag_group) SELECT DISTINCT stage, 'Pipeline stages' FROM lessons WHERE stage IS NOT NULL;
      INSERT OR IGNORE INTO lesson_tag_links (lesson_id, tag_id) SELECT l.id, t.id FROM lessons l JOIN lesson_tags t ON t.name = l.stage COLLATE NOCASE;
      ALTER TABLE lessons DROP COLUMN stage;
      ALTER TABLE lessons DROP COLUMN scope;
    `);
  })();
}

// The Lessons Learned trend report: the latest one KIT generated, kept so the page shows it on return without asking
// Gemini again. One row per period choice would be more than anyone needs; the newest report replaces the last.
db.exec(`
CREATE TABLE IF NOT EXISTS lesson_trend_reports (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  from_date TEXT,            -- YYYY-MM-DD, or NULL for all time
  to_date TEXT,
  period TEXT NOT NULL,      -- month | quarter
  stats TEXT NOT NULL,       -- JSON: the counts per period, computed from the lessons
  report TEXT NOT NULL,      -- JSON: Gemini's assessment, in the fixed report schema
  model TEXT,
  generated_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  generated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
`);

// ---- Retrospectives. A retro's tickets and thumbs are anonymous: author_key and voter_key are keyed hashes (anonKey in
// auth.js) that only say "the same person" within one retro, and tickets keep no timestamps. Never store a user id on them.
db.exec(`
CREATE TABLE IF NOT EXISTS retro_boards (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  retro_date TEXT NOT NULL,  -- YYYY-MM-DD; becomes the retro date on its lessons
  template TEXT NOT NULL,
  stage TEXT NOT NULL DEFAULT 'brainstorm', -- brainstorm | actions | closed
  hide_notes INTEGER NOT NULL DEFAULT 0,    -- 1 until the lead reveals tickets
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL, -- the retro lead
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS retro_lanes (
  id INTEGER PRIMARY KEY,
  board_id INTEGER NOT NULL REFERENCES retro_boards(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  lean TEXT,                 -- good | bad; starts its lessons as Good/Keep or Bad/Change
  position INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS retro_notes (
  id INTEGER PRIMARY KEY AUTOINCREMENT, -- a lesson's source_id, so never reused
  board_id INTEGER NOT NULL REFERENCES retro_boards(id) ON DELETE CASCADE,
  lane_id INTEGER NOT NULL REFERENCES retro_lanes(id) ON DELETE CASCADE,
  text TEXT NOT NULL,
  author_key TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS retro_votes (
  note_id INTEGER NOT NULL REFERENCES retro_notes(id) ON DELETE CASCADE,
  voter_key TEXT NOT NULL,
  PRIMARY KEY (note_id, voter_key)
);
CREATE INDEX IF NOT EXISTS retro_lanes_board ON retro_lanes(board_id);
CREATE INDEX IF NOT EXISTS retro_notes_board ON retro_notes(board_id);
`);
// The lead's countdown, in epoch milliseconds so everyone's screen agrees to the second.
addColumn('retro_boards', 'timer_ends_at', 'INTEGER');
addColumn('retro_boards', 'timer_length', 'INTEGER'); // how long it was set for, in ms
// Merging. A merged ticket is a retro_notes row of its own with no author (author_key ''), and each ticket folded into it
// points at it here. The originals keep their words, lane and thumbs untouched, so unmerging just clears this. Nothing
// records who merged or when.
addColumn('retro_notes', 'merged_into', 'INTEGER REFERENCES retro_notes(id) ON DELETE CASCADE');
// 1 on a merged ticket's thumb that came across from one of its originals, 0 on one given to the merged ticket itself.
addColumn('retro_votes', 'carried', 'INTEGER NOT NULL DEFAULT 0');
db.exec('CREATE INDEX IF NOT EXISTS retro_notes_merged ON retro_notes(merged_into)');
// Where a ticket sits in its lane once someone has arranged it by hand. Null until then: those follow, in the order posted.
addColumn('retro_notes', 'position', 'INTEGER');


// ---- Pipedrive, in full: a home on tickets, contacts and contracts for everything a deal, person, organization, product
// and project holds, so the two stay the same.

// Won or lost is a deal's status in Pipedrive, apart from its stage (a deal can sit in an "Awarded" stage and still be
// open). Only a won ticket is a contract in Delivery. won_at / lost_at are when it closed.
addColumn('tickets', 'deal_status', "TEXT NOT NULL DEFAULT 'open'"); // open | won | lost
addColumn('tickets', 'won_at', 'TEXT');
addColumn('tickets', 'lost_at', 'TEXT');
// Where the deal came from, as Pipedrive records it: the origin (manually created, import, API…) and the channel.
addColumn('tickets', 'source_origin', 'TEXT');
addColumn('tickets', 'source_origin_id', 'TEXT');
addColumn('tickets', 'source_channel_id', 'TEXT');
// A deal deleted in Pipedrive is archived here (never deleted), and this says when.
addColumn('tickets', 'pipedrive_deleted_at', 'TEXT');
db.exec(`
-- Organizations (Pipedrive's), with everything Pipedrive keeps on one. Tickets and contacts point at them.
CREATE TABLE IF NOT EXISTS organizations (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  address TEXT,
  labels TEXT,            -- JSON array of label names
  website TEXT,
  linkedin TEXT,
  industry TEXT,
  annual_revenue TEXT,
  employee_count INTEGER,
  owner_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  people_count INTEGER,
  open_deals_count INTEGER,
  won_deals_count INTEGER,
  lost_deals_count INTEGER,
  pipedrive_id INTEGER UNIQUE,
  pipedrive_snapshot TEXT,
  pipedrive_pending INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT
);
-- Pipedrive's field definitions (deal, person, organization and project fields): custom fields and the built-in ones that
-- have options (labels, lost reasons, industries…). Refreshed on every pull, so a field or option added in Pipedrive
-- shows up in KIT on its own.
CREATE TABLE IF NOT EXISTS pipedrive_fields (
  entity TEXT NOT NULL,      -- deal | person | organization | project
  key TEXT NOT NULL,
  pipedrive_id INTEGER,
  name TEXT NOT NULL,
  field_type TEXT NOT NULL,  -- varchar, text, enum, set, date, double, monetary, phone, user, org, people, address…
  options TEXT,              -- JSON [{ id, label, color }] for enum and set fields
  position INTEGER NOT NULL DEFAULT 0,
  custom INTEGER NOT NULL DEFAULT 0,    -- made in Pipedrive by the company (edit_flag)
  important INTEGER NOT NULL DEFAULT 0, -- shown in Pipedrive's Summary section
  active INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (entity, key)
);
-- A deal's installments (Pipedrive's payment schedule): how much is due, and when.
CREATE TABLE IF NOT EXISTS ticket_installments (
  id INTEGER PRIMARY KEY,
  ticket_id INTEGER NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
  description TEXT,
  amount REAL NOT NULL DEFAULT 0,
  billing_date TEXT,
  pipedrive_id INTEGER,
  pipedrive_snapshot TEXT,
  pipedrive_pending INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS ticket_installments_ticket ON ticket_installments(ticket_id);
-- The phases of Pipedrive's Projects board (Kick-off, Planning, Implementation…), which a contract moves through.
CREATE TABLE IF NOT EXISTS delivery_phases (
  id INTEGER PRIMARY KEY,
  board_id INTEGER,
  name TEXT NOT NULL,
  position INTEGER NOT NULL DEFAULT 0,
  pipedrive_id INTEGER UNIQUE
);
-- A contract's plan: the tasks (with subtasks) and activities of its Pipedrive project.
CREATE TABLE IF NOT EXISTS delivery_tasks (
  id INTEGER PRIMARY KEY,
  program_id INTEGER NOT NULL REFERENCES delivery_programs(id) ON DELETE CASCADE,
  parent_id INTEGER REFERENCES delivery_tasks(id) ON DELETE CASCADE,
  kind TEXT NOT NULL DEFAULT 'task', -- task | activity
  title TEXT NOT NULL,
  description TEXT,
  activity_type TEXT,
  due_date TEXT,
  due_time TEXT,
  done INTEGER NOT NULL DEFAULT 0,
  done_at TEXT,
  assignee_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  position INTEGER NOT NULL DEFAULT 0,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  pipedrive_id INTEGER,
  pipedrive_snapshot TEXT,
  pipedrive_pending INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS delivery_tasks_program ON delivery_tasks(program_id, position);
-- Notes on a contract's project (Pipedrive project notes), two-way like deal notes.
CREATE TABLE IF NOT EXISTS delivery_notes (
  id INTEGER PRIMARY KEY,
  program_id INTEGER NOT NULL REFERENCES delivery_programs(id) ON DELETE CASCADE,
  body TEXT NOT NULL,
  author_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  pinned INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT,
  pipedrive_id INTEGER,
  pipedrive_pending INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS delivery_notes_program ON delivery_notes(program_id);
`);
addColumn('tickets', 'organization_id', 'INTEGER REFERENCES organizations(id) ON DELETE SET NULL');
// Contacts: Pipedrive's labels (JSON names), their organization, and the sync bookkeeping that lets edits go both ways.
addColumn('contacts', 'labels', 'TEXT');
addColumn('contacts', 'organization_id', 'INTEGER REFERENCES organizations(id) ON DELETE SET NULL');
addColumn('contacts', 'pipedrive_snapshot', 'TEXT');
addColumn('contacts', 'pipedrive_pending', 'INTEGER NOT NULL DEFAULT 0');
// Products: the rest of what a Pipedrive deal product carries, and the bookkeeping for two-way edits.
addColumn('ticket_products', 'tax', 'REAL NOT NULL DEFAULT 0');
addColumn('ticket_products', 'sum', 'REAL');
addColumn('ticket_products', 'billing_frequency', 'TEXT');
addColumn('ticket_products', 'billing_frequency_cycles', 'INTEGER');
addColumn('ticket_products', 'billing_start_date', 'TEXT');
addColumn('ticket_products', 'is_enabled', 'INTEGER NOT NULL DEFAULT 1');
addColumn('ticket_products', 'product_pipedrive_id', 'INTEGER'); // the catalog product
addColumn('ticket_products', 'pipedrive_snapshot', 'TEXT');
addColumn('ticket_products', 'pipedrive_pending', 'INTEGER NOT NULL DEFAULT 0');
// Contracts: the Pipedrive project each one is delivered as, with its overview (dates, phase, status, owner, labels).
addColumn('delivery_programs', 'pipedrive_project_id', 'INTEGER');
addColumn('delivery_programs', 'project_status', 'TEXT');   // open | completed | canceled, as Pipedrive has it
addColumn('delivery_programs', 'phase_id', 'INTEGER REFERENCES delivery_phases(id) ON DELETE SET NULL');
addColumn('delivery_programs', 'start_date', 'TEXT');
addColumn('delivery_programs', 'end_date', 'TEXT');
addColumn('delivery_programs', 'labels', 'TEXT');           // JSON array of project label names
addColumn('delivery_programs', 'owner_id', 'INTEGER REFERENCES users(id) ON DELETE SET NULL');
addColumn('delivery_programs', 'health_status', 'INTEGER');
addColumn('delivery_programs', 'project_archived_at', 'TEXT');
addColumn('delivery_programs', 'pipedrive_snapshot', 'TEXT');
addColumn('delivery_programs', 'pipedrive_pending', 'INTEGER NOT NULL DEFAULT 0');
// When the period of performance ends (YYYY-MM-DD). Set on the contract; when blank, the deal's "Period of Performance End"
// custom field stands in (see popEndOf in routes/delivery.js). An Active contract past it is flagged as likely delivered.
addColumn('delivery_programs', 'pop_end', 'TEXT');
addColumn('delivery_files', 'pipedrive_id', 'INTEGER');
addColumn('delivery_files', 'url', 'TEXT');
addColumn('pipedrive_deletes', 'project_id', 'INTEGER'); // for project items: the Pipedrive project they were on
// A deal whose ticket was deleted in KIT while deals were being sent is deleted in Pipedrive too (send = 1, with its title
// for the preview). Without it (every deal deleted before this, or with sending off) the deal is only kept out of KIT.
addColumn('pipedrive_deletes', 'send', 'INTEGER NOT NULL DEFAULT 0');
addColumn('pipedrive_deletes', 'title', 'TEXT');
// A ticket kept in KIT after its deal was deleted in Pipedrive: KIT's own now, so a send never makes a new deal for it.
addColumn('tickets', 'pipedrive_detached', 'INTEGER NOT NULL DEFAULT 0');
// A file kept in KIT after it was deleted in Pipedrive (an admin's choice when many go at once): KIT's own now, never sent back.
addColumn('ticket_files', 'pipedrive_detached', 'INTEGER NOT NULL DEFAULT 0');
addColumn('delivery_files', 'pipedrive_detached', 'INTEGER NOT NULL DEFAULT 0');
db.exec("DELETE FROM settings WHERE key = 'pipedrive_pull_file_deletes'"); // file deletions always sync now

// A shared field changed in both KIT and Pipedrive since the last pull: kept with both values until an admin picks a side
// (see services/pipedriveConflicts.js). Values are JSON.
db.exec(`
CREATE TABLE IF NOT EXISTS pipedrive_conflicts (
  id INTEGER PRIMARY KEY,
  kind TEXT NOT NULL,            -- deal | organization | person | activity | product | installment | project | project_task
  tbl TEXT NOT NULL,             -- the KIT table and row holding the field
  row_id INTEGER NOT NULL,
  field TEXT NOT NULL,           -- the shared field's key, as in the row's pipedrive_snapshot
  ticket_id INTEGER,
  title TEXT NOT NULL,
  kit_value TEXT,
  pipedrive_value TEXT,
  snapshot_value TEXT,           -- what both sides started from
  found_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (tbl, row_id, field)
);
`);
db.exec('CREATE UNIQUE INDEX IF NOT EXISTS delivery_programs_project ON delivery_programs(pipedrive_project_id) WHERE pipedrive_project_id IS NOT NULL');

// Won tickets, from before deal_status existed: Lost is lost; a ticket in Awarded, or with a contract in Delivery that isn't
// on hold, counts as won (a pull sets each Pipedrive deal's real status afterwards).
if (!getSettingRaw('deal_status_backfilled')) {
  db.transaction(() => {
    db.exec(`UPDATE tickets SET deal_status = 'lost', lost_at = COALESCE(done_at, updated_at) WHERE ticket_type = 'bid' AND pipeline_status = 'Lost'`);
    db.exec(`UPDATE tickets SET deal_status = 'won', won_at = COALESCE((SELECT awarded_at FROM delivery_programs p WHERE p.ticket_id = tickets.id), done_at, updated_at)
      WHERE ticket_type = 'bid' AND deal_status = 'open' AND (pipeline_status = 'Awarded'
        OR id IN (SELECT ticket_id FROM delivery_programs WHERE held_at IS NULL AND ticket_id IS NOT NULL))`);
    db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('deal_status_backfilled', '1')").run();
  })();
}
// Sending to Pipedrive used to be off unless an admin turned each kind on. Now everything syncs both ways on its own (in
// production), so the old per-kind settings are cleared once: every kind starts as Auto, and an admin can still turn any off.
if (!getSettingRaw('pipedrive_modes_reset_v2')) {
  db.prepare("DELETE FROM settings WHERE key = 'pipedrive_send_modes'").run();
  db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('pipedrive_modes_reset_v2', '1')").run();
}
// A fresh install starts with no sync, until an admin chooses a direction and approves its first sync. An install that
// had already synced deals before that choice existed carries on two way, as it was (set once, here).
if (!getSettingRaw('pipedrive_sync_direction') && db.prepare('SELECT 1 FROM tickets WHERE pipedrive_id IS NOT NULL LIMIT 1').get()) {
  db.prepare("INSERT INTO settings (key, value) VALUES ('pipedrive_sync_direction', 'both')").run();
}
// Delivery follows the deal's status now, not its stage: a ticket is a contract while it's won.
db.exec(`
DROP TRIGGER IF EXISTS delivery_on_award_insert;
DROP TRIGGER IF EXISTS delivery_on_award_update;
DROP TRIGGER IF EXISTS delivery_hold_on_unaward;
DROP TRIGGER IF EXISTS delivery_release_on_award;
DROP TRIGGER IF EXISTS delivery_hold_on_unwon; -- remade each start, so what counts as "nothing added" stays current
CREATE TRIGGER IF NOT EXISTS delivery_on_won_insert AFTER INSERT ON tickets
WHEN NEW.deal_status = 'won' AND NEW.ticket_type = 'bid'
BEGIN
  INSERT OR IGNORE INTO delivery_programs (ticket_id, name, organization, account_type, value, awarded_at)
  VALUES (NEW.id, NEW.opportunity_title, NEW.organization, NEW.account_type, NEW.value, COALESCE(NEW.won_at, datetime('now')));
END;
CREATE TRIGGER IF NOT EXISTS delivery_on_won_update AFTER UPDATE OF deal_status ON tickets
WHEN NEW.deal_status = 'won' AND OLD.deal_status IS NOT 'won' AND NEW.ticket_type = 'bid'
BEGIN
  INSERT OR IGNORE INTO delivery_programs (ticket_id, name, organization, account_type, value, awarded_at)
  VALUES (NEW.id, NEW.opportunity_title, NEW.organization, NEW.account_type, NEW.value, COALESCE(NEW.won_at, datetime('now')));
  UPDATE delivery_programs SET held_at = NULL, kept_at = NULL, awarded_at = COALESCE(NEW.won_at, awarded_at) WHERE ticket_id = NEW.id;
END;
CREATE TRIGGER IF NOT EXISTS delivery_hold_on_unwon AFTER UPDATE OF deal_status ON tickets
WHEN OLD.deal_status = 'won' AND NEW.deal_status IS NOT 'won' AND NEW.ticket_type = 'bid'
BEGIN
  DELETE FROM delivery_programs WHERE ticket_id = NEW.id AND pipedrive_project_id IS NULL AND ${NOTHING_ADDED}
    AND id NOT IN (SELECT program_id FROM delivery_tasks) AND id NOT IN (SELECT program_id FROM delivery_notes);
  UPDATE delivery_programs SET held_at = datetime('now'), kept_at = NULL WHERE ticket_id = NEW.id;
END;
UPDATE delivery_programs SET held_at = datetime('now') WHERE held_at IS NULL AND kept_at IS NULL
  AND ticket_id IN (SELECT id FROM tickets WHERE ticket_type = 'bid' AND deal_status IS NOT 'won');
-- Every won ticket has a contract (tickets won before Delivery existed, or whose contract was lost to an older rule).
INSERT OR IGNORE INTO delivery_programs (ticket_id, name, organization, account_type, value, awarded_at)
  SELECT id, opportunity_title, organization, account_type, value, COALESCE(won_at, done_at, datetime('now')) FROM tickets
  WHERE deal_status = 'won' AND ticket_type = 'bid' AND id NOT IN (SELECT ticket_id FROM delivery_programs WHERE ticket_id IS NOT NULL);
`);

const insertTeam = db.prepare('INSERT OR IGNORE INTO teams (name) VALUES (?)');
TEAMS.forEach((t) => insertTeam.run(t));

const insertSetting = db.prepare('INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)');
Object.entries(DEFAULT_SETTINGS).forEach(([k, v]) => insertSetting.run(k, v));

// ---- Funding and Pipedrive's installments are one list.
// Funding received on a contract and the installments on its deal (Pipedrive's payment schedule) are the same records,
// kept both ways: a funding entry recorded here goes on the deal as an installment (and to Pipedrive on the next send),
// and an installment pulled from Pipedrive becomes a funding entry on the contract. Billing entries are KIT's own.
// Deleting an installment takes its funding entry with it. When a deal was archived in Pipedrive (as opposed to deleted
// there, or archived here by hand) the ticket says so, and comes back when it's unarchived there.
addColumn('program_entries', 'installment_id', 'INTEGER REFERENCES ticket_installments(id) ON DELETE CASCADE');
addColumn('tickets', 'pipedrive_archived_at', 'TEXT');
// When the purchase order is expected, beside the projected close date. KIT's own: Pipedrive has no field for it.
addColumn('tickets', 'po_date', 'TEXT');
// The projected close date a ticket had when it was marked undetermined, so unmarking it brings the date back.
addColumn('tickets', 'win_date_before', 'TEXT');
// One-time: link what both sides already had. An installment and a funding entry on the same contract with the same
// amount and date are one record; what only one side had is copied to the other.
if (!db.prepare("SELECT 1 FROM settings WHERE key = 'funding_installments_linked'").get()) {
  db.transaction(() => {
    const used = new Set(db.prepare('SELECT installment_id FROM program_entries WHERE installment_id IS NOT NULL').all().map((x) => x.installment_id));
    const entries = db.prepare(`SELECT e.*, p.ticket_id FROM program_entries e JOIN delivery_programs p ON p.id = e.program_id
      WHERE e.kind = 'funding' AND e.installment_id IS NULL AND p.ticket_id IS NOT NULL ORDER BY e.id`).all();
    for (const e of entries) {
      const match = db.prepare('SELECT id FROM ticket_installments WHERE ticket_id = ? AND amount = ? AND billing_date = ? ORDER BY id').all(e.ticket_id, e.amount, e.entry_date)
        .find((i) => !used.has(i.id));
      const id = match ? match.id
        : db.prepare('INSERT INTO ticket_installments (ticket_id, description, amount, billing_date) VALUES (?, ?, ?, ?)').run(e.ticket_id, e.note, e.amount, e.entry_date).lastInsertRowid;
      used.add(id);
      db.prepare('UPDATE program_entries SET installment_id = ? WHERE id = ?').run(id, e.id);
    }
    db.prepare(`INSERT INTO program_entries (program_id, kind, amount, entry_date, note, installment_id)
      SELECT p.id, 'funding', i.amount, COALESCE(i.billing_date, date('now')), i.description, i.id FROM ticket_installments i JOIN delivery_programs p ON p.ticket_id = i.ticket_id
      WHERE i.amount > 0 AND i.id NOT IN (SELECT installment_id FROM program_entries WHERE installment_id IS NOT NULL)`).run();
    db.prepare("INSERT INTO settings (key, value) VALUES ('funding_installments_linked', '1')").run();
  })();
}
db.exec(`
CREATE INDEX IF NOT EXISTS program_entries_installment ON program_entries(installment_id);
-- An installment on a won deal is a funding entry on its contract: made with it, kept in step with it, gone with it.
CREATE TRIGGER IF NOT EXISTS funding_from_installment_insert AFTER INSERT ON ticket_installments
WHEN NEW.amount > 0 AND EXISTS (SELECT 1 FROM delivery_programs WHERE ticket_id = NEW.ticket_id)
BEGIN
  INSERT INTO program_entries (program_id, kind, amount, entry_date, note, installment_id)
  SELECT id, 'funding', NEW.amount, COALESCE(NEW.billing_date, date('now')), NEW.description, NEW.id FROM delivery_programs WHERE ticket_id = NEW.ticket_id;
END;
CREATE TRIGGER IF NOT EXISTS funding_from_installment_update AFTER UPDATE OF amount, billing_date, description, ticket_id ON ticket_installments
BEGIN
  DELETE FROM program_entries WHERE installment_id = NEW.id AND NEW.amount <= 0;
  UPDATE program_entries SET amount = NEW.amount, entry_date = COALESCE(NEW.billing_date, entry_date), note = NEW.description WHERE installment_id = NEW.id;
  INSERT INTO program_entries (program_id, kind, amount, entry_date, note, installment_id)
  SELECT id, 'funding', NEW.amount, COALESCE(NEW.billing_date, date('now')), NEW.description, NEW.id FROM delivery_programs
  WHERE ticket_id = NEW.ticket_id AND NEW.amount > 0 AND NOT EXISTS (SELECT 1 FROM program_entries WHERE installment_id = NEW.id);
END;
-- A deal won with installments already on it: they're the new contract's funding.
CREATE TRIGGER IF NOT EXISTS funding_from_installments_on_contract AFTER INSERT ON delivery_programs
BEGIN
  INSERT INTO program_entries (program_id, kind, amount, entry_date, note, installment_id)
  SELECT NEW.id, 'funding', i.amount, COALESCE(i.billing_date, date('now')), i.description, i.id FROM ticket_installments i
  WHERE i.ticket_id = NEW.ticket_id AND i.amount > 0 AND i.id NOT IN (SELECT installment_id FROM program_entries WHERE installment_id IS NOT NULL);
END;
`);

export function getSetting(key) {
  return db.prepare('SELECT value FROM settings WHERE key = ?').get(key)?.value ?? DEFAULT_SETTINGS[key];
}

export function setSetting(key, value) {
  db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, String(value));
}

// A ticket's strategy from before obstacles (one block of text) becomes its first entry: a strategy with no obstacle named. Once.
if (!getSetting('ticket_strategy_entries')) {
  db.transaction(() => {
    db.prepare("SELECT id, strategy, strategy_updated_by, strategy_updated_at FROM main.tickets t WHERE TRIM(COALESCE(strategy, '')) != '' AND NOT EXISTS (SELECT 1 FROM main.ticket_obstacles o WHERE o.ticket_id = t.id)").all()
      .forEach((t) => {
        const at = t.strategy_updated_at || new Date().toISOString().slice(0, 19).replace('T', ' ');
        const oid = db.prepare("INSERT INTO main.ticket_obstacles (ticket_id, body, created_by, created_at) VALUES (?, '', ?, ?)").run(t.id, t.strategy_updated_by ?? null, at).lastInsertRowid;
        db.prepare('INSERT INTO main.ticket_strategies (obstacle_id, body, created_by, created_at) VALUES (?, ?, ?, ?)').run(oid, t.strategy.trim(), t.strategy_updated_by ?? null, at);
      });
  })();
  setSetting('ticket_strategy_entries', '1');
}

db.exec(`
-- ---- Compensation: the BD Director bonus plan (the 3/2/1 plan) applied to each director's won deals.
-- A director's plan inputs for a plan year. Rates are percents of gross recognized revenue by contract year; left null,
-- the plan's defaults (3 / 2 / 1) apply. Goals are the director's own targets for the year, apart from booking targets.
CREATE TABLE IF NOT EXISTS comp_plans (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  plan_year INTEGER NOT NULL,
  base_salary REAL,
  rate_y1 REAL,
  rate_y2 REAL,
  rate_y3 REAL,
  revenue_goal REAL,  -- recognized revenue on their contracts, for the year
  bonus_goal REAL,    -- bonus earned, for the year
  eligible INTEGER NOT NULL DEFAULT 1, -- an active full-time employee: a payout is forfeited otherwise (plan §6.1)
  notes TEXT,
  updated_by INTEGER REFERENCES users(id),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (user_id, plan_year)
);
-- What the plan needs to know about a won deal beyond what Pipedrive carries: when contract year 1 starts and how long
-- the contract runs (read from the deal when blank), whether the bid had its CEO and VP of Finance sign-off (plan §3.2),
-- how its recognized revenue is counted, and whether it's left out of the plan.
CREATE TABLE IF NOT EXISTS comp_contracts (
  ticket_id INTEGER PRIMARY KEY REFERENCES tickets(id) ON DELETE CASCADE,
  start_date TEXT,        -- YYYY-MM-DD; null = the contract's start date, else the day the deal was won
  term_months INTEGER,    -- null = read from the deal's Expected Contract Term, else its dates
  approval TEXT,          -- approved | not_approved | null (not recorded)
  revenue_basis TEXT,     -- null (auto) | billed | straight: see server/compensation.js
  excluded INTEGER NOT NULL DEFAULT 0,
  notes TEXT,
  updated_by INTEGER REFERENCES users(id),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
-- A director's own projection of what they'll close in a future month, in place of the system's (their open pipeline
-- tickets dated that month, weighted by PWIN). Deleting the row goes back to the system's projection.
CREATE TABLE IF NOT EXISTS comp_projections (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  month TEXT NOT NULL,   -- YYYY-MM
  amount REAL NOT NULL,
  updated_by INTEGER REFERENCES users(id),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (user_id, month)
);
`);

// ---- Marketing tracking: lead source tags, what each marketing request is for, the dollars behind it, the opportunities
// tied to an event, meetings, and the leads Marketing feeds the team.

// Tags KIT keeps for good (they can't be deleted; an admin can rename them), in categories: Process (one per staffing event: RFI, Paper, SOW, ROM…), Source
// (the four lead sources, which share one color) and Other, where GOOGLE DEAL (we're integrating Google, but Google
// didn't bring the lead) sits with every ordinary tag. They're tags like any other, so a Pipedrive
// label of the same name takes one over on the next pull and it then syncs both ways.
addColumn('labels', 'kind', 'TEXT'); // lead | process | solution; null for ordinary tags
// 1 once a tag's label was deleted in Pipedrive: it stays a KIT tag and is never sent back as a new label.
addColumn('labels', 'pipedrive_gone', 'INTEGER NOT NULL DEFAULT 0');
// Each of these tags has a fixed key (the name KIT gave it), which is what the code knows it by. An admin can rename
// one (BD Pipeline › Settings › Tags): the key stays, and tagName() gives the name it goes by now, which is what tickets carry.
addColumn('labels', 'key', 'TEXT');
/** The name a built-in tag goes by now, from its fixed key. */
export const tagName = (key) => db.prepare('SELECT name FROM main.labels WHERE key = ?').get(key)?.name || key;
/** The fixed key of the built-in tag that goes by this name, or null for any other tag. */
export const tagKey = (name) => db.prepare('SELECT key FROM main.labels WHERE name = ? COLLATE NOCASE').get(String(name ?? ''))?.key || null;
const LEAD_TAG_KEYS = { event: 'Event Lead', google: 'Google Lead', marketing: 'Marketing Lead', bd: 'BD Lead' };
/** The lead source tags by source, each under the name it goes by now (read when used, so a rename is followed). */
export const LEAD_TAGS = Object.defineProperties({}, Object.fromEntries(Object.entries(LEAD_TAG_KEYS).map(([k, key]) => [k, { enumerable: true, get: () => tagName(key) }])));
/**
 * The tag that marks a Google deal, kept in step with the deal's Google Solution field (leads.js): Pipedrive's GOOGLE
 * DEAL label. This is its fixed key; googleDealTag() is the name it goes by now. It took over from a tag of KIT's own
 * called Google Solution, which was removed (off every ticket and out of the tag list) when GOOGLE DEAL took over.
 */
export const GOOGLE_DEAL_TAG = 'GOOGLE DEAL';
export const googleDealTag = () => tagName(GOOGLE_DEAL_TAG);
export const LEAD_TAG_COLOR = 'purple';
// Process tags say which staffing event a pursuit is in (RFI, Paper, Initial Gate, Final Gate, SOO, SOW, ROM, Proposal), one per
// event (src/lib/process.js). RFI is Pipedrive's label where it has one; the rest are KIT's. These are their keys.
export const PROCESS_TAGS = PROCESS_TAG_NAMES;
/** The category a tag is shown under: Process, Source (where the lead came from), or Other. */
export const tagCategory = (kind) => ({ process: 'process', lead: 'source' }[kind] || 'other');
// Where an admin has put a tag (BD Pipeline › Settings › Tags); null leaves it under the category its kind gives it.
addColumn('labels', 'category', 'TEXT'); // process | source | measurable (shown as Top Tags) | other
// A Pipedrive label renamed or deleted in KIT (admins, same place) is renamed or deleted in Pipedrive with the next send.
// pipedrive_name is the name Pipedrive has: a different name here is a rename waiting to go. A deleted label waits in
// label_deletes, which also keeps pulls from bringing it back.
addColumn('labels', 'pipedrive_name', 'TEXT');
db.exec(`
UPDATE main.labels SET pipedrive_name = name WHERE pipedrive_name IS NULL AND pipedrive_id IS NOT NULL;
CREATE TABLE IF NOT EXISTS main.label_deletes (
  pipedrive_id INTEGER PRIMARY KEY,
  name TEXT,
  deleted_at TEXT NOT NULL DEFAULT (datetime('now'))
);
`);
{
  // Each built-in tag is found by its key, whatever it's called now; one from before keys, by the name KIT gave it.
  const insert = db.prepare(`INSERT INTO main.labels (name, color, position, kind, key) VALUES (@name, @color, (SELECT COALESCE(MAX(position) + 1, 0) FROM main.labels), @kind, @name)`);
  const update = db.prepare(`UPDATE main.labels SET kind = @kind, key = @name, color = CASE WHEN pipedrive_id IS NULL AND @kind != 'process' THEN @color ELSE color END WHERE id = @id`);
  const keep = (t) => {
    const row = db.prepare('SELECT id FROM main.labels WHERE key = ?').get(t.name) || db.prepare('SELECT id FROM main.labels WHERE name = ? COLLATE NOCASE AND key IS NULL').get(t.name);
    if (row) update.run({ ...t, id: row.id }); else insert.run(t);
  };
  PROCESS_TAGS.forEach((name) => keep({ name, color: 'gray', kind: 'process' }));
  // Process tags from before staffing events (White Paper, RFP) become ordinary tags: tickets keep them, and they can be deleted.
  db.prepare(`UPDATE main.labels SET kind = NULL, key = NULL WHERE kind = 'process' AND (key IS NULL OR key NOT IN (${PROCESS_TAGS.map(() => '?').join(', ')}))`).run(...PROCESS_TAGS);
  Object.values(LEAD_TAG_KEYS).forEach((name) => keep({ name, color: LEAD_TAG_COLOR, kind: 'lead' }));
  // Top Tags (the 'measurable' category) holds Google Solution, Vehicle and Teaming: put there once, and an admin's to move after.
  if (!getSetting('top_tags_placed')) {
    db.prepare("UPDATE main.labels SET category = 'measurable' WHERE key = 'GOOGLE DEAL' OR lower(name) IN ('google deal', 'google solution', 'vehicle', 'teaming')").run();
    setSetting('top_tags_placed', '1');
  }
  // The tag GOOGLE DEAL took over from, KIT's own Google Solution, goes: off every ticket and out of the tag list, once.
  // If Pipedrive had been sent it as a label, that label is deleted there with the next send, like any tag deleted in KIT.
  if (!getSetting('google_solution_tag_removed')) {
    const old = db.prepare("SELECT * FROM main.labels WHERE key = 'Google Solution'").get()
      || db.prepare("SELECT * FROM main.labels WHERE name = 'Google Solution' COLLATE NOCASE AND key IS NULL").get();
    if (old) {
      db.transaction(() => {
        db.prepare(`UPDATE main.tickets SET labels = (SELECT json_group_array(j.value) FROM json_each(tickets.labels) j WHERE j.value != ? COLLATE NOCASE)
          WHERE json_valid(labels) AND EXISTS (SELECT 1 FROM json_each(tickets.labels) j WHERE j.value = ? COLLATE NOCASE)`).run(old.name, old.name);
        if (old.pipedrive_id) db.prepare('INSERT OR REPLACE INTO main.label_deletes (pipedrive_id, name) VALUES (?, ?)').run(old.pipedrive_id, old.pipedrive_name || old.name);
        db.prepare('DELETE FROM main.labels WHERE id = ?').run(old.id);
      })();
    }
    setSetting('google_solution_tag_removed', '1');
  }
  keep({ name: GOOGLE_DEAL_TAG, color: 'yellow', kind: 'solution' });
  // The tag reads Google Solution, like the deal field it's in step with; GOOGLE DEAL stays only as its fixed key. Done
  // once, the way an admin's rename is: tickets carrying it follow, and Pipedrive's label is renamed with the next send.
  if (!getSetting('google_deal_tag_renamed')) {
    const tag = db.prepare('SELECT * FROM main.labels WHERE key = ?').get(GOOGLE_DEAL_TAG);
    const to = 'Google Solution';
    if (tag && tag.name === GOOGLE_DEAL_TAG && !db.prepare('SELECT 1 FROM main.labels WHERE name = ? COLLATE NOCASE AND id != ?').get(to, tag.id)) {
      db.transaction(() => {
        db.prepare('UPDATE main.labels SET name = ? WHERE id = ?').run(to, tag.id);
        db.prepare(`UPDATE main.tickets SET labels = (SELECT json_group_array(CASE WHEN j.value = ? COLLATE NOCASE THEN ? ELSE j.value END) FROM json_each(tickets.labels) j)
          WHERE json_valid(labels) AND EXISTS (SELECT 1 FROM json_each(tickets.labels) j WHERE j.value = ? COLLATE NOCASE)`).run(tag.name, to, tag.name);
      })();
    }
    setSetting('google_deal_tag_renamed', '1');
  }
  // Teaming, in pink: an ordinary tag (it can be renamed, recolored or deleted), added once. One already there is left as it is.
  if (!getSetting('teaming_tag_added')) {
    db.prepare(`INSERT OR IGNORE INTO main.labels (name, color, position) VALUES ('Teaming', 'pink', (SELECT COALESCE(MAX(position) + 1, 0) FROM main.labels))`).run();
    setSetting('teaming_tag_added', '1');
  }
}
// Nothing already on a ticket is retagged: these are new options, and people choose which tickets get them.

// A marketing request says what it's for: an event, a pipeline or work ticket (and maybe one of its activities), or both.
// event_support_requests.ticket_id stays the work ticket Marketing makes when it takes the request.
addColumn('event_support_requests', 'for_ticket_id', 'INTEGER REFERENCES tickets(id) ON DELETE SET NULL');
addColumn('event_support_requests', 'activity_id', 'INTEGER REFERENCES ticket_tasks(id) ON DELETE SET NULL');
addColumn('event_support_requests', 'justification', 'TEXT');
addColumn('event_support_requests', 'purpose', 'TEXT'); // why we're at the event: brought in from the event's goal
// Marketing dollars point at the request they answered; through it, at the event and the opportunities.
addColumn('marketing_spend', 'request_id', 'INTEGER REFERENCES event_support_requests(id) ON DELETE SET NULL');
db.exec(`
-- Meetings: who we're meeting, when and where. Usually at an event; sometimes about a pipeline ticket. Everyone met is a CRM contact.
CREATE TABLE IF NOT EXISTS meetings (
  id INTEGER PRIMARY KEY,
  event_id INTEGER REFERENCES events(id) ON DELETE CASCADE,
  ticket_id INTEGER REFERENCES tickets(id) ON DELETE SET NULL,
  title TEXT NOT NULL,
  meeting_date TEXT NOT NULL,  -- YYYY-MM-DD
  meeting_time TEXT,           -- HH:MM
  place TEXT,
  notes TEXT,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT
);
CREATE INDEX IF NOT EXISTS meetings_event ON meetings(event_id);
CREATE TABLE IF NOT EXISTS meeting_people (
  meeting_id INTEGER NOT NULL REFERENCES meetings(id) ON DELETE CASCADE,
  contact_id INTEGER NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
  PRIMARY KEY (meeting_id, contact_id)
);
-- Who from the company is in the meeting.
CREATE TABLE IF NOT EXISTS meeting_users (
  meeting_id INTEGER NOT NULL REFERENCES meetings(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  PRIMARY KEY (meeting_id, user_id)
);
-- Files attached to a meeting: an agenda, a deck, read-aheads.
CREATE TABLE IF NOT EXISTS meeting_files (
  id INTEGER PRIMARY KEY,
  meeting_id INTEGER NOT NULL REFERENCES meetings(id) ON DELETE CASCADE,
  original_name TEXT NOT NULL,
  stored_name TEXT NOT NULL,
  mime_type TEXT,
  size INTEGER,
  uploaded_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
-- The opportunities and meetings a marketing request names.
CREATE TABLE IF NOT EXISTS marketing_request_tickets (
  request_id INTEGER NOT NULL REFERENCES event_support_requests(id) ON DELETE CASCADE,
  ticket_id INTEGER NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
  PRIMARY KEY (request_id, ticket_id)
);
CREATE TABLE IF NOT EXISTS marketing_request_meetings (
  request_id INTEGER NOT NULL REFERENCES event_support_requests(id) ON DELETE CASCADE,
  meeting_id INTEGER NOT NULL REFERENCES meetings(id) ON DELETE CASCADE,
  PRIMARY KEY (request_id, meeting_id)
);
-- Pipeline tickets tied to an event. sourced = the ticket came out of the event (the event is where the lead began);
-- otherwise the event supported an opportunity we already had.
CREATE TABLE IF NOT EXISTS ticket_events (
  ticket_id INTEGER NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
  event_id INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  sourced INTEGER NOT NULL DEFAULT 0,
  added_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (ticket_id, event_id)
);
-- The Close to closing (C2C) list on the BD Pipeline: every ticket that reaches Under Evaluation joins it, and others are
-- added by hand. A ticket stays on it when its deal closes. status is the hand-set standing (on_track, off_up, off_steady,
-- off_down); note_id is the note the row shows (null: the latest).
CREATE TABLE IF NOT EXISTS c2c_tickets (
  ticket_id INTEGER PRIMARY KEY REFERENCES tickets(id) ON DELETE CASCADE,
  status TEXT,
  note_id INTEGER REFERENCES ticket_comments(id) ON DELETE SET NULL,
  added_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
-- Leads Marketing feeds the team. Someone claims one by putting their name on it, and it becomes a pipeline ticket.
CREATE TABLE IF NOT EXISTS marketing_leads (
  id INTEGER PRIMARY KEY,
  title TEXT NOT NULL,
  organization TEXT,
  contact TEXT,          -- who to talk to, as free text
  details TEXT,
  value REAL,
  event_id INTEGER REFERENCES events(id) ON DELETE SET NULL,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  claimed_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  claimed_at TEXT,
  ticket_id INTEGER REFERENCES tickets(id) ON DELETE SET NULL,
  closed_at TEXT         -- set aside by Marketing without becoming a ticket
);
`);
// Several notes can be picked for a C2C row: note_ids is a JSON array of ticket_comments ids (it replaces note_id, kept for
// rows picked before). Empty or null: the row shows the latest note.
addColumn('c2c_tickets', 'note_ids', 'TEXT');
// A ticket taken off the C2C list keeps its row, marked removed, so it isn't pulled straight back in. removed_stage is the
// stage it was in then ("pipeline id:stage"), cleared once it's seen anywhere else: it returns when it reaches a stage that
// belongs on the list other than by still sitting in that one, or when someone adds it again.
addColumn('c2c_tickets', 'removed_at', 'TEXT');
addColumn('c2c_tickets', 'removed_stage', 'TEXT');
// How the deal is expected to come out, set by hand: win, tossup or loss (null: not set).
addColumn('c2c_tickets', 'expectation', 'TEXT');
// C2C notes: the status notes written for the Close to closing list. They're their own thing, not the ticket's comments
// or notes: they aren't in the ticket's timeline and never go to Pipedrive. They're kept in the ticket's Strategy pane
// (the C2C Notes tab) and shown on its row of the list: the latest, unless some are picked (c2c_tickets.note_ids, now ids
// of these).
db.exec(`CREATE TABLE IF NOT EXISTS c2c_notes (
  id INTEGER PRIMARY KEY,
  ticket_id INTEGER NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
  body TEXT NOT NULL,
  author_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT
);
CREATE INDEX IF NOT EXISTS c2c_notes_ticket ON c2c_notes(ticket_id);`);
// Once: status notes used to be the ticket's own comments and notes. Each row's status note as it showed then (the ones
// picked for it, else its latest) is copied into c2c_notes, with its author and dates, and the picks follow the copies.
// The originals stay in the ticket's timeline as the comments and notes they are.
if (!getSettingRaw('c2c_notes_split')) {
  db.transaction(() => {
    const own = db.prepare(`SELECT id, body, author_id, created_at, updated_at FROM ticket_comments
      WHERE ticket_id = ? AND parent_id IS NULL AND kind IN ('comment', 'note') AND (target_type IS NULL OR target_type IN ('activity', 'subtask'))
      ORDER BY created_at DESC, id DESC`);
    const copy = db.prepare('INSERT INTO c2c_notes (ticket_id, body, author_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?)');
    db.prepare('SELECT ticket_id, note_id, note_ids FROM c2c_tickets').all().forEach((c) => {
      const notes = own.all(c.ticket_id);
      let ids = null;
      try { ids = JSON.parse(c.note_ids); } catch { /* none picked */ }
      const picked = (Array.isArray(ids) ? ids.map(Number) : c.note_id ? [c.note_id] : []).map((id) => notes.find((n) => n.id === id)).filter(Boolean);
      // Oldest first, so the copies' ids run in the order the notes were written.
      const made = (picked.length ? picked : notes.slice(0, 1)).sort((a, b) => a.id - b.id)
        .map((n) => copy.run(c.ticket_id, n.body, n.author_id, n.created_at, n.updated_at ?? null).lastInsertRowid);
      db.prepare('UPDATE c2c_tickets SET note_id = NULL, note_ids = ? WHERE ticket_id = ?').run(picked.length ? JSON.stringify(made) : null, c.ticket_id);
    });
    db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('c2c_notes_split', '1')").run();
  })();
}
// Recent actions someone can undo from their Alerts page (see server/actions.js): undo is the request that reverses the
// action, guard what the record looked like right after it.
db.exec(`CREATE TABLE IF NOT EXISTS user_actions (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  ticket_id INTEGER REFERENCES tickets(id) ON DELETE CASCADE,
  summary TEXT NOT NULL,
  undo TEXT NOT NULL,
  guard TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  undone_at TEXT
);
CREATE INDEX IF NOT EXISTS user_actions_user ON user_actions (user_id, created_at);`);
addColumn('meetings', 'objectives', 'TEXT'); // what we want out of the meeting
// ---- Staffing events (ticket_process_steps, once called milestones) and the SSAC list (Staffing & Solution Architect Coordination).
// step_date is the event's due date. criticality: critical | moderate | queued | available. fields: JSON of the event's blocks
// of work as text, keyed as in src/lib/process.js (documents for a block are ticket_files with process_field set).
// completed_at marks it done, which takes it off the SSAC list. sac_rank is its place on the master SSAC list, set by team
// leads; sac_ranks holds each person's own order of the events on their tickets.
{
  const firstTime = !db.prepare('PRAGMA table_info(ticket_process_steps)').all().some((c) => c.name === 'completed_at');
  addColumn('ticket_process_steps', 'criticality', "TEXT NOT NULL DEFAULT 'queued'");
  addColumn('ticket_process_steps', 'fields', 'TEXT');
  addColumn('ticket_process_steps', 'completed_at', 'TEXT');
  addColumn('ticket_process_steps', 'completed_by', 'INTEGER REFERENCES users(id) ON DELETE SET NULL');
  addColumn('ticket_process_steps', 'sac_rank', 'INTEGER');
  // The Solution Architect Response: what the architect writes back (sa_notes) and where they landed (sa_response: approve,
  // deny or more_info). Its links and documents are ticket_files with process_field 'sa_response'.
  addColumn('ticket_process_steps', 'sa_notes', 'TEXT');
  addColumn('ticket_process_steps', 'sa_response', 'TEXT');
  // Who ticked the response (approve, deny or need more info): on an Initial Gate Review they approve on behalf of the named architect.
  addColumn('ticket_process_steps', 'sa_response_by', 'INTEGER REFERENCES users(id) ON DELETE SET NULL');
  // An Initial Gate Review's qualification checklist: JSON of its answers, keyed as QUALIFICATION in src/lib/process.js (yes or
  // no for the gates, 1 to 5 for the scored tests). Its links and documents are ticket_files with process_field
  // 'qualification'; the Request's (BD Notes') are 'request'.
  addColumn('ticket_process_steps', 'qualification', 'TEXT');
  // An Initial Gate Review's decision is worked out from its answers; gate_override ('approved' or 'denied') is a BD lead's or
  // Exec Ldr's hand on it, and gate_override_by who set it.
  // draft: an Initial Gate Review still being filled in. It isn't on the SSAC list and the ticket isn't tagged for it until
  // it's submitted.
  addColumn('ticket_process_steps', 'draft', 'INTEGER NOT NULL DEFAULT 0');
  addColumn('ticket_process_steps', 'gate_override', 'TEXT');
  addColumn('ticket_process_steps', 'gate_override_by', 'INTEGER REFERENCES users(id) ON DELETE SET NULL');
  addColumn('ticket_files', 'process_field', 'TEXT');
  // When the work is asked for by. NULL follows the due date (step_date); set, it's a date of its own that moving the due date leaves alone.
  addColumn('ticket_process_steps', 'requested_date', 'TEXT');
  // Milestones recorded before were a record of what had happened: those dated before today (or undated) count as done, so
  // only ones still ahead join the SSAC list.
  if (firstTime) db.exec(`UPDATE ticket_process_steps SET completed_at = created_at WHERE step_date IS NULL OR step_date < date('now')`);
  db.exec(`UPDATE ticket_process_steps SET step_type = 'Statement of Work' WHERE step_type = 'SOW';
    UPDATE ticket_process_steps SET step_type = 'Rough Order of Magnitude' WHERE step_type = 'ROM';
    CREATE TABLE IF NOT EXISTS sac_ranks (
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      step_id INTEGER NOT NULL REFERENCES ticket_process_steps(id) ON DELETE CASCADE,
      position INTEGER NOT NULL,
      PRIMARY KEY (user_id, step_id)
    );`);
  // Staffing events' sections were replaced with the real ones: text written under a section that's gone moves to the section
  // that took its place (after anything already there), or into the Request under the old section's name; documents follow
  // it, or become the event's other documents.
  const current = new Map(STAFFING_EVENTS.map((e) => [e.type, new Set(e.fields.map(([k]) => k))]));
  const stale = db.prepare("SELECT id, step_type, fields, notes FROM ticket_process_steps WHERE fields IS NOT NULL AND fields NOT IN ('', '{}')").all()
    .filter((p) => current.has(p.step_type) && Object.keys(JSON.parse(p.fields || '{}')).some((k) => !current.get(p.step_type).has(k)));
  const moveFiles = db.prepare('UPDATE ticket_files SET process_field = ? WHERE process_step_id = ? AND process_field = ?');
  db.transaction(() => {
    stale.forEach((p) => {
      const fields = JSON.parse(p.fields);
      const map = EARLIER_FIELDS[p.step_type] || {};
      let notes = p.notes || '';
      Object.keys(fields).filter((k) => !current.get(p.step_type).has(k)).forEach((k) => {
        const [to, label] = map[k] || [null, k];
        const text = String(fields[k] || '').trim();
        delete fields[k];
        if (!text) return;
        if (to) fields[to] = fields[to] ? `${fields[to]}\n\n${text}` : text;
        else notes = `${notes ? `${notes}\n\n` : ''}${label}:\n${text}`;
      });
      db.prepare('UPDATE ticket_process_steps SET fields = ?, notes = ? WHERE id = ?').run(JSON.stringify(fields), notes, p.id);
    });
    // Documents answering a section that's gone (whether or not the event had text).
    db.prepare('SELECT DISTINCT f.process_step_id AS id, f.process_field AS field, p.step_type FROM ticket_files f JOIN ticket_process_steps p ON p.id = f.process_step_id WHERE f.process_field IS NOT NULL').all()
      .filter((f) => current.has(f.step_type) && !current.get(f.step_type).has(f.field))
      .forEach((f) => moveFiles.run(EARLIER_FIELDS[f.step_type]?.[f.field]?.[0] ?? null, f.id, f.field));
  })();
}

/** Whether an admin has stopped people creating pipeline tickets in KIT. Deals pulled from Pipedrive still come in. */
export const pipelineTicketsClosed = () => getSetting('pipeline_tickets_closed') === '1';
export const PIPELINE_TICKETS_CLOSED = 'An admin has turned off creating new pipeline tickets.';

/** Set someone's teams to `teamIds`. Teams they keep keep their role (member or lead); new ones start as member. Unknown ids are dropped. */
export function setUserTeams(userId, teamIds) {
  const known = new Set(db.prepare('SELECT id FROM teams').all().map((t) => t.id));
  const ids = [...new Set((teamIds || []).map(Number))].filter((id) => known.has(id));
  db.transaction(() => {
    db.prepare('DELETE FROM user_teams WHERE user_id = ? AND team_id NOT IN (SELECT value FROM json_each(?))').run(userId, JSON.stringify(ids));
    const ins = db.prepare('INSERT OR IGNORE INTO user_teams (user_id, team_id) VALUES (?, ?)');
    ids.forEach((id) => ins.run(userId, id));
    // An account waiting to be activated gets its approval's teams on sign-up, so keep that approval in step.
    db.prepare(`UPDATE approved_accounts SET team_ids = ? WHERE email = (SELECT email FROM users WHERE id = ? AND pending_activation = 1)`)
      .run(JSON.stringify(ids), userId);
  })();
}

/** Make someone a member or the lead of one of their teams. Returns false if they aren't on that team. */
export function setTeamRole(userId, teamId, role) {
  return db.prepare('UPDATE user_teams SET role = ? WHERE user_id = ? AND team_id = ?')
    .run(role === 'lead' ? 'lead' : 'member', userId, teamId).changes > 0;
}

/** The BD directors' user ids, as SQL: people on BD who count in BD's numbers (the BD Team page's "BD numbers" switch). */
export const BD_DIRECTOR_IDS = `SELECT ut.user_id FROM user_teams ut JOIN teams t ON t.id = ut.team_id WHERE t.name = 'BD' AND ut.in_numbers = 1`;

/** Switch what someone's place on a team counts toward (in_numbers, in_priorities, in_travel). False if they aren't on it. */
export const MEMBERSHIP_FLAGS = ['in_numbers', 'in_priorities', 'in_travel'];
export function setMembershipFlags(userId, teamId, flags) {
  const set = MEMBERSHIP_FLAGS.filter((k) => k in (flags || {}));
  if (!set.length) return !!db.prepare('SELECT 1 FROM user_teams WHERE user_id = ? AND team_id = ?').get(userId, teamId);
  return db.prepare(`UPDATE user_teams SET ${set.map((k) => `${k} = @${k}`).join(', ')} WHERE user_id = @userId AND team_id = @teamId`)
    .run({ userId, teamId, ...Object.fromEntries(set.map((k) => [k, flags[k] ? 1 : 0])) }).changes > 0;
}

// One-time clean-up (November 2026): the first Pipedrive sync put every deal owner on BD. Adam Lurie isn't BD, so he
// comes off it, and off the pending approval that would put him back on when he activates. Anything else about who
// counts in what is set with the switches on BD Team.
if (getSetting('bd_cleanup_2026_11') !== '1') {
  const bd = db.prepare("SELECT id FROM teams WHERE name = 'BD'").get()?.id;
  if (bd) {
    db.transaction(() => {
      for (const u of db.prepare("SELECT id, email FROM users WHERE lower(first_name) = 'adam' AND lower(last_name) = 'lurie'").all()) {
        db.prepare('DELETE FROM user_teams WHERE user_id = ? AND team_id = ?').run(u.id, bd);
        db.prepare("UPDATE approved_accounts SET team_ids = (SELECT json_group_array(value) FROM json_each(team_ids) WHERE value != ?) WHERE email = ? AND json_valid(team_ids)")
          .run(bd, u.email);
      }
      setSetting('bd_cleanup_2026_11', '1');
    })();
  }
}

export const isTeamLead = (userId, teamId) => !!db.prepare("SELECT 1 FROM user_teams WHERE user_id = ? AND team_id = ? AND role = 'lead'").get(userId, teamId);

/**
 * Add each person's teams and territories to user rows (matched on `id`): teams [{ id, name, role, in_numbers,
 * in_priorities, in_travel }] by name,
 * team_ids, team_name (every team, "BD, Marketing", for display), and territories [{ id, name }] in list order.
 */
export function withTeams(rows) {
  const list = Array.isArray(rows) ? rows : [rows];
  const ids = JSON.stringify(list.filter(Boolean).map((u) => u.id));
  const byUser = new Map();
  const terrByUser = new Map();
  if (ids !== '[]') {
    db.prepare(`SELECT ut.user_id, ut.role, ut.in_numbers, ut.in_priorities, ut.in_travel, t.id, t.name FROM user_teams ut JOIN teams t ON t.id = ut.team_id
      WHERE ut.user_id IN (SELECT value FROM json_each(?)) ORDER BY t.name`).all(ids)
      .forEach(({ user_id, ...t }) => byUser.set(user_id, [...(byUser.get(user_id) || []),
        { ...t, in_numbers: !!t.in_numbers, in_priorities: !!t.in_priorities, in_travel: !!t.in_travel }]));
    db.prepare(`SELECT ut.user_id, t.id, t.name FROM user_territories ut JOIN territories t ON t.id = ut.territory_id
      WHERE ut.user_id IN (SELECT value FROM json_each(?)) ORDER BY t.position, t.name`).all(ids)
      .forEach(({ user_id, id, name }) => terrByUser.set(user_id, [...(terrByUser.get(user_id) || []), { id, name }]));
  }
  const out = list.map((u) => {
    if (!u) return u;
    const { team_id, ...rest } = u; // users.team_id is a leftover from one-team-per-person; never pass it on.
    const teams = byUser.get(u.id) || [];
    return { ...rest, teams, team_ids: teams.map((t) => t.id), team_name: teams.map((t) => t.name).join(', ') || null, territories: terrByUser.get(u.id) || [] };
  });
  return Array.isArray(rows) ? out : out[0];
}

/** Admins and the BD team's leads run BD's setup: the territory list, who covers which, and booking targets. */
export function canManageBd(user) {
  if (!user) return false;
  if (user.role === 'admin') return true;
  return !!db.prepare(`SELECT 1 FROM user_teams ut JOIN teams t ON t.id = ut.team_id
    WHERE ut.user_id = ? AND ut.role = 'lead' AND t.name = 'BD'`).get(user.id);
}

/** Set the territories someone covers. Unknown ids are dropped. */
export function setUserTerritories(userId, territoryIds) {
  const ids = JSON.stringify([...new Set((territoryIds || []).map(Number))]);
  db.transaction(() => {
    db.prepare('DELETE FROM user_territories WHERE user_id = ? AND territory_id NOT IN (SELECT value FROM json_each(?))').run(userId, ids);
    db.prepare('INSERT OR IGNORE INTO user_territories (user_id, territory_id) SELECT ?, id FROM territories WHERE id IN (SELECT value FROM json_each(?))').run(userId, ids);
  })();
}

/**
 * Who a new pipeline ticket belongs to when nobody says: its creator as BD director if they're one (BD_DIRECTOR_IDS), and the territory
 * its account type maps to, else the creator's only territory.
 */
export function defaultAssignment(userId, accountType) {
  const onBd = !!db.prepare(`SELECT 1 FROM (${BD_DIRECTOR_IDS}) WHERE user_id = ?`).get(userId);
  const byType = { Army: 'Army', 'Air Force': 'USAF/USSF', 'Navy / Marine': 'Navy/USMC' }[accountType];
  const mapped = byType && db.prepare('SELECT id FROM territories WHERE name = ?').get(byType);
  const own = db.prepare('SELECT territory_id FROM user_territories WHERE user_id = ?').all(userId);
  return { bd_director_id: onBd ? userId : null, territory_id: mapped?.id ?? (own.length === 1 ? own[0].territory_id : null) };
}

export const json = {
  parse: (s, fallback) => {
    try { return s == null ? fallback : JSON.parse(s); } catch { return fallback; }
  },
  str: (v) => JSON.stringify(v ?? null),
};

// ---- Playbooks: a team's expectations and guidance, in sections written in markdown. Every team has one; its battle
// rhythm is a section of its own (kind 'rhythm') that stays at the top and can't be deleted. Admins and the team's
// leads write them (canEditPlaybook); everyone reads them.
db.exec(`
CREATE TABLE IF NOT EXISTS playbooks (
  team_id INTEGER PRIMARY KEY REFERENCES teams(id) ON DELETE CASCADE,
  tagline TEXT,
  version TEXT,
  workflow_image TEXT, -- a diagram shown by the page's Workflow button, as a path under public/
  updated_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  updated_at TEXT
);
CREATE TABLE IF NOT EXISTS playbook_sections (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  team_id INTEGER NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
  kind TEXT NOT NULL DEFAULT 'section', -- rhythm | section
  position INTEGER NOT NULL DEFAULT 0,
  title TEXT NOT NULL,
  body TEXT NOT NULL DEFAULT '',        -- markdown
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  updated_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS playbook_sections_rhythm ON playbook_sections(team_id) WHERE kind = 'rhythm';
CREATE INDEX IF NOT EXISTS playbook_sections_team ON playbook_sections(team_id, position);
`);

/** Admins and a team's leads write that team's playbook. */
export function canEditPlaybook(user, teamId) {
  if (!user) return false;
  if (user.role === 'admin') return true;
  return !!db.prepare("SELECT 1 FROM user_teams WHERE user_id = ? AND team_id = ? AND role = 'lead'").get(user.id, teamId);
}

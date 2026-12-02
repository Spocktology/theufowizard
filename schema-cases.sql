-- TheUFOWizard case intake schema (Phase 1: text submissions)
-- Apply:  npx wrangler d1 execute theufowizard-cases --remote --file=schema-cases.sql

CREATE TABLE IF NOT EXISTS cases (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  case_number TEXT UNIQUE NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT,

  -- the sighting
  sighting_datetime TEXT,          -- when it happened (free text or ISO)
  location_text TEXT,
  latitude REAL,
  longitude REAL,
  direction TEXT,
  duration TEXT,
  object_description TEXT,
  account TEXT NOT NULL,           -- the witness narrative

  -- optional contact (NULL = anonymous)
  contact_name TEXT,
  contact_email TEXT,
  contact_phone TEXT,
  may_contact INTEGER DEFAULT 0,   -- 1 if witness consents to follow-up

  -- case management
  disposition TEXT NOT NULL DEFAULT 'new',
  investigator_notes TEXT,

  -- abuse control (never store raw IP)
  submitter_ip_hash TEXT,
  user_agent TEXT
);

CREATE INDEX IF NOT EXISTS idx_cases_disposition ON cases(disposition);
CREATE INDEX IF NOT EXISTS idx_cases_created ON cases(created_at);

-- Phase 2 will add a case_files table for R2-stored evidence.

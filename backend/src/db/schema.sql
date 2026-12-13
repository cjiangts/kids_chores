-- Sequences for auto-increment IDs
CREATE SEQUENCE IF NOT EXISTS decks_id_seq;
CREATE SEQUENCE IF NOT EXISTS cards_id_seq;
CREATE SEQUENCE IF NOT EXISTS sessions_id_seq;
CREATE SEQUENCE IF NOT EXISTS session_results_id_seq;
CREATE SEQUENCE IF NOT EXISTS point_events_id_seq;
CREATE SEQUENCE IF NOT EXISTS pending_off_app_chores_id_seq;

-- Flashcard decks
CREATE TABLE IF NOT EXISTS decks (
  id INTEGER PRIMARY KEY DEFAULT nextval('decks_id_seq'),
  name VARCHAR NOT NULL,
  tags VARCHAR[],
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- Flashcards
CREATE TABLE IF NOT EXISTS cards (
  id INTEGER PRIMARY KEY DEFAULT nextval('cards_id_seq'),
  deck_id INTEGER,
  front VARCHAR NOT NULL,
  back VARCHAR NOT NULL,
  skip_practice BOOLEAN NOT NULL DEFAULT FALSE,
  thumb_down_count INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- Legacy EMA fields are no longer read. They deliberately remain in existing
-- databases: dropping a DuckDB table column can fail when a view depends on
-- that table. Physical removal is handled only by the one-time backup ZIP
-- rebuild migration (backend/scripts/migrate_drop_legacy_card_ema_backup_zip.py).

-- Quiz sessions
CREATE TABLE IF NOT EXISTS sessions (
  id INTEGER PRIMARY KEY DEFAULT nextval('sessions_id_seq'),
  type VARCHAR NOT NULL,  -- deck_category key
  planned_count INTEGER,
  retry_count INTEGER NOT NULL DEFAULT 0,
  retry_total_response_ms BIGINT NOT NULL DEFAULT 0,
  retry_best_rety_correct_count INTEGER NOT NULL DEFAULT 0,
  practice_mode VARCHAR NOT NULL DEFAULT 'na',
  delivery_mode VARCHAR NOT NULL DEFAULT 'online' CHECK (delivery_mode IN ('online', 'sheet')),
  started_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  completed_at TIMESTAMP
);

-- Session results
CREATE TABLE IF NOT EXISTS session_results (
  id INTEGER PRIMARY KEY DEFAULT nextval('session_results_id_seq'),
  session_id INTEGER NOT NULL,
  card_id INTEGER NOT NULL,
  correct INTEGER NOT NULL, -- 1=right first pass, -1=still wrong, <=-2=wrong first then fixed in retry round abs(correct)-1
  response_time_ms INTEGER,
  timestamp TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS type4_result_item (
  result_id INTEGER PRIMARY KEY,
  prompt VARCHAR NOT NULL,
  answer VARCHAR NOT NULL,
  distractor_answers VARCHAR[] NOT NULL DEFAULT [],
  submitted_answers VARCHAR[] NOT NULL DEFAULT [],
  submitted_grades INTEGER[] NOT NULL DEFAULT []
);

CREATE TABLE IF NOT EXISTS type1_result_item (
  result_id INTEGER PRIMARY KEY,
  distractor_answers VARCHAR[] NOT NULL DEFAULT [],
  submitted_answers VARCHAR[] NOT NULL DEFAULT [],
  submitted_grades INTEGER[] NOT NULL DEFAULT []
);

-- Type-III recording audio metadata (actual audio files are stored on disk)
CREATE TABLE IF NOT EXISTS lesson_reading_audio (
  result_id INTEGER PRIMARY KEY,
  file_name VARCHAR NOT NULL,
  mime_type VARCHAR,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- Persisted printable math sheets built from type-IV generator decks
CREATE SEQUENCE IF NOT EXISTS type4_print_sheets_id_seq;

CREATE TABLE IF NOT EXISTS type4_print_sheets (
  id INTEGER PRIMARY KEY DEFAULT nextval('type4_print_sheets_id_seq'),
  category_key VARCHAR NOT NULL,
  layout_json VARCHAR NOT NULL,
  seed_base BIGINT NOT NULL,
  status VARCHAR NOT NULL DEFAULT 'preview',  -- 'preview', 'pending', 'done'
  incorrect_count INTEGER DEFAULT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  completed_at TIMESTAMP
);

-- Persisted printable Chinese writing sheets built from sheet builder
CREATE SEQUENCE IF NOT EXISTS type2_chinese_print_sheets_id_seq;

CREATE TABLE IF NOT EXISTS type2_chinese_print_sheets (
  id INTEGER PRIMARY KEY DEFAULT nextval('type2_chinese_print_sheets_id_seq'),
  category_key VARCHAR NOT NULL,
  layout_json VARCHAR NOT NULL,
  status VARCHAR NOT NULL DEFAULT 'preview',  -- 'preview', 'pending', 'done'
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  completed_at TIMESTAMP
);

-- Kid-local opted-in deck categories (controls which manage buttons show in admin UI)
CREATE TABLE IF NOT EXISTS deck_category_opt_in (
  category_key VARCHAR PRIMARY KEY,
  is_opted_in BOOLEAN NOT NULL DEFAULT FALSE,
  session_card_count INTEGER NOT NULL DEFAULT 0,
  include_orphan BOOLEAN NOT NULL DEFAULT TRUE,
  drill_speed_cutoff_ms INTEGER,
  task_delivery_mode VARCHAR NOT NULL DEFAULT 'online' CHECK (task_delivery_mode IN ('online', 'sheet')),
  parent_review_required BOOLEAN NOT NULL DEFAULT FALSE,
  speed_drill_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  cards_per_point INTEGER NOT NULL DEFAULT 10 CHECK (cards_per_point > 0)
);

ALTER TABLE deck_category_opt_in ADD COLUMN IF NOT EXISTS parent_review_required BOOLEAN DEFAULT FALSE;
ALTER TABLE deck_category_opt_in ADD COLUMN IF NOT EXISTS speed_drill_enabled BOOLEAN DEFAULT FALSE;
ALTER TABLE deck_category_opt_in ADD COLUMN IF NOT EXISTS cards_per_point INTEGER DEFAULT 10;
ALTER TABLE deck_category_opt_in ALTER COLUMN cards_per_point SET NOT NULL;

CREATE SEQUENCE IF NOT EXISTS sheet_session_items_id_seq;
CREATE TABLE IF NOT EXISTS sheet_session_items (
  id BIGINT PRIMARY KEY DEFAULT nextval('sheet_session_items_id_seq'),
  session_id INTEGER NOT NULL,
  sheet_kind VARCHAR NOT NULL CHECK (sheet_kind IN ('type2', 'type4')),
  sheet_id INTEGER NOT NULL,
  page_index INTEGER NOT NULL CHECK (page_index > 0),
  item_index INTEGER NOT NULL CHECK (item_index > 0),
  result_id INTEGER,
  UNIQUE (session_id, sheet_kind, sheet_id, page_index, item_index),
  UNIQUE (sheet_kind, sheet_id, page_index, item_index)
);
CREATE INDEX IF NOT EXISTS idx_sheet_items_session ON sheet_session_items(session_id);

CREATE TABLE IF NOT EXISTS kid_off_app_chore (
  rule_id INTEGER PRIMARY KEY
);

CREATE TABLE IF NOT EXISTS pending_off_app_chore (
  pending_id INTEGER PRIMARY KEY DEFAULT nextval('pending_off_app_chores_id_seq'),
  rule_id INTEGER NOT NULL,
  submitted_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS point_event (
  event_id INTEGER PRIMARY KEY DEFAULT nextval('point_events_id_seq'),
  rule_id INTEGER NOT NULL,
  points_delta INTEGER NOT NULL,
  note VARCHAR,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- Indexes for common query patterns
CREATE INDEX IF NOT EXISTS idx_cards_deck_id ON cards(deck_id);
CREATE INDEX IF NOT EXISTS idx_sessions_type_completed ON sessions(type, completed_at);
CREATE INDEX IF NOT EXISTS idx_session_results_session_id ON session_results(session_id);
CREATE INDEX IF NOT EXISTS idx_session_results_card_id ON session_results(card_id);
CREATE INDEX IF NOT EXISTS idx_pending_off_app_chore_rule ON pending_off_app_chore(rule_id);
CREATE INDEX IF NOT EXISTS idx_point_event_rule_created ON point_event(rule_id, created_at);

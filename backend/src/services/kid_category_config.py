"""Kid category-config hydration helpers + orphan-deck lookups.

Pure helpers that:
  - Hydrate per-kid category config (session card count, include-orphan,
    drill-speed cutoff) from the kid DB.
  - Resolve orphan deck ids by category key — either read-only (returns 0
    if missing) or get-or-create.

DB helpers take an open `conn`. No module state.

Layout:
  1. Orphan-deck lookup / get-or-create by name
  2. Category config hydration from kid DB
  3. Per-kid category readers (session count, include-orphan)
  4. Category orphan-deck name + lookup + drill-speed cutoff
"""
from src.db import kid_db
from src.routes.kids_constants import (
    DEFAULT_DRILL_SPEED_CUTOFF_MS,
    DEFAULT_INCLUDE_ORPHAN_IN_QUEUE,
    DRILL_SPEED_CUTOFF_MS_BY_CATEGORY_FIELD,
    INCLUDE_ORPHAN_BY_CATEGORY_FIELD,
    KID_DECK_CATEGORY_OPT_IN_COL_DRILL_SPEED_CUTOFF_MS,
    KID_DECK_CATEGORY_OPT_IN_COL_INCLUDE_ORPHAN,
    KID_DECK_CATEGORY_OPT_IN_COL_IS_OPTED_IN,
    KID_DECK_CATEGORY_OPT_IN_COL_SESSION_CARD_COUNT,
    KID_DECK_CATEGORY_OPT_IN_TABLE,
    SESSION_CARD_COUNT_BY_CATEGORY_FIELD,
)
from src.services.shared_deck_category import get_shared_deck_category_meta_by_key
from src.services.shared_deck_normalize import normalize_shared_deck_tag


DEFAULT_CARDS_PER_POINT = 10


# =====================================================================
# === 1. Orphan-deck lookup / get-or-create by name
# =====================================================================

def get_orphan_deck(conn, orphan_deck_name):
    """Look up orphan deck id by name (read-only, no auto-create). Returns 0 if missing."""
    deck_name = str(orphan_deck_name or '').strip()
    if not deck_name:
        return 0
    result = conn.execute(
        "SELECT id FROM decks WHERE name = ?",
        [deck_name]
    ).fetchone()
    return int(result[0]) if result else 0


def get_or_create_orphan_deck(conn, orphan_deck_name, first_tag):
    """Get or create one reserved orphan deck by explicit name/tag."""
    deck_name = str(orphan_deck_name or '').strip()
    tag = normalize_shared_deck_tag(first_tag)
    if not deck_name or not tag:
        raise ValueError('orphan deck name and first tag are required')

    result = conn.execute(
        "SELECT id FROM decks WHERE name = ?",
        [deck_name]
    ).fetchone()
    if result:
        return int(result[0])

    row = conn.execute(
        """
        INSERT INTO decks (name, tags)
        VALUES (?, ?)
        RETURNING id
        """,
        [deck_name, [tag, 'orphan']]
    ).fetchone()
    return int(row[0])


# =====================================================================
# === 2. Category config hydration from kid DB
# =====================================================================

def hydrate_kid_category_config_from_db(
    kid,
    *,
    category_meta_by_key=None,
    force_reload=False,
    conn=None,
):
    """Populate kid payload with per-category config maps sourced from kid DB."""
    if not force_reload:
        existing_session = kid.get(SESSION_CARD_COUNT_BY_CATEGORY_FIELD)
        existing_orphan = kid.get(INCLUDE_ORPHAN_BY_CATEGORY_FIELD)
        existing_drill = kid.get(DRILL_SPEED_CUTOFF_MS_BY_CATEGORY_FIELD)
        existing_opted = kid.get('optedInDeckCategoryKeys')
        if (
            isinstance(existing_session, dict)
            and isinstance(existing_orphan, dict)
            and isinstance(existing_drill, dict)
            and isinstance(existing_opted, list)
            and isinstance(kid.get('cardsPerPointByCategory'), dict)
        ):
            return kid

    if isinstance(category_meta_by_key, dict):
        metadata_map = category_meta_by_key
    else:
        metadata_map = get_shared_deck_category_meta_by_key()
    category_keys = sorted(
        {
            normalize_shared_deck_tag(raw_key)
            for raw_key in metadata_map.keys()
            if normalize_shared_deck_tag(raw_key)
        }
    )
    session_by_category = {key: 0 for key in category_keys}
    include_orphan_by_category = {key: DEFAULT_INCLUDE_ORPHAN_IN_QUEUE for key in category_keys}
    drill_speed_by_category = {key: DEFAULT_DRILL_SPEED_CUTOFF_MS for key in category_keys}
    cards_per_point_by_category = {key: DEFAULT_CARDS_PER_POINT for key in category_keys}
    opted_in_set = set()

    local_conn = conn
    owns_conn = False
    if local_conn is None:
        local_conn = kid_db.get_kid_connection_by_path(kid.get('dbFilePath'), read_only=True)
        owns_conn = True
    try:
        rows = local_conn.execute(
            f"""
            SELECT
              category_key,
              COALESCE({KID_DECK_CATEGORY_OPT_IN_COL_IS_OPTED_IN}, FALSE) AS is_opted_in,
              COALESCE({KID_DECK_CATEGORY_OPT_IN_COL_SESSION_CARD_COUNT}, 0) AS session_card_count,
              COALESCE({KID_DECK_CATEGORY_OPT_IN_COL_INCLUDE_ORPHAN}, TRUE) AS include_orphan,
              {KID_DECK_CATEGORY_OPT_IN_COL_DRILL_SPEED_CUTOFF_MS} AS drill_speed_cutoff_ms,
              cards_per_point
            FROM {KID_DECK_CATEGORY_OPT_IN_TABLE}
            """
        ).fetchall()
    finally:
        if owns_conn and local_conn is not None:
            local_conn.close()

    for row in rows:
        key = normalize_shared_deck_tag(row[0])
        if not key:
            continue
        session_by_category[key] = max(
            0,
            int(row[2] or 0),
        )
        cards_per_point_by_category[key] = int(row[5])
        include_orphan_by_category[key] = bool(row[3])
        if row[4] is not None:
            try:
                drill_speed_by_category[key] = max(0, int(row[4]))
            except (TypeError, ValueError):
                drill_speed_by_category[key] = DEFAULT_DRILL_SPEED_CUTOFF_MS
        if bool(row[1]):
            opted_in_set.add(key)

    opted_in_keys = [
        key for key in category_keys
        if key in opted_in_set
    ]
    for key in sorted(opted_in_set):
        if key not in category_keys:
            opted_in_keys.append(key)

    kid[SESSION_CARD_COUNT_BY_CATEGORY_FIELD] = session_by_category
    kid[INCLUDE_ORPHAN_BY_CATEGORY_FIELD] = include_orphan_by_category
    kid[DRILL_SPEED_CUTOFF_MS_BY_CATEGORY_FIELD] = drill_speed_by_category
    kid['cardsPerPointByCategory'] = cards_per_point_by_category
    kid['optedInDeckCategoryKeys'] = opted_in_keys
    return kid


# =====================================================================
# === 3. Per-kid category readers (session count, include-orphan)
# =====================================================================

def get_category_session_card_count_for_kid(kid, category_key):
    """Return one category's configured cards-per-session value."""
    key = normalize_shared_deck_tag(category_key)
    if not key:
        return 0
    raw_map = kid.get(SESSION_CARD_COUNT_BY_CATEGORY_FIELD)
    if not isinstance(raw_map, dict):
        hydrate_kid_category_config_from_db(kid)
        raw_map = kid.get(SESSION_CARD_COUNT_BY_CATEGORY_FIELD)
    if not isinstance(raw_map, dict):
        return 0
    raw_value = raw_map.get(key, 0)
    try:
        parsed = int(raw_value)
    except (TypeError, ValueError):
        return 0
    return max(0, parsed)


def with_preview_session_count_for_category(kid, category_key, session_count):
    """Return kid-like payload overriding one category session count for planning."""
    key = normalize_shared_deck_tag(category_key)
    if not key:
        return {**kid}

    try:
        parsed = int(session_count)
    except (TypeError, ValueError):
        parsed = 0
    parsed = max(0, parsed)

    existing = kid.get(SESSION_CARD_COUNT_BY_CATEGORY_FIELD)
    merged = {}
    if isinstance(existing, dict):
        for raw_key, raw_value in existing.items():
            normalized = normalize_shared_deck_tag(raw_key)
            if normalized:
                merged[normalized] = raw_value
    merged[key] = parsed
    return {
        **kid,
        SESSION_CARD_COUNT_BY_CATEGORY_FIELD: merged,
    }


def get_category_include_orphan_for_kid(kid, category_key):
    """Return one category's include-orphan-in-queue setting."""
    key = normalize_shared_deck_tag(category_key)
    if not key:
        return DEFAULT_INCLUDE_ORPHAN_IN_QUEUE
    raw_map = kid.get(INCLUDE_ORPHAN_BY_CATEGORY_FIELD)
    if not isinstance(raw_map, dict):
        hydrate_kid_category_config_from_db(kid)
        raw_map = kid.get(INCLUDE_ORPHAN_BY_CATEGORY_FIELD)
    if not isinstance(raw_map, dict):
        return DEFAULT_INCLUDE_ORPHAN_IN_QUEUE
    value = raw_map.get(key)
    if isinstance(value, bool):
        return value
    return DEFAULT_INCLUDE_ORPHAN_IN_QUEUE


# =====================================================================
# === 4. Category orphan-deck name + lookup + drill-speed cutoff
# =====================================================================

def get_category_orphan_deck_name(category_key):
    """Return orphan deck name for one category key."""
    key = normalize_shared_deck_tag(category_key)
    if not key:
        raise ValueError('categoryKey is required')
    return f'{key}_orphan'


def get_or_create_category_orphan_deck(conn, category_key):
    """Get/create orphan deck id for one category key."""
    key = normalize_shared_deck_tag(category_key)
    if not key:
        raise ValueError('categoryKey is required')
    return get_or_create_orphan_deck(
        conn,
        get_category_orphan_deck_name(key),
        key,
    )


def get_category_drill_speed_cutoff_ms_for_kid(conn, category_key):
    """Return parent-set drill speed cutoff (ms) for a category, or default."""
    key = normalize_shared_deck_tag(category_key)
    if not key:
        return DEFAULT_DRILL_SPEED_CUTOFF_MS
    row = conn.execute(
        f"""
        SELECT {KID_DECK_CATEGORY_OPT_IN_COL_DRILL_SPEED_CUTOFF_MS}
        FROM {KID_DECK_CATEGORY_OPT_IN_TABLE}
        WHERE category_key = ?
        """,
        [key],
    ).fetchone()
    if not row or row[0] is None:
        return DEFAULT_DRILL_SPEED_CUTOFF_MS
    try:
        return int(row[0])
    except (TypeError, ValueError):
        return DEFAULT_DRILL_SPEED_CUTOFF_MS


def get_category_speed_drill_enabled(conn, category_key):
    row = conn.execute('SELECT speed_drill_enabled FROM deck_category_opt_in WHERE category_key = ?',
                       [normalize_shared_deck_tag(category_key)]).fetchone()
    return bool(row and row[0])


def get_category_orphan_deck(conn, category_key):
    """Look up orphan deck id for one category key (read-only, no auto-create)."""
    key = normalize_shared_deck_tag(category_key)
    if not key:
        raise ValueError('categoryKey is required')
    return get_orphan_deck(conn, get_category_orphan_deck_name(key))



def get_cards_per_point(conn, category_key):
    """The child database is the only source of a subject's scoring rate."""
    row = conn.execute(
        'SELECT cards_per_point FROM deck_category_opt_in WHERE category_key = ?',
        [normalize_shared_deck_tag(category_key)],
    ).fetchone()
    return int(row[0]) if row else DEFAULT_CARDS_PER_POINT


def get_cards_per_point_by_category(conn):
    rates = {key: DEFAULT_CARDS_PER_POINT for key in get_shared_deck_category_meta_by_key()}
    rates.update({key: int(rate) for key, rate in conn.execute(
        'SELECT category_key, cards_per_point FROM deck_category_opt_in'
    ).fetchall()})
    return rates

"""Materialized shared-deck synchronization helpers.

Materialized decks live in each kid's per-kid DB with a deterministic name
(`shared_deck_<id>__<source name>`). These helpers build/parse that name and
keep the kid-local copies aligned with the shared source row when shared
decks are renamed or retagged.

Layout:
  1. Deterministic kid-local name + tag builders
  2. Reverse lookup (parse name → shared id; rows for one shared id)
  3. Per-kid + cross-kid metadata sync
"""
from contextlib import ExitStack, closing

from src.db import kid_db, metadata
from src.routes.kids_constants import MATERIALIZED_SHARED_DECK_NAME_PREFIX
from src.services.shared_deck_normalize import extract_shared_deck_tags_and_labels


# =====================================================================
# === 1. Deterministic kid-local name + tag builders
# =====================================================================

def build_materialized_shared_deck_name(shared_deck_id, shared_deck_name):
    """Build deterministic kid-local deck name for one shared deck."""
    shared_name = str(shared_deck_name or '').strip()
    return f"{MATERIALIZED_SHARED_DECK_NAME_PREFIX}{int(shared_deck_id)}__{shared_name}"


def build_materialized_shared_deck_tags(shared_tags):
    """Build kid-local deck tags for materialized shared decks."""
    tags, _ = extract_shared_deck_tags_and_labels(shared_tags)
    return tags


# =====================================================================
# === 2. Reverse lookup (parse name → shared id; rows for one shared id)
# =====================================================================

def parse_shared_deck_id_from_materialized_name(deck_name):
    """Parse shared deck id from kid-local materialized deck name."""
    text = str(deck_name or '').strip()
    prefix = MATERIALIZED_SHARED_DECK_NAME_PREFIX
    if not text.startswith(prefix):
        return None
    tail = text[len(prefix):]
    parts = tail.split('__', 1)
    if len(parts) != 2:
        return None
    try:
        deck_id = int(parts[0])
    except (TypeError, ValueError):
        return None
    if deck_id <= 0:
        return None
    return deck_id


def get_materialized_shared_deck_rows_by_shared_deck_id(conn, shared_deck_id):
    """Return kid-local materialized deck rows for one shared deck id."""
    try:
        shared_id = int(shared_deck_id)
    except (TypeError, ValueError):
        return []
    if shared_id <= 0:
        return []
    rows = conn.execute(
        "SELECT id, name, tags FROM decks WHERE name LIKE ? ORDER BY id ASC",
        [f"{MATERIALIZED_SHARED_DECK_NAME_PREFIX}%"],
    ).fetchall()
    matched = []
    for row in rows:
        local_name = str(row[1] or '')
        parsed_shared_id = parse_shared_deck_id_from_materialized_name(local_name)
        if parsed_shared_id != shared_id:
            continue
        matched.append(row)
    return matched


# =====================================================================
# === 3. Per-kid + cross-kid metadata sync
# =====================================================================

def _write_tag_plan(plan, reverse=False):
    conn = plan['conn']
    table, pk = plan['table'], plan['pk']
    for row_id, old_name, old_tags, new_name, new_tags in plan['decks']:
        name, tags = (old_name, old_tags) if reverse else (new_name, new_tags)
        conn.execute(f'UPDATE {table} SET name = ?, tags = ? WHERE {pk} = ?', [name, tags, row_id])
    for card_id, old_front, new_front in plan['cards']:
        conn.execute('UPDATE cards SET front = ? WHERE id = ?', [old_front if reverse else new_front, card_id])


def sync_shared_deck_tag_paths(shared_conn, updates):
    """Preflight all tag renames, then synchronize metadata and Type-IV card paths."""
    shared_rows = shared_conn.execute('SELECT deck_id, name, tags FROM deck').fetchall()
    shared_by_id = {int(row[0]): row for row in shared_rows}
    categories = dict(shared_conn.execute('SELECT category_key, behavior_type FROM deck_category').fetchall())
    changes = []
    names = set()
    for update in updates:
        deck_id = int(update['deck_id'])
        source = shared_by_id[deck_id]
        new_tags = extract_shared_deck_tags_and_labels(update['tag_labels'])[0]
        old_tags = extract_shared_deck_tags_and_labels(source[2])[0]
        new_name = '_'.join(new_tags)
        if not old_tags or new_tags[:1] != old_tags[:1]:
            raise ValueError('The first tag cannot be changed')
        if update['name'] != new_name or new_name in names:
            raise ValueError('Duplicate or inconsistent tag path')
        names.add(new_name)
        changes.append({
            'id': deck_id, 'old': str(source[1]), 'old_tags': list(source[2] or []),
            'name': new_name, 'tags': list(update['tag_labels']), 'category': old_tags[0],
            'type4': categories.get(old_tags[0]) == 'type_iv',
        })
    changed_ids = {change['id'] for change in changes}
    if any(str(row[1]) in names for row in shared_rows if int(row[0]) not in changed_ids):
        raise ValueError('Deck tag path already exists')

    shared_plan = {'conn': shared_conn, 'table': 'deck', 'pk': 'deck_id', 'decks': [], 'cards': []}
    for change in changes:
        shared_plan['decks'].append((change['id'], change['old'], change['old_tags'], change['name'], change['tags']))
        if change['type4']:
            rows = shared_conn.execute('SELECT id, front FROM cards WHERE deck_id = ?', [change['id']]).fetchall()
            if len(rows) != 1 or rows[0][1] != change['old']:
                raise ValueError('Type-IV cards must be migrated to full tag paths before renaming tags')
            if change['old'] != change['name']:
                shared_plan['cards'].append((int(rows[0][0]), change['old'], change['name']))

    active, committed, kid_plans = [], [], []
    with ExitStack() as stack:
        try:
            shared_conn.execute('BEGIN TRANSACTION')
            active.append(shared_plan)
            for kid in metadata.get_all_kids():
                conn = stack.enter_context(closing(kid_db.get_kid_connection_by_path(kid.get('dbFilePath'))))
                plan = {'conn': conn, 'table': 'decks', 'pk': 'id', 'decks': [], 'cards': [], 'kid_id': str(kid['id'])}
                conn.execute('BEGIN TRANSACTION')
                active.append(plan)
                local_rows = conn.execute('SELECT id, name, tags FROM decks').fetchall()
                local_by_id = {int(row[0]): row for row in local_rows}
                for change in changes:
                    targets = [row for row in local_rows if parse_shared_deck_id_from_materialized_name(row[1]) == change['id']]
                    target_ids = {int(row[0]) for row in targets}
                    for local_id, name, tags in targets:
                        next_name = build_materialized_shared_deck_name(change['id'], change['name'])
                        next_tags = build_materialized_shared_deck_tags(change['tags'])
                        if name != next_name or list(tags or []) != next_tags:
                            plan['decks'].append((int(local_id), str(name), list(tags or []), next_name, next_tags))
                    if not change['type4']:
                        continue
                    scoped_ids = [int(row[0]) for row in local_rows if int(row[0]) in target_ids or extract_shared_deck_tags_and_labels(row[2])[0][:1] == [change['category']]]
                    if not scoped_ids:
                        continue
                    cards = conn.execute('SELECT id, deck_id, front FROM cards WHERE deck_id = ANY(?)', [scoped_ids]).fetchall()
                    for local_id in target_ids:
                        target_cards = [row for row in cards if int(row[1]) == local_id]
                        if len(target_cards) != 1 or target_cards[0][2] != change['old']:
                            raise ValueError(f'Kid #{kid["id"]}: Type-IV source card is inconsistent; rename cancelled')
                    orphan_name = f'{change["category"]}_orphan'
                    matching = [row for row in cards if row[2] == change['old'] and (int(row[1]) in target_ids or str(local_by_id[int(row[1])][1]) == orphan_name)]
                    if len(matching) > 1:
                        raise ValueError(f'Kid #{kid["id"]}: duplicate Type-IV source cards; rename cancelled')
                    matching_ids = {int(row[0]) for row in matching}
                    if any(row[2] == change['old'] and int(row[0]) not in matching_ids for row in cards):
                        raise ValueError(f'Kid #{kid["id"]}: source tag path belongs to another deck')
                    if change['old'] != change['name'] and any(row[2] == change['name'] and int(row[0]) not in matching_ids for row in cards):
                        raise ValueError(f'Kid #{kid["id"]}: tag path conflicts with an existing card')
                    if change['old'] != change['name']:
                        plan['cards'].extend((int(row[0]), change['old'], change['name']) for row in matching)
                kid_plans.append(plan)
            # All databases must pass preflight before the first write.
            for plan in [shared_plan, *kid_plans]:
                _write_tag_plan(plan)
            for plan in [*kid_plans, shared_plan]:
                plan['conn'].execute('COMMIT')
                active.remove(plan)
                if plan['decks'] or plan['cards']:
                    committed.append(plan)
        except Exception as error:
            failures = []
            for plan in reversed(active):
                try:
                    plan['conn'].execute('ROLLBACK')
                except Exception as rollback_error:
                    failures.append(str(rollback_error))
            for plan in reversed(committed):
                try:
                    plan['conn'].execute('BEGIN TRANSACTION')
                    _write_tag_plan(plan, reverse=True)
                    plan['conn'].execute('COMMIT')
                except Exception as recovery_error:
                    try:
                        plan['conn'].execute('ROLLBACK')
                    except Exception:
                        pass
                    failures.append(f'{plan.get("kid_id", "shared DB")}: {recovery_error}')
            if failures:
                raise RuntimeError(f'Tag rename failed: {error}. Recovery needs attention: {"; ".join(failures)}') from error
            raise
    return {
        'updated_kid_count': sum(bool(plan['decks'] or plan['cards']) for plan in kid_plans),
        'updated_deck_count': sum(len(plan['decks']) for plan in kid_plans),
    }

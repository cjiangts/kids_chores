"""Point rules, point events, and off-app chore routes."""
from flask import Blueprint, jsonify, request

from src.db import metadata
from src.services.kid_category_config import get_cards_per_point_by_category
from src.services.shared_deck_category import get_shared_deck_category_meta_by_key
from src.services.family_auth import can_family_access_deck_category
from src.db.shared_deck_db import get_shared_decks_connection
from src.services.family_auth import current_family_id, get_kid_connection_for, get_kid_for_family
from src.services.points import (
    _family_day_bounds_utc,
    apply_direct_rule_event,
    cancel_pending_off_app_chore,
    count_pending_off_app_chores,
    create_family_rule,
    delete_family_rule,
    delete_point_event,
    get_reward_bucket_totals,
    get_point_total,
    list_latest_point_events_today_by_rule,
    list_enabled_off_app_chores,
    list_recorded_off_app_chores,
    list_family_rules,
    list_pending_off_app_chores,
    list_point_events,
    point_calendar_markers,
    point_race_week_bounds_utc,
    point_range_bounds_utc,
    pull_in_app_chore_events_for_today,
    review_pending_off_app_chore,
    set_enabled_off_app_chores,
    submit_off_app_chore,
    update_family_rule,
    update_point_event,
)

points_bp = Blueprint('points', __name__)


def _family_id_or_response():
    family_id = current_family_id()
    if not family_id:
        return None, (jsonify({'error': 'Family login required'}), 401)
    return family_id, None


def _kid_or_response(kid_id):
    family_id, error = _family_id_or_response()
    if error:
        return None, None, error
    kid = get_kid_for_family(kid_id)
    if not kid:
        return None, family_id, (jsonify({'error': 'Kid not found'}), 404)
    return kid, family_id, None


def _point_rule_activity_counts_for_family(family_id):
    counts = {}
    for kid in metadata.get_all_kids(family_id=family_id):
        kid_conn = get_kid_connection_for(kid, read_only=True)
        try:
            rows = kid_conn.execute(
                """
                SELECT rule_id, COUNT(*)
                FROM point_event
                GROUP BY rule_id
                """
            ).fetchall()
        finally:
            kid_conn.close()
        for rule_id, count in rows:
            key = str(int(rule_id or 0))
            if key == '0':
                continue
            counts[key] = counts.get(key, 0) + int(count or 0)
    return counts


@points_bp.route('/points/rules', methods=['GET'])
def get_point_rules():
    family_id, error = _family_id_or_response()
    if error:
        return error
    rule_kind = request.args.get('ruleKind')
    include_inactive = str(request.args.get('includeInactive', '1')).strip().lower() not in {'0', 'false', 'no'}
    conn = get_shared_decks_connection(read_only=True)
    try:
        rules = list_family_rules(
            conn,
            family_id,
            rule_kind=rule_kind,
            include_inactive=include_inactive,
        )
    except ValueError as exc:
        return jsonify({'error': str(exc)}), 400
    finally:
        conn.close()
    return jsonify({'rules': rules}), 200


@points_bp.route('/points/rules/activity-counts', methods=['GET'])
def get_point_rule_activity_counts():
    family_id, error = _family_id_or_response()
    if error:
        return error
    counts = _point_rule_activity_counts_for_family(family_id)
    return jsonify({'counts': counts}), 200


@points_bp.route('/points/rules', methods=['POST'])
def post_point_rule():
    family_id, error = _family_id_or_response()
    if error:
        return error
    payload = request.get_json(silent=True) or {}
    conn = get_shared_decks_connection()
    try:
        rule = create_family_rule(conn, family_id, payload)
    except ValueError as exc:
        return jsonify({'error': str(exc)}), 400
    finally:
        conn.close()
    return jsonify({'rule': rule}), 201


@points_bp.route('/points/rules/<int:rule_id>', methods=['PUT'])
def put_point_rule(rule_id):
    family_id, error = _family_id_or_response()
    if error:
        return error
    payload = request.get_json(silent=True) or {}
    conn = get_shared_decks_connection()
    try:
        rule = update_family_rule(conn, family_id, rule_id, payload)
    except KeyError:
        return jsonify({'error': 'Rule not found'}), 404
    except ValueError as exc:
        return jsonify({'error': str(exc)}), 400
    finally:
        conn.close()
    return jsonify({'rule': rule}), 200


@points_bp.route('/points/rules/<int:rule_id>', methods=['DELETE'])
def delete_point_rule(rule_id):
    family_id, error = _family_id_or_response()
    if error:
        return error
    logged_count = _point_rule_activity_counts_for_family(family_id).get(str(int(rule_id or 0)), 0)
    if logged_count > 0:
        return jsonify({'error': 'Rule has logged activity and cannot be deleted', 'loggedCount': logged_count}), 409
    conn = get_shared_decks_connection()
    try:
        rule = delete_family_rule(conn, family_id, rule_id)
    finally:
        conn.close()
    if not rule:
        return jsonify({'error': 'Rule not found'}), 404
    return jsonify({'deleted': True, 'rule': rule}), 200


@points_bp.route('/kids/<kid_id>/points', methods=['GET'])
def get_kid_points(kid_id):
    kid, family_id, error = _kid_or_response(kid_id)
    if error:
        return error
    day = request.args.get('day')
    week = request.args.get('week')
    start_day, end_day = request.args.get('startDay'), request.args.get('endDay')
    try:
        if sum((bool(day), bool(week), start_day is not None or end_day is not None)) > 1:
            raise ValueError('Choose either day, week, or a date range')
        if start_day is not None or end_day is not None:
            bounds = point_range_bounds_utc(family_id, start_day, end_day)
        elif week:
            bounds = point_race_week_bounds_utc(family_id, week)
        else:
            bounds = _family_day_bounds_utc(family_id, day=day) if day else None
    except ValueError as exc:
        return jsonify({'error': str(exc)}), 400
    try:
        limit = int(request.args.get('limit') or 100)
    except (TypeError, ValueError):
        limit = 100
    kid_conn = get_kid_connection_for(kid, read_only=True)
    shared_conn = None
    try:
        shared_conn = get_shared_decks_connection(read_only=True)
        total = get_point_total(kid_conn)
        reward_bucket_totals = get_reward_bucket_totals(kid_conn, shared_conn, family_id)
        events = list_point_events(kid_conn, shared_conn, family_id, limit=limit, day_bounds=bounds)
        day_balances = {
            'dayClosingBalance': get_point_total(kid_conn, before=bounds[1]),
            'dayRewardBucketTotals': get_reward_bucket_totals(kid_conn, shared_conn, family_id, before=bounds[1]),
        } if bounds else {}
    finally:
        try:
            if shared_conn is not None:
                shared_conn.close()
        finally:
            kid_conn.close()
    return jsonify({
        'kidId': str(kid.get('id') or ''),
        'totalPoints': total,
        'rewardBucketTotals': reward_bucket_totals,
        'events': events,
        **day_balances,
    }), 200


@points_bp.route('/kids/<kid_id>/points/calendar', methods=['GET'])
def get_kid_point_calendar(kid_id):
    kid, family_id, error = _kid_or_response(kid_id)
    if error:
        return error
    kid_conn = get_kid_connection_for(kid, read_only=True)
    shared_conn = None
    try:
        shared_conn = get_shared_decks_connection(read_only=True)
        return jsonify(point_calendar_markers(kid_conn, shared_conn, family_id, request.args.get('month'))), 200
    except ValueError as exc:
        return jsonify({'error': str(exc)}), 400
    finally:
        if shared_conn is not None:
            shared_conn.close()
        kid_conn.close()


@points_bp.route('/kids/<kid_id>/points/events', methods=['POST'])
def post_kid_point_event(kid_id):
    kid, family_id, error = _kid_or_response(kid_id)
    if error:
        return error
    payload = request.get_json(silent=True) or {}
    kid_conn = get_kid_connection_for(kid)
    shared_conn = None
    try:
        created_at = payload.get('createdAt')
        allow_unassigned_off_app = False
        if payload.get('day') and not created_at:
            start, end = _family_day_bounds_utc(family_id, day=payload['day'])
            created_at = (start + (end - start) / 2).isoformat()
            allow_unassigned_off_app = start < _family_day_bounds_utc(family_id)[0]
        shared_conn = get_shared_decks_connection(read_only=True)
        event = apply_direct_rule_event(
            kid_conn,
            shared_conn,
            family_id,
            payload.get('ruleId'),
            points_delta=payload.get('pointsDelta'),
            note=payload.get('note'),
            created_at=created_at,
            allow_unassigned_off_app=allow_unassigned_off_app,
        )
    except ValueError as exc:
        return jsonify({'error': str(exc)}), 400
    finally:
        try:
            if shared_conn is not None:
                shared_conn.close()
        finally:
            kid_conn.close()
    return jsonify({'event': event}), 201


@points_bp.route('/kids/<kid_id>/points/events/<int:event_id>', methods=['DELETE'])
def delete_kid_point_event(kid_id, event_id):
    kid, _family_id, error = _kid_or_response(kid_id)
    if error:
        return error
    kid_conn = get_kid_connection_for(kid)
    try:
        deleted = delete_point_event(kid_conn, event_id)
    finally:
        kid_conn.close()
    if not deleted:
        return jsonify({'error': 'Point event not found'}), 404
    return jsonify({'deleted': True, 'eventId': int(event_id)}), 200


@points_bp.route('/kids/<kid_id>/points/events/<int:event_id>', methods=['PATCH'])
def patch_kid_point_event(kid_id, event_id):
    kid, _family_id, error = _kid_or_response(kid_id)
    if error:
        return error
    payload = request.get_json(silent=True) or {}
    kid_conn = get_kid_connection_for(kid)
    try:
        event = update_point_event(
            kid_conn,
            event_id,
            points_delta=payload.get('pointsDelta'),
            note=payload.get('note'),
            created_at=payload.get('createdAt'),
        )
    except ValueError as exc:
        return jsonify({'error': str(exc)}), 400
    finally:
        kid_conn.close()
    if not event:
        return jsonify({'error': 'Point event not found'}), 404
    return jsonify({'event': event}), 200


@points_bp.route('/kids/<kid_id>/points/pull-today-sessions', methods=['POST'])
def pull_kid_point_events_from_today_sessions(kid_id):
    kid, family_id, error = _kid_or_response(kid_id)
    if error:
        return error
    kid_conn = get_kid_connection_for(kid)
    shared_conn = None
    try:
        shared_conn = get_shared_decks_connection(read_only=True)
        result = pull_in_app_chore_events_for_today(kid_conn, shared_conn, family_id)
    finally:
        try:
            if shared_conn is not None:
                shared_conn.close()
        finally:
            kid_conn.close()
    return jsonify({
        'kidId': str(kid.get('id') or ''),
        **result,
    }), 200


@points_bp.route('/kids/off-app-chores/pending-summary', methods=['GET'])
def get_off_app_chore_pending_summary():
    family_id, error = _family_id_or_response()
    if error:
        return error

    rows = []
    total_pending_count = 0
    for kid in metadata.get_all_kids(family_id=family_id):
        kid_id = str(kid.get('id') or '').strip()
        if not kid_id:
            continue
        kid_conn = None
        try:
            kid_conn = get_kid_connection_for(kid, read_only=True)
            pending_count = count_pending_off_app_chores(kid_conn)
        except Exception:
            pending_count = 0
        finally:
            if kid_conn is not None:
                kid_conn.close()
        rows.append({
            'kidId': kid_id,
            'pendingCount': pending_count,
        })
        total_pending_count += pending_count

    return jsonify({
        'kids': rows,
        'totalPendingCount': total_pending_count,
    }), 200


@points_bp.route('/kids/<kid_id>/off-app-chores', methods=['GET'])
def get_kid_off_app_chores(kid_id):
    kid, family_id, error = _kid_or_response(kid_id)
    if error:
        return error
    day = request.args.get('day') or None
    if day == 'today':
        day = None
    try:
        bounds = _family_day_bounds_utc(family_id, day=day)
        historical = day is not None and bounds[0] < _family_day_bounds_utc(family_id)[0]
    except ValueError as exc:
        return jsonify({'error': str(exc)}), 400
    kid_conn = get_kid_connection_for(kid, read_only=True)
    shared_conn = None
    try:
        shared_conn = get_shared_decks_connection(read_only=True)
        enabled_chores = list_enabled_off_app_chores(kid_conn, shared_conn, family_id)
        enabled_rule_ids = [int(chore['ruleId']) for chore in enabled_chores]
        chores = enabled_chores
        recorded = list_recorded_off_app_chores(kid_conn, shared_conn, family_id, bounds)
        chores = (recorded if historical else list({int(chore['ruleId']): chore
                                                   for chore in [*enabled_chores, *recorded]}.values()))
        pending = list_pending_off_app_chores(kid_conn, shared_conn, family_id, day_bounds=bounds)
        pending_by_rule_id = {
            int(item.get('ruleId') or 0): item
            for item in pending
            if int(item.get('ruleId') or 0) > 0
        }
        rule_ids = [int(chore.get('ruleId') or 0) for chore in chores]
        credited_events_by_rule = list_latest_point_events_today_by_rule(
            kid_conn,
            family_id,
            rule_ids,
            day=day,
        )
        credited_rule_ids = set(credited_events_by_rule.keys())
        chores = [
            {
                **chore,
                'pending': pending_by_rule_id.get(int(chore.get('ruleId') or 0)),
                'creditedToday': int(chore.get('ruleId') or 0) in credited_rule_ids,
                'creditedEvent': credited_events_by_rule.get(int(chore.get('ruleId') or 0)),
            }
            for chore in chores
        ]
    finally:
        try:
            if shared_conn is not None:
                shared_conn.close()
        finally:
            kid_conn.close()
    return jsonify({
        'kidId': str(kid.get('id') or ''),
        'chores': chores,
        'pending': pending,
        'enabledRuleIds': enabled_rule_ids,
    }), 200


@points_bp.route('/kids/<kid_id>/off-app-chores', methods=['PUT'])
def put_kid_off_app_chores(kid_id):
    kid, family_id, error = _kid_or_response(kid_id)
    if error:
        return error
    payload = request.get_json(silent=True) or {}
    kid_conn = get_kid_connection_for(kid)
    shared_conn = None
    try:
        shared_conn = get_shared_decks_connection(read_only=True)
        chores = set_enabled_off_app_chores(
            kid_conn,
            shared_conn,
            family_id,
            payload.get('ruleIds') or [],
        )
    except ValueError as exc:
        return jsonify({'error': str(exc)}), 400
    finally:
        try:
            if shared_conn is not None:
                shared_conn.close()
        finally:
            kid_conn.close()
    return jsonify({'chores': chores}), 200


@points_bp.route('/kids/<kid_id>/off-app-chores/<int:rule_id>/submit', methods=['POST'])
def post_kid_off_app_chore_submit(kid_id, rule_id):
    kid, family_id, error = _kid_or_response(kid_id)
    if error:
        return error
    kid_conn = get_kid_connection_for(kid)
    shared_conn = None
    try:
        shared_conn = get_shared_decks_connection(read_only=True)
        pending = submit_off_app_chore(kid_conn, shared_conn, family_id, rule_id)
    except ValueError as exc:
        return jsonify({'error': str(exc)}), 400
    finally:
        try:
            if shared_conn is not None:
                shared_conn.close()
        finally:
            kid_conn.close()
    return jsonify({'pending': pending}), 201


@points_bp.route('/kids/<kid_id>/off-app-chores/pending/<int:pending_id>', methods=['DELETE'])
def delete_kid_off_app_chore_pending(kid_id, pending_id):
    kid, family_id, error = _kid_or_response(kid_id)
    if error:
        return error
    kid_conn = get_kid_connection_for(kid)
    shared_conn = None
    try:
        shared_conn = get_shared_decks_connection(read_only=True)
        pending = cancel_pending_off_app_chore(
            kid_conn,
            shared_conn,
            family_id,
            pending_id,
        )
    except KeyError:
        return jsonify({'error': 'Pending off-app chore not found'}), 404
    except ValueError as exc:
        return jsonify({'error': str(exc)}), 400
    finally:
        try:
            if shared_conn is not None:
                shared_conn.close()
        finally:
            kid_conn.close()
    return jsonify({'deleted': True, 'pending': pending}), 200


@points_bp.route('/kids/<kid_id>/off-app-chores/pending/<int:pending_id>/review', methods=['POST'])
def post_kid_off_app_chore_review(kid_id, pending_id):
    kid, family_id, error = _kid_or_response(kid_id)
    if error:
        return error
    payload = request.get_json(silent=True) or {}
    kid_conn = get_kid_connection_for(kid)
    shared_conn = None
    try:
        shared_conn = get_shared_decks_connection(read_only=True)
        event = review_pending_off_app_chore(
            kid_conn,
            shared_conn,
            family_id,
            pending_id,
            payload.get('rating'),
            points_delta=payload.get('pointsDelta'),
            note=payload.get('note'),
        )
    except KeyError:
        return jsonify({'error': 'Pending off-app chore not found'}), 404
    except ValueError as exc:
        return jsonify({'error': str(exc)}), 400
    finally:
        try:
            if shared_conn is not None:
                shared_conn.close()
        finally:
            kid_conn.close()
    return jsonify({'event': event}), 201


@points_bp.route('/kids/<kid_id>/cards-per-point', methods=['PUT'])
def kid_cards_per_point(kid_id):
    kid, family_id, error = _kid_or_response(kid_id)
    if error:
        return error
    payload = request.get_json(silent=True) or {}
    key = str(payload.get('categoryKey') or '').strip().lower()
    category = get_shared_deck_category_meta_by_key().get(key)
    if not category or not can_family_access_deck_category(category, family_id=family_id):
        return jsonify({'error': 'Subject not found'}), 404
    rate = payload.get('cardsPerPoint')
    if type(rate) is not int or rate < 1 or rate > 2147483647:
        return jsonify({'error': 'Cards per point must be a positive whole number'}), 400
    conn = get_kid_connection_for(kid)
    try:
        conn.execute("""
            INSERT INTO deck_category_opt_in(category_key, cards_per_point) VALUES (?, ?)
            ON CONFLICT(category_key) DO UPDATE SET cards_per_point = excluded.cards_per_point
        """, [key, rate])
        return jsonify({'cardsPerPointByCategory': get_cards_per_point_by_category(conn)}), 200
    finally:
        conn.close()

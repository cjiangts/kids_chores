"""Kid CRUD, deck-categories, and report routes.

Layout (search for `# === N. ` banner markers to jump between sections):

    1. Kid listing + create  — GET / POST /kids
    2. Kid detail            — GET /kids/<id>
    3. Deck-category opt-in  — GET / PUT /kids/<id>/deck-categories
    4. Reports               — GET /kids/<id>/report
                               GET /kids/<id>/report/sessions/<sid>
                               GET /kids/<id>/report/type-iii/next-to-grade
                               GET /kids/<id>/report/cards/<cid>
    5. Report mutations      — PUT .../grade, PUT .../response-time
    6. Kid update + delete   — PUT / DELETE /kids/<id>
"""
from src.routes.kids_constants import (
    DECK_CATEGORY_BEHAVIOR_TYPE_III,
    DECK_CATEGORY_BEHAVIOR_TYPE_IV,
    DRILL_SPEED_CUTOFF_MS_BY_CATEGORY_FIELD,
    INCLUDE_ORPHAN_BY_CATEGORY_FIELD,
    KID_DECK_CATEGORY_OPT_IN_COL_DRILL_SPEED_CUTOFF_MS,
    KID_DECK_CATEGORY_OPT_IN_COL_INCLUDE_ORPHAN,
    KID_DECK_CATEGORY_OPT_IN_COL_IS_OPTED_IN,
    KID_DECK_CATEGORY_OPT_IN_COL_SESSION_CARD_COUNT,
    KID_DECK_CATEGORY_OPT_IN_TABLE,
    MAX_DRILL_SPEED_CUTOFF_MS,
    MIN_DRILL_SPEED_CUTOFF_MS,
    SESSION_CARD_COUNT_BY_CATEGORY_FIELD,
    SESSION_RESULT_RETRY_FIXED_FIRST,
    SESSION_RESULT_PARTIAL,
    SESSION_RESULT_WRONG_UNRESOLVED,
    TYPE_I_NON_CHINESE_DECK_MIX_FIELD,
)
from flask import send_file
from zoneinfo import ZoneInfo
from src.services.points import _family_day_bounds_utc
from src.services import kid_avatar
from src.services.deck_source_merge import get_shared_merged_source_decks_for_kid
from src.services.kid_category_config import (
    get_cards_per_point,
    get_cards_per_point_by_category,
    get_category_orphan_deck_name,
    get_category_session_card_count_for_kid,
)
from src.services.practice_priority import build_practice_priority_preview_for_decks
from src.routes.kids import (
    datetime,
    defaultdict,
    get_category_drill_speed_cutoff_ms_for_kid,
    get_kid_type3_audio_dir,
    get_or_create_category_orphan_deck,
    get_shared_decks_connection,
    hydrate_kid_category_config_from_db,
    jsonify,
    kid_db,
    kids_bp,
    metadata,
    normalize_deck_category_keys,
    normalize_shared_deck_tag,
    os,
    request,
    sanitize_deck_mix_payload,
    shutil,
)
from src.services.family_auth import (
    can_family_access_deck_category,
    current_family_id,
    get_kid_connection_for,
    get_kid_for_family,
    is_super_family_id,
    require_critical_password,
)
from src.services.kid_daily_progress import (
    get_deck_category_display_name,
    get_kid_active_card_count_by_deck_category,
    get_kid_daily_completed_by_deck_category,
    get_kid_daily_percent_by_deck_category,
    get_kid_daily_star_tiers_by_deck_category,
    get_kid_dashboard_stats,
    get_kid_opted_in_deck_category_keys,
    get_kid_practice_target_by_deck_category,
    get_kid_scoped_db_relpath,
    get_kid_session_status_by_deck_category,
    get_kid_ungraded_type_iii_count,
    get_type_iii_category_keys,
)
from src.services.practice_mode import (
    is_drill_session_practice_mode,
    normalize_session_practice_mode,
)
from src.services.points import (
    RULE_KIND_IN_APP_CHORE,
    delete_in_app_chore_events_for_session,
    has_session_finalization_point_event,
    insert_point_event,
    list_family_rules,
    session_finalization_note,
)
from src.services.session_delete import delete_session_with_recompute
from src.services.shared_deck_queries import get_shared_deck_tags_by_materialized_names
from src.services.task_dates import SESSION_TASK_TIME_SQL
from src.services.shared_deck_category import (
    get_session_behavior_type,
    get_shared_deck_categories,
    get_shared_deck_category_meta_by_key,
    is_type_iii_session_type,
)
# ============================================================================
# 1. Kid listing + create
# ============================================================================

@kids_bp.route('/kids', methods=['GET'])
def get_kids():
    """Get all kids"""
    try:
        family_id = current_family_id()
        if not family_id:
            return jsonify({'error': 'Family login required'}), 401
        view = str(request.args.get('view') or '').strip().lower()
        is_admin_view = view in ('admin', 'admin_compact')
        include_admin_category_meta = view != 'admin_compact'
        include_admin_review_counts = view != 'admin_compact'
        kids = metadata.get_all_kids(family_id=family_id)
        if view == 'practice_nav':
            return jsonify([
                {
                    'id': kid.get('id'),
                    'name': kid.get('name'),
                    'avatarUrl': kid_avatar.avatar_url_for_kid(kid),
                }
                for kid in kids
            ]), 200
        if view in ('family_home', 'reward_nav'):
            # Include the lightweight offline reservation, without dashboard stats.
            from src.services.offline.repository import current as current_offline_package
            timezone_fields = {'familyTimezone': metadata.get_family_timezone(family_id)}
            offline_by_kid = {}
            for kid in kids:
                package = current_offline_package(kid)
                offline_by_kid[str(kid['id'])] = (
                    {'id': package['id'], 'status': package['status']} if package else None
                )
            return jsonify([
                {
                    'id': kid.get('id'),
                    'name': kid.get('name'),
                    'avatarUrl': kid_avatar.avatar_url_for_kid(kid),
                    'offlineMode': offline_by_kid[str(kid['id'])],
                    **timezone_fields,
                }
                for kid in kids
            ]), 200

        is_super = is_super_family_id(family_id)
        all_category_meta_by_key = get_shared_deck_category_meta_by_key()
        category_meta_by_key = {
            key: meta
            for key, meta in all_category_meta_by_key.items()
            if can_family_access_deck_category(meta, family_id=family_id, is_super=is_super)
        }
        type_iii_category_keys = get_type_iii_category_keys(category_meta_by_key)
        if is_admin_view:
            from src.services.offline.repository import current as current_offline_package
            family_timezone = metadata.get_family_timezone(family_id)
            today_date = datetime.now(ZoneInfo(family_timezone)).date().isoformat()
            home_day = request.args.get('day') or None
            if home_day == 'today':
                home_day = today_date
            try:
                _family_day_bounds_utc(family_id, day=home_day, family_timezone=family_timezone)
            except ValueError as exc:
                return jsonify({'error': str(exc)}), 400
            kids_with_admin_summary = []
            shared_conn = None
            try:
                shared_conn = get_shared_decks_connection(read_only=True)
            except Exception:
                shared_conn = None
            try:
                for kid in kids:
                    conn = None
                    try:
                        conn = get_kid_connection_for(kid, read_only=True)
                    except Exception:
                        conn = None
                    try:
                        opted_in_category_keys = get_kid_opted_in_deck_category_keys(
                            kid,
                            category_meta_by_key=category_meta_by_key,
                            conn=conn,
                        )
                        status_category_keys = opted_in_category_keys
                        if home_day and conn is not None:
                            start, end = _family_day_bounds_utc(
                                family_id, day=home_day, family_timezone=family_timezone,
                            )
                            recorded_category_keys = [row[0] for row in conn.execute(f"""
                                SELECT DISTINCT s.type FROM sessions s
                                WHERE {SESSION_TASK_TIME_SQL} >= ? AND {SESSION_TASK_TIME_SQL} < ?
                            """, [start, end]).fetchall()]
                            status_category_keys = (recorded_category_keys if home_day < today_date
                                                    else list(dict.fromkeys([*opted_in_category_keys, *recorded_category_keys])))
                        practice_target_by_deck_category = get_kid_practice_target_by_deck_category(
                            kid,
                            opted_in_category_keys,
                            category_meta_by_key,
                            conn=conn,
                        )
                        (
                            _today_counts,
                            _today_started_counts,
                            today_star_tiers,
                            _today_latest_percent,
                            _today_latest_target_count,
                            _today_latest_tried_count,
                            _today_latest_right_count,
                            ungraded_count,
                        ) = get_kid_dashboard_stats(
                            kid,
                            category_meta_by_key=category_meta_by_key,
                            type_iii_category_keys=type_iii_category_keys,
                            include_ungraded_count=include_admin_review_counts,
                            conn=conn,
                            family_timezone=family_timezone,
                        )
                        daily_star_tiers_by_deck_category = get_kid_daily_star_tiers_by_deck_category(
                            opted_in_category_keys,
                            today_star_tiers=today_star_tiers,
                        )
                        today_session_status_by_deck_category = get_kid_session_status_by_deck_category(
                            kid,
                            status_category_keys,
                            conn=conn,
                            family_timezone=family_timezone,
                            shared_conn=shared_conn,
                            family_id=family_id,
                            category_meta_by_key=category_meta_by_key,
                            day=home_day or today_date,
                        )
                        kids_with_admin_summary.append({
                            **kid,
                            'offlineMode': current_offline_package(kid, conn=conn) if conn is not None else None,
                            'typeIIIToReviewCount': ungraded_count,
                            'optedInDeckCategoryKeys': opted_in_category_keys,
                            'practiceTargetByDeckCategory': practice_target_by_deck_category,
                            'dailyStarTiersByDeckCategory': daily_star_tiers_by_deck_category,
                            'todaySessionStatusByDeckCategory': today_session_status_by_deck_category,
                            **({'deckCategoryMetaByKey': category_meta_by_key} if include_admin_category_meta else {}),
                            'familyTimezone': family_timezone,
                            'homeDate': home_day or today_date,
                            'todayDate': today_date,
                            'avatarUrl': kid_avatar.avatar_url_for_kid(kid),
                        })
                    finally:
                        if conn is not None:
                            conn.close()
            finally:
                if shared_conn is not None:
                    shared_conn.close()

            return jsonify(kids_with_admin_summary), 200

        family_timezone = metadata.get_family_timezone(family_id)
        kids_with_progress = []
        for kid in kids:
            conn = None
            try:
                conn = get_kid_connection_for(kid, read_only=True)
            except Exception:
                conn = None
            try:
                opted_in_category_keys = get_kid_opted_in_deck_category_keys(
                    kid,
                    category_meta_by_key=category_meta_by_key,
                    conn=conn,
                )
                practice_target_by_deck_category = get_kid_practice_target_by_deck_category(
                    kid,
                    opted_in_category_keys,
                    category_meta_by_key,
                    conn=conn,
                )
                (
                    today_counts,
                    today_started_counts,
                    today_star_tiers,
                    today_latest_percent,
                    today_latest_target_count,
                    today_latest_tried_count,
                    today_latest_right_count,
                    ungraded_count,
                ) = get_kid_dashboard_stats(
                    kid,
                    category_meta_by_key=category_meta_by_key,
                    type_iii_category_keys=type_iii_category_keys,
                    conn=conn,
                    family_timezone=family_timezone,
                )
                daily_completed_by_deck_category = get_kid_daily_completed_by_deck_category(
                    kid,
                    opted_in_category_keys,
                    today_counts=today_counts,
                )
                daily_started_by_deck_category = get_kid_daily_completed_by_deck_category(
                    kid,
                    opted_in_category_keys,
                    today_counts=today_started_counts,
                )
                daily_star_tiers_by_deck_category = get_kid_daily_star_tiers_by_deck_category(
                    opted_in_category_keys,
                    today_star_tiers=today_star_tiers,
                )
                daily_percent_by_deck_category = get_kid_daily_percent_by_deck_category(
                    opted_in_category_keys,
                    today_latest_percent=today_latest_percent,
                )
                daily_target_by_deck_category = {
                    key: int(today_latest_target_count.get(key, 0) or 0)
                    for key in opted_in_category_keys
                }
                daily_tried_by_deck_category = {
                    key: int(today_latest_tried_count.get(key, 0) or 0)
                    for key in opted_in_category_keys
                }
                daily_right_by_deck_category = {
                    key: int(today_latest_right_count.get(key, 0) or 0)
                    for key in opted_in_category_keys
                }
                kid_with_progress = {
                    **kid,
                    'dailyCompletedCountToday': int(today_counts.get('total', 0) or 0),
                    'typeIIIToReviewCount': ungraded_count,
                    'optedInDeckCategoryKeys': opted_in_category_keys,
                    'dailyCompletedByDeckCategory': daily_completed_by_deck_category,
                    'dailyStartedByDeckCategory': daily_started_by_deck_category,
                    'dailyStarTiersByDeckCategory': daily_star_tiers_by_deck_category,
                    'dailyPercentByDeckCategory': daily_percent_by_deck_category,
                    'dailyTargetByDeckCategory': daily_target_by_deck_category,
                    'dailyTriedByDeckCategory': daily_tried_by_deck_category,
                    'dailyRightByDeckCategory': daily_right_by_deck_category,
                    'practiceTargetByDeckCategory': practice_target_by_deck_category,
                    'deckCategoryMetaByKey': category_meta_by_key,
                    'avatarUrl': kid_avatar.avatar_url_for_kid(kid),
                }
                kids_with_progress.append(kid_with_progress)
            finally:
                if conn is not None:
                    conn.close()

        return jsonify(kids_with_progress), 200
    except Exception as e:
        return jsonify({'error': str(e)}), 500


@kids_bp.route('/kids/type-iii/pending-summary', methods=['GET'])
def get_type_iii_pending_summary():
    """Return per-kid Type-III grading pending counts for the current family."""
    try:
        family_id = current_family_id()
        if not family_id:
            return jsonify({'error': 'Family login required'}), 401
        is_super = is_super_family_id(family_id)
        all_category_meta_by_key = get_shared_deck_category_meta_by_key()
        category_meta_by_key = {
            key: meta
            for key, meta in all_category_meta_by_key.items()
            if can_family_access_deck_category(meta, family_id=family_id, is_super=is_super)
        }
        type_iii_category_keys = get_type_iii_category_keys(category_meta_by_key)
        rows = []
        for kid in metadata.get_all_kids(family_id=family_id):
            kid_id = str(kid.get('id') or '').strip()
            if not kid_id:
                continue
            conn = None
            try:
                conn = get_kid_connection_for(kid, read_only=True)
            except Exception:
                conn = None
            try:
                pending_count = get_kid_ungraded_type_iii_count(
                    kid,
                    type_iii_category_keys=type_iii_category_keys,
                    conn=conn,
                )
                rows.append({
                    'kidId': kid_id,
                    'pendingCount': int(pending_count or 0),
                })
            finally:
                if conn is not None:
                    conn.close()
        return jsonify({'kids': rows}), 200
    except Exception as e:
        return jsonify({'error': str(e)}), 500


@kids_bp.route('/kids', methods=['POST'])
def create_kid():
    """Create a new kid"""
    try:
        data = request.get_json()

        # Validate required fields
        name = str(data.get('name') or '').strip()
        if not name:
            return jsonify({'error': 'Name is required'}), 400

        family_id = current_family_id()
        if not family_id:
            return jsonify({'error': 'Family login required'}), 401

        # Save to metadata (ID assigned atomically inside the lock)
        try:
            kid = metadata.add_kid({
                'familyId': family_id,
                'name': name,
                'createdAt': datetime.now().isoformat()
            })
        except metadata.DuplicateKidNameError:
            return jsonify({'error': f'A kid named "{name}" already exists.'}), 409
        kid_id = kid['id']
        db_relpath = f"data/families/family_{family_id}/kid_{kid_id}.db"
        metadata.update_kid(kid_id, {'dbFilePath': db_relpath}, family_id)

        # Initialize kid's database
        kid_db.init_kid_database_by_path(db_relpath)

        return jsonify(kid), 201

    except Exception as e:
        return jsonify({'error': str(e)}), 500


# ============================================================================
# 2. Kid detail
# ============================================================================

@kids_bp.route('/kids/<kid_id>/home-calendar', methods=['GET'])
def get_kid_home_calendar(kid_id):
    from src.services.home_calendar import pending_review_days
    kid = get_kid_for_family(kid_id)
    if not kid:
        return jsonify({'error': 'Kid not found'}), 404
    month = request.args.get('month', '')
    family_timezone = metadata.get_family_timezone(str(kid['familyId']))
    conn = get_kid_connection_for(kid, read_only=True)
    try:
        days = pending_review_days(conn, month, family_timezone)
        return jsonify({'pendingDays': days}), 200
    except ValueError as exc:
        return jsonify({'error': str(exc)}), 400
    finally:
        conn.close()


@kids_bp.route('/kids/<kid_id>', methods=['GET'])
def get_kid(kid_id):
    """Get a specific kid"""
    try:
        kid = get_kid_for_family(kid_id)
        if not kid:
            return jsonify({'error': 'Kid not found'}), 404
        view = str(request.args.get('view') or '').strip().lower()
        include_dashboard_metrics = view not in {'practice_session', 'manage'}
        include_ungraded_count = view not in {'practice_home', 'practice_session', 'manage'}

        family_id = str(kid.get('familyId') or '').strip()
        family_timezone = metadata.get_family_timezone(family_id)
        is_super = is_super_family_id(family_id)
        all_category_meta_by_key = get_shared_deck_category_meta_by_key()
        category_meta_by_key = {
            key: meta
            for key, meta in all_category_meta_by_key.items()
            if can_family_access_deck_category(meta, family_id=family_id, is_super=is_super)
        }
        conn = None
        today_session_status_by_deck_category = {}
        try:
            conn = get_kid_connection_for(kid, read_only=True)
        except Exception:
            conn = None
        try:
            if include_dashboard_metrics:
                (
                    today_counts,
                    today_started_counts,
                    today_star_tiers,
                    today_latest_percent,
                    today_latest_target_count,
                    today_latest_tried_count,
                    today_latest_right_count,
                    ungraded_count,
                ) = get_kid_dashboard_stats(
                    kid,
                    category_meta_by_key=category_meta_by_key,
                    type_iii_category_keys=get_type_iii_category_keys(category_meta_by_key),
                    include_ungraded_count=include_ungraded_count,
                    conn=conn,
                    family_timezone=family_timezone,
                )
            else:
                today_counts = defaultdict(int)
                today_started_counts = defaultdict(int)
                today_star_tiers = defaultdict(list)
                today_latest_percent = defaultdict(float)
                today_latest_target_count = defaultdict(int)
                today_latest_tried_count = defaultdict(int)
                today_latest_right_count = defaultdict(int)
                ungraded_count = 0
            opted_in_category_keys = get_kid_opted_in_deck_category_keys(
                kid,
                category_meta_by_key=category_meta_by_key,
                conn=conn,
            )
            practice_target_by_deck_category = get_kid_practice_target_by_deck_category(
                kid,
                opted_in_category_keys,
                category_meta_by_key,
                conn=conn,
            )
            shared_conn = None
            try:
                shared_conn = get_shared_decks_connection(read_only=True)
                today_session_status_by_deck_category = get_kid_session_status_by_deck_category(
                    kid,
                    opted_in_category_keys,
                    conn=conn,
                    family_timezone=family_timezone,
                    shared_conn=shared_conn,
                    family_id=family_id,
                    category_meta_by_key=category_meta_by_key,
                    day=datetime.now(ZoneInfo(family_timezone)).date().isoformat(),
                )
            except Exception:
                today_session_status_by_deck_category = {}
            finally:
                if shared_conn is not None:
                    shared_conn.close()
        finally:
            if conn is not None:
                conn.close()
        if include_dashboard_metrics:
            daily_completed_by_deck_category = get_kid_daily_completed_by_deck_category(
                kid,
                opted_in_category_keys,
                today_counts=today_counts,
            )
            daily_started_by_deck_category = get_kid_daily_completed_by_deck_category(
                kid,
                opted_in_category_keys,
                today_counts=today_started_counts,
            )
            daily_star_tiers_by_deck_category = get_kid_daily_star_tiers_by_deck_category(
                opted_in_category_keys,
                today_star_tiers=today_star_tiers,
            )
            daily_percent_by_deck_category = get_kid_daily_percent_by_deck_category(
                opted_in_category_keys,
                today_latest_percent=today_latest_percent,
            )
        else:
            daily_completed_by_deck_category = {}
            daily_started_by_deck_category = {}
            daily_star_tiers_by_deck_category = {}
            daily_percent_by_deck_category = {}
        daily_target_by_deck_category = {
            key: int(today_latest_target_count.get(key, 0) or 0)
            for key in opted_in_category_keys
        }
        daily_tried_by_deck_category = {
            key: int(today_latest_tried_count.get(key, 0) or 0)
            for key in opted_in_category_keys
        }
        daily_right_by_deck_category = {
            key: int(today_latest_right_count.get(key, 0) or 0)
            for key in opted_in_category_keys
        }
        kid_with_progress = {
            **kid,
            'dailyCompletedCountToday': int(today_counts.get('total', 0) or 0),
            'typeIIIToReviewCount': ungraded_count,
            'optedInDeckCategoryKeys': opted_in_category_keys,
            'dailyCompletedByDeckCategory': daily_completed_by_deck_category,
            'dailyStartedByDeckCategory': daily_started_by_deck_category,
            'dailyStarTiersByDeckCategory': daily_star_tiers_by_deck_category,
            'dailyPercentByDeckCategory': daily_percent_by_deck_category,
            'dailyTargetByDeckCategory': daily_target_by_deck_category,
            'dailyTriedByDeckCategory': daily_tried_by_deck_category,
            'dailyRightByDeckCategory': daily_right_by_deck_category,
            'todaySessionStatusByDeckCategory': today_session_status_by_deck_category,
            'practiceTargetByDeckCategory': practice_target_by_deck_category,
            'deckCategoryMetaByKey': category_meta_by_key,
            'avatarUrl': kid_avatar.avatar_url_for_kid(kid),
        }

        return jsonify(kid_with_progress), 200
    except Exception as e:
        return jsonify({'error': str(e)}), 500


# ============================================================================
# 3. Deck-category opt-in
# ============================================================================

@kids_bp.route('/kids/<kid_id>/deck-categories', methods=['GET'])
def get_kid_deck_categories(kid_id):
    """Get available/opted-in deck categories for one kid."""
    try:
        kid = get_kid_for_family(kid_id)
        if not kid:
            return jsonify({'error': 'Kid not found'}), 404
        family_id = str(kid.get('familyId') or '').strip()
        is_super = is_super_family_id(family_id)

        shared_conn = get_shared_decks_connection(read_only=True)
        try:
            all_categories = get_shared_deck_categories(shared_conn)
        finally:
            shared_conn.close()
        categories = [
            item for item in all_categories
            if can_family_access_deck_category(
                item,
                family_id=family_id,
                is_super=is_super,
            )
        ]

        category_keys = [
            normalize_shared_deck_tag(item.get('category_key'))
            for item in categories
            if normalize_shared_deck_tag(item.get('category_key'))
        ]
        allowed_keys = set(category_keys)
        category_meta_by_key = {}
        for item in categories:
            key = normalize_shared_deck_tag(item.get('category_key'))
            if not key:
                continue
            category_meta_by_key[key] = {
                'display_name': str(item.get('display_name') or '').strip(),
                'behavior_type': str(item.get('behavior_type') or '').strip().lower(),
                'has_chinese_specific_logic': bool(item.get('has_chinese_specific_logic')),
                'is_shared_with_non_super_family': bool(item.get('is_shared_with_non_super_family')),
            }

        kid_conn = get_kid_connection_for(kid, read_only=True)
        try:
            rows = kid_conn.execute(
                f"""
                SELECT category_key
                FROM {KID_DECK_CATEGORY_OPT_IN_TABLE}
                WHERE {KID_DECK_CATEGORY_OPT_IN_COL_IS_OPTED_IN} = TRUE
                ORDER BY category_key ASC
                """
            ).fetchall()
        finally:
            kid_conn.close()

        opted_in_keys = []
        seen = set()
        for row in rows:
            key = normalize_shared_deck_tag(row[0])
            if not key or key not in allowed_keys or key in seen:
                continue
            seen.add(key)
            opted_in_keys.append(key)

        opted_in_key_set = set(opted_in_keys)
        available_keys = [key for key in category_keys if key not in opted_in_key_set]

        return jsonify({
            'kid_id': str(kid.get('id') or ''),
            'available_category_keys': available_keys,
            'opted_in_category_keys': opted_in_keys,
            'all_category_keys': category_keys,
            'category_meta_by_key': category_meta_by_key,
        }), 200
    except Exception as e:
        return jsonify({'error': str(e)}), 500


@kids_bp.route('/kids/<kid_id>/deck-categories', methods=['PUT'])
def update_kid_deck_categories(kid_id):
    """Replace opted-in deck categories for one kid."""
    try:
        kid = get_kid_for_family(kid_id)
        if not kid:
            return jsonify({'error': 'Kid not found'}), 404
        family_id = str(kid.get('familyId') or '').strip()
        is_super = is_super_family_id(family_id)

        payload = request.get_json() or {}
        category_keys = normalize_deck_category_keys(payload.get('categoryKeys'))

        shared_conn = get_shared_decks_connection(read_only=True)
        try:
            allowed_keys = {
                normalize_shared_deck_tag(item.get('category_key'))
                for item in get_shared_deck_categories(shared_conn)
                if can_family_access_deck_category(
                    item,
                    family_id=family_id,
                    is_super=is_super,
                )
                if normalize_shared_deck_tag(item.get('category_key'))
            }
        finally:
            shared_conn.close()

        invalid = [key for key in category_keys if key not in allowed_keys]
        if invalid:
            return jsonify({'error': f'Unknown category key(s): {", ".join(invalid)}'}), 400

        kid_conn = get_kid_connection_for(kid)
        try:
            kid_conn.execute(
                f"UPDATE {KID_DECK_CATEGORY_OPT_IN_TABLE} SET {KID_DECK_CATEGORY_OPT_IN_COL_IS_OPTED_IN} = FALSE"
            )
            if category_keys:
                kid_conn.executemany(
                    f"""
                    INSERT INTO {KID_DECK_CATEGORY_OPT_IN_TABLE} (
                      category_key,
                      {KID_DECK_CATEGORY_OPT_IN_COL_IS_OPTED_IN}
                    )
                    VALUES (?, TRUE)
                    ON CONFLICT (category_key)
                    DO UPDATE SET {KID_DECK_CATEGORY_OPT_IN_COL_IS_OPTED_IN} = TRUE
                    """,
                    [[key] for key in category_keys],
                )
                for key in category_keys:
                    get_or_create_category_orphan_deck(kid_conn, key)
        finally:
            kid_conn.close()

        kid['optedInDeckCategoryKeys'] = list(category_keys)

        return jsonify({
            'updated': True,
            'kid_id': str(kid.get('id') or ''),
            'opted_in_category_keys': category_keys,
        }), 200
    except ValueError as e:
        return jsonify({'error': str(e)}), 400
    except Exception as e:
        return jsonify({'error': str(e)}), 500


# ============================================================================
# 4. Reports — overall, per-session, type-III next-to-grade, per-card
# ============================================================================

@kids_bp.route('/kids/<kid_id>/report', methods=['GET'])
def get_kid_report(kid_id):
    """Get one kid's practice history report for parent view."""
    try:
        kid = get_kid_for_family(kid_id)
        if not kid:
            return jsonify({'error': 'Kid not found'}), 404

        conn = get_kid_connection_for(kid, read_only=True)
        try:
            cards_per_point_by_category = get_cards_per_point_by_category(conn)
            rows = conn.execute(
                """
                WITH unresolved_cards AS (
                    SELECT sr.session_id, sr.card_id
                    FROM session_results sr
                    WHERE sr.card_id IS NOT NULL
                      AND sr.correct != 1
                ),
                session_results_agg AS (
                    SELECT
                        sr.session_id,
                        COUNT(*) AS answer_count,
                        COALESCE(SUM(CASE WHEN sr.response_time_ms IS NULL THEN 0 ELSE sr.response_time_ms END), 0) AS total_response_ms
                    FROM session_results sr
                    GROUP BY sr.session_id
                ),
                unresolved_counts AS (
                    SELECT session_id, COUNT(*) AS unresolved_count
                    FROM unresolved_cards
                    GROUP BY session_id
                )
                SELECT
                    s.id,
                    s.type,
                    s.started_at,
                    s.completed_at,
                    COALESCE(s.planned_count, 0) AS planned_count,
                    COALESCE(s.retry_count, 0) AS retry_count,
                    COALESCE(s.retry_total_response_ms, 0) AS retry_total_response_ms,
                    COALESCE(s.retry_best_rety_correct_count, 0) AS retry_best_rety_correct_count,
                    COALESCE(a.answer_count, 0) AS answer_count,
                    GREATEST(
                        0,
                        COALESCE(a.answer_count, 0) - COALESCE(uc.unresolved_count, 0)
                    ) AS right_count,
                    COALESCE(uc.unresolved_count, 0) AS wrong_count,
                    COALESCE(a.total_response_ms, 0) AS total_response_ms,
                    COALESCE(s.practice_mode, 'na') AS practice_mode,
                    s.delivery_mode,
                    (SELECT COUNT(*) FROM sheet_session_items i WHERE i.session_id = s.id AND i.sheet_kind = 'type2') AS copy_count
                FROM sessions s
                LEFT JOIN session_results_agg a ON a.session_id = s.id
                LEFT JOIN unresolved_counts uc ON uc.session_id = s.id
                ORDER BY COALESCE(s.completed_at, s.started_at) DESC, s.id DESC
                """
            ).fetchall()
        finally:
            conn.close()

        category_meta_by_key = get_shared_deck_category_meta_by_key()
        family_id = str(kid.get('familyId') or '').strip()
        family_timezone = metadata.get_family_timezone(family_id)
        sessions = []
        for row in rows:
            session_id = int(row[0])
            session_type = normalize_shared_deck_tag(row[1])
            session_category_display_name = get_deck_category_display_name(session_type, category_meta_by_key)
            sessions.append({
                'id': session_id,
                'type': row[1],
                'behavior_type': get_session_behavior_type(session_type, category_meta_by_key),
                'category_display_name': session_category_display_name,
                'started_at': row[2].isoformat() if row[2] else None,
                'completed_at': row[3].isoformat() if row[3] else None,
                'planned_count': int(row[4] or 0),
                'retry_count': int(row[5] or 0),
                'retry_total_response_ms': int(row[6] or 0),
                'retry_best_rety_correct_count': int(row[7] or 0),
                'answer_count': int(row[8] or 0),
                'right_count': int(row[9] or 0),
                'wrong_count': int(row[10] or 0),
                'total_response_ms': int(row[11] or 0),
                'practice_mode': normalize_session_practice_mode(row[12]),
                'delivery_mode': row[13],
                'grading_policy': 'completion' if int(row[14] or 0) > 0 else 'per_item',
                'completed_practice_count': int(row[14] or 0) if row[3] else 0,
            })

        return jsonify({
            'kid': {
                'id': kid.get('id'),
                'name': kid.get('name'),
                'avatarUrl': kid_avatar.avatar_url_for_kid(kid),
            },
            'family_timezone': family_timezone,
            'cardsPerPointByCategory': cards_per_point_by_category,
            'sessions': sessions
        }), 200
    except Exception as e:
        return jsonify({'error': str(e)}), 500


@kids_bp.route('/kids/<kid_id>/report/sessions/<session_id>', methods=['GET'])
def get_kid_report_session_detail(kid_id, session_id):
    """Get detailed card-level results for one session in parent report view."""
    try:
        kid = get_kid_for_family(kid_id)
        if not kid:
            return jsonify({'error': 'Kid not found'}), 404

        try:
            session_id_int = int(session_id)
        except (TypeError, ValueError):
            return jsonify({'error': 'Invalid session id'}), 400

        conn = get_kid_connection_for(kid, read_only=True)
        session_row = conn.execute(
            """
            SELECT
                id,
                type,
                started_at,
                completed_at,
                COALESCE(planned_count, 0),
                COALESCE(retry_count, 0),
                COALESCE(retry_total_response_ms, 0),
                COALESCE(retry_best_rety_correct_count, 0),
                COALESCE(practice_mode, 'na') AS practice_mode,
                delivery_mode
            FROM sessions
            WHERE id = ?
            """,
            [session_id_int]
        ).fetchone()
        if not session_row:
            conn.close()
            return jsonify({'error': 'Session not found'}), 404

        def _session_source_deck_label(local_deck_name):
            local_name = str(local_deck_name or '').strip()
            if not local_name:
                return ''
            if local_name == get_category_orphan_deck_name(session_type):
                return 'Personal Deck'
            _, _, tail_name = local_name.partition('__')
            return tail_name.strip() or local_name

        result_rows = conn.execute(
            """
            SELECT
                sr.id,
                sr.card_id,
                sr.correct,
                COALESCE(sr.response_time_ms, 0) AS response_time_ms,
                sr.timestamp,
                c.front,
                c.back,
                d.name,
                lra.file_name,
                lra.mime_type,
                t1.distractor_answers,
                t1.submitted_answers,
                t1.submitted_grades,
                t4.prompt,
                t4.answer,
                t4.submitted_answers,
                t4.submitted_grades,
                d.tags
            FROM session_results sr
            LEFT JOIN cards c ON c.id = sr.card_id
            LEFT JOIN decks d ON d.id = c.deck_id
            LEFT JOIN lesson_reading_audio lra ON lra.result_id = sr.id
            LEFT JOIN type1_result_item t1 ON t1.result_id = sr.id
            LEFT JOIN type4_result_item t4 ON t4.result_id = sr.id
            WHERE sr.session_id = ?
            ORDER BY sr.id ASC
            """,
            [session_id_int]
        ).fetchall()
        parent_finalized = has_session_finalization_point_event(conn, session_row[3])
        session_type = normalize_shared_deck_tag(session_row[1])
        session_behavior_type = get_session_behavior_type(session_type)
        category_meta_by_key = get_shared_deck_category_meta_by_key()
        session_category_meta = category_meta_by_key.get(session_type) or {}
        session_category_display_name = get_deck_category_display_name(session_type, category_meta_by_key)
        cards_per_point = 0
        awarded_points = None
        shared_source_tags = {}
        family_id = str(kid.get('familyId') or '').strip()
        if family_id:
            shared_conn = get_shared_decks_connection(read_only=True)
            try:
                if is_type_iii_session_type(session_type):
                    shared_source_tags = get_shared_deck_tags_by_materialized_names(
                        shared_conn, {str(row[7] or '').strip() for row in result_rows},
                    )
                in_app_rules = list_family_rules(
                    shared_conn,
                    family_id,
                    rule_kind=RULE_KIND_IN_APP_CHORE,
                    include_inactive=True,
                )
                matching_rules = [
                    rule for rule in in_app_rules
                    if normalize_shared_deck_tag(rule.get('triggerKey')) == session_type
                ]
                matching_rule = next(
                    (rule for rule in matching_rules if bool(rule.get('isActive'))),
                    None,
                )
                if matching_rule:
                    cards_per_point = get_cards_per_point(conn, session_type)
                rule_ids = [int(rule['ruleId']) for rule in matching_rules if rule.get('ruleId') is not None]
                if session_row[3] is not None and rule_ids:
                    placeholders = ', '.join(['?'] * len(rule_ids))
                    event_row = conn.execute(
                        f"""
                        SELECT COUNT(*), COALESCE(SUM(points_delta), 0)
                        FROM point_event
                        WHERE created_at = ? AND rule_id IN ({placeholders})
                        """,
                        [session_row[3], *rule_ids],
                    ).fetchone()
                    if event_row and int(event_row[0] or 0) > 0:
                        awarded_points = int(event_row[1] or 0)
            finally:
                shared_conn.close()
        sheet_task = None
        if session_row[9] == 'sheet':
            from src.services.sheet_tasks import get_sheet_task
            sheet_task = get_sheet_task(conn, session_id_int)
        conn.close()

        answers = []
        right_cards = []
        wrong_cards = []
        for row in result_rows:
            correct_score = int(row[2] or 0)
            type1_distractor_answers = [
                str(a).strip()
                for a in list(row[10] or [])
                if str(a or '').strip()
            ]
            type1_submitted_answers = [str(a or '') for a in list(row[11] or [])]
            type1_submitted_grades = [int(g) for g in list(row[12] or [])]
            materialized_prompt = str(row[13] or '').strip()
            materialized_answer = str(row[14] or '').strip()
            type4_submitted_answers = [
                str(a).strip()
                for a in list(row[15] or [])
                if str(a or '').strip()
            ]
            type4_submitted_grades = [int(g) for g in list(row[16] or [])]
            submitted_answers = (
                type4_submitted_answers
                if materialized_prompt or materialized_answer or type4_submitted_answers
                else type1_submitted_answers
            )
            submitted_grades = (
                type4_submitted_grades
                if materialized_prompt or materialized_answer or type4_submitted_grades
                else type1_submitted_grades
            )
            item = {
                'result_id': int(row[0]),
                'card_id': int(row[1]) if row[1] is not None else None,
                'correct_score': correct_score,
                'correct': correct_score == 1 or correct_score <= -2,
                'response_time_ms': int(row[3] or 0),
                'timestamp': row[4].isoformat() if row[4] else None,
                'front': row[5] or '',
                'back': row[6] or '',
                'source_deck_name': str(row[7] or '').strip(),
                'source_deck_label': _session_source_deck_label(row[7]),
                'source_deck_tags': shared_source_tags.get(str(row[7] or '').strip(), list(row[17] or [])),
                'grade_status': (
                    'pass' if correct_score == 1 or correct_score <= -2
                    else ('partial' if correct_score == 2 else ('fail' if correct_score < 0 else 'unknown'))
                ),
                'audio_file_name': row[8] or None,
                'audio_mime_type': row[9] or None,
                'audio_url': f"/api/kids/{kid_id}/lesson-reading/audio/{row[8]}" if row[8] else None,
                'distractor_answers': type1_distractor_answers,
                'materialized_prompt': materialized_prompt,
                'materialized_answer': materialized_answer,
                'submitted_answers': submitted_answers,
                'submitted_grades': submitted_grades,
            }
            answers.append(item)
            if correct_score == 1 or correct_score <= -2:
                right_cards.append(item)
            elif correct_score < 0 or correct_score == 2:
                wrong_cards.append(item)

        normalized_practice_mode = normalize_session_practice_mode(session_row[8])
        drill_speed_target_ms = None
        if is_drill_session_practice_mode(normalized_practice_mode):
            speed_conn = get_kid_connection_for(kid, read_only=True)
            try:
                drill_speed_target_ms = get_category_drill_speed_cutoff_ms_for_kid(
                    speed_conn, session_type,
                )
            finally:
                speed_conn.close()

        point_eligible_count = len(answers) if sheet_task else len(answers) - len(wrong_cards)
        if sheet_task and sheet_task['grading_policy'] == 'completion':
            point_eligible_count = int(sheet_task['planned_count']) if sheet_task['status'] == 'reviewed' else 0

        return jsonify({
            'kid': {
                'id': kid.get('id'),
                'name': kid.get('name'),
                'avatarUrl': kid_avatar.avatar_url_for_kid(kid),
            },
            'session': {
                'id': int(session_row[0]),
                'type': session_row[1],
                'behavior_type': session_behavior_type,
                'has_chinese_specific_logic': bool(session_category_meta.get('has_chinese_specific_logic')),
                'category_display_name': session_category_display_name,
                'started_at': session_row[2].isoformat() if session_row[2] else None,
                'completed_at': session_row[3].isoformat() if session_row[3] else None,
                'planned_count': int(session_row[4] or 0),
                'retry_count': int(session_row[5] or 0),
                'retry_total_response_ms': int(session_row[6] or 0),
                'retry_best_rety_correct_count': int(session_row[7] or 0),
                'practice_mode': normalized_practice_mode,
                'delivery_mode': session_row[9],
                'drill_speed_target_ms': drill_speed_target_ms,
                'answer_count': len(answers),
                'right_count': len(right_cards),
                'wrong_count': len(wrong_cards),
                'cards_per_point': cards_per_point,
                # Early finalization credits answered cards except unresolved
                # wrong / partial answers. A normally completed clean session
                # still credits all of its cards through the usual path.
                'point_eligible_card_count': point_eligible_count,
                'projected_points': point_eligible_count // cards_per_point if cards_per_point else 0,
                'awarded_points': awarded_points,
                'parent_finalized': parent_finalized,
            },
            'right_cards': right_cards,
            'wrong_cards': wrong_cards,
            'answers': answers,
            'sheet_task': sheet_task,
        }), 200
    except Exception as e:
        return jsonify({'error': str(e)}), 500


@kids_bp.route('/kids/<kid_id>/report/sessions/<session_id>/finish-here', methods=['POST'])
def finish_kid_report_session_here(kid_id, session_id):
    """End a saved session and write its ledger receipt exactly once.

    The point event (including a zero-point event) is the durable finalization
    marker. No session-schema column is needed.
    """
    try:
        kid = get_kid_for_family(kid_id)
        if not kid:
            return jsonify({'error': 'Kid not found'}), 404
        try:
            session_id_int = int(session_id)
        except (TypeError, ValueError):
            return jsonify({'error': 'Invalid session id'}), 400

        family_id = str(kid.get('familyId') or '').strip()
        if not family_id:
            return jsonify({'error': 'Family login required'}), 401

        shared_conn = get_shared_decks_connection(read_only=True)
        try:
            all_rules = list_family_rules(
                shared_conn,
                family_id,
                rule_kind=RULE_KIND_IN_APP_CHORE,
                include_inactive=True,
            )
        finally:
            shared_conn.close()

        conn = get_kid_connection_for(kid)
        try:
            mode_row = conn.execute('SELECT delivery_mode, practice_mode FROM sessions WHERE id = ?', [session_id_int]).fetchone()
            if mode_row and mode_row[0] == 'sheet':
                return jsonify({'error': 'Use printed-work review to complete a sheet task'}), 409
            if mode_row and mode_row[1] == 'parent_review':
                return jsonify({'error': 'Use parent review to grade this session'}), 409
            conn.execute('BEGIN TRANSACTION')
            row = conn.execute(
                """
                SELECT
                    s.type,
                    s.completed_at,
                    COALESCE(s.planned_count, 0) AS planned_count,
                    COUNT(sr.id) AS answer_count,
                    COALESCE(SUM(CASE
                        WHEN sr.correct = ? OR sr.correct = ? THEN 1
                        ELSE 0
                    END), 0) AS unresolved_count
                FROM sessions s
                LEFT JOIN session_results sr ON sr.session_id = s.id
                WHERE s.id = ?
                GROUP BY s.type, s.completed_at, s.planned_count
                """,
                [SESSION_RESULT_WRONG_UNRESOLVED, SESSION_RESULT_PARTIAL, session_id_int],
            ).fetchone()
            if row is None:
                conn.execute('ROLLBACK')
                return jsonify({'error': 'Session not found'}), 404

            session_type, completed_at, planned_count, answer_count, unresolved_count = row
            planned_count = max(0, int(planned_count or 0))
            answer_count = max(0, int(answer_count or 0))
            unresolved_count = max(0, int(unresolved_count or 0))
            if completed_at is None:
                conn.execute('ROLLBACK')
                return jsonify({'error': 'Only saved sessions can be ended here'}), 409
            if answer_count <= 0:
                conn.execute('ROLLBACK')
                return jsonify({'error': 'Finish at least one card before ending this session'}), 409
            if planned_count <= answer_count and unresolved_count <= 0:
                conn.execute('ROLLBACK')
                return jsonify({'error': 'This session is already complete'}), 409
            if has_session_finalization_point_event(conn, completed_at):
                conn.execute('ROLLBACK')
                return jsonify({'error': 'This session has already been ended'}), 409

            session_key = normalize_shared_deck_tag(session_type)
            active_rule = next((
                rule for rule in all_rules
                if bool(rule.get('isActive'))
                and normalize_shared_deck_tag(rule.get('triggerKey')) == session_key
            ), None)
            marker_rule = active_rule or next((
                rule for rule in all_rules
                if normalize_shared_deck_tag(rule.get('triggerKey')) == session_key
            ), None)
            if not marker_rule:
                conn.execute('ROLLBACK')
                return jsonify({'error': 'This activity needs a point rule before it can be ended'}), 409

            cards_per_point = get_cards_per_point(conn, session_key) if active_rule else 0
            point_eligible_card_count = max(0, answer_count - unresolved_count)
            awarded_points = (
                point_eligible_card_count // cards_per_point
                if cards_per_point else 0
            )
            insert_point_event(
                conn,
                marker_rule['ruleId'],
                awarded_points,
                note=session_finalization_note(answer_count, planned_count),
                created_at=completed_at,
            )

            conn.execute(
                'UPDATE sessions SET planned_count = ? WHERE id = ?',
                [answer_count, session_id_int],
            )
            conn.execute('COMMIT')
            return jsonify({
                'message': 'Session ended',
                'plannedCount': answer_count,
                'answerCount': answer_count,
                'pointEligibleCardCount': point_eligible_card_count,
                'pointsAwarded': awarded_points,
            }), 200
        except Exception:
            try:
                conn.execute('ROLLBACK')
            except Exception:
                pass
            raise
        finally:
            conn.close()
    except Exception as e:
        return jsonify({'error': str(e)}), 500


@kids_bp.route('/kids/<kid_id>/report/sessions/<session_id>', methods=['DELETE'])
def delete_kid_report_session(kid_id, session_id):
    """Delete one session + its result rows.

    Critical-password-gated. Used by parents to remove an unwanted session
    (e.g. one the kid abandoned or that the parent considers invalid).
    """
    try:
        auth_err = require_critical_password()
        if auth_err:
            return auth_err
        kid = get_kid_for_family(kid_id)
        if not kid:
            return jsonify({'error': 'Kid not found'}), 404
        try:
            session_id_int = int(session_id)
        except (TypeError, ValueError):
            return jsonify({'error': 'Invalid session id'}), 400

        from src.services.sheet_tasks import SHEET_TASK_LOCK
        with SHEET_TASK_LOCK:
            conn = get_kid_connection_for(kid)
            try:
                session_row = conn.execute(
                    "SELECT type, completed_at, delivery_mode FROM sessions WHERE id = ?",
                    [session_id_int],
                ).fetchone()
                if session_row is None:
                    return jsonify({'error': 'Session not found'}), 404
                is_sheet = session_row[2] == 'sheet'
                if is_sheet:
                    conn.execute('BEGIN TRANSACTION')
                try:
                    session_type = session_row[0]
                    session_completed_at = session_row[1]

                    kid_audio_dir = get_kid_type3_audio_dir(kid)
                    delete_session_with_recompute(
                        conn,
                        session_id_int,
                        kid_audio_dir=kid_audio_dir,
                    )

                    # Drop the in-app-chore points auto-awarded for this session — they
                    # carry no session FK, so deleting the session would otherwise orphan
                    # them. The parent's manual refresh would not re-create them (the
                    # source session is gone), so the cleanup must happen here.
                    family_id = str(kid.get('familyId') or '').strip()
                    if family_id and session_completed_at is not None:
                        shared_conn = get_shared_decks_connection(read_only=True)
                        try:
                            delete_in_app_chore_events_for_session(
                                conn,
                                shared_conn,
                                family_id,
                                session_type,
                                session_completed_at,
                            )
                        finally:
                            shared_conn.close()
                    if is_sheet:
                        conn.execute('COMMIT')
                except Exception:
                    if is_sheet:
                        conn.execute('ROLLBACK')
                    raise
            finally:
                conn.close()
        return jsonify({'message': 'Session deleted'}), 200
    except Exception as e:
        return jsonify({'error': str(e)}), 500


@kids_bp.route('/kids/<kid_id>/report/type-iii/next-to-grade', methods=['GET'])
def get_kid_type_iii_next_to_grade(kid_id):
    """Return the latest type-III session that still has ungraded cards."""
    try:
        kid = get_kid_for_family(kid_id)
        if not kid:
            return jsonify({'error': 'Kid not found'}), 404

        category_meta_by_key = get_shared_deck_category_meta_by_key()
        requested_category_key = normalize_shared_deck_tag(request.args.get('categoryKey'))
        if requested_category_key:
            category_meta = category_meta_by_key.get(requested_category_key)
            if not isinstance(category_meta, dict):
                return jsonify({'error': 'Unknown categoryKey'}), 400
            behavior_type = str(category_meta.get('behavior_type') or '').strip().lower()
            if behavior_type != DECK_CATEGORY_BEHAVIOR_TYPE_III:
                return jsonify({'error': 'categoryKey must be a type-III deck category'}), 400
            type_iii_category_keys = [requested_category_key]
        else:
            type_iii_category_keys = get_type_iii_category_keys(category_meta_by_key)

        if not type_iii_category_keys:
            return jsonify({
                'session_id': None,
                'latest_session_id': None,
                'has_ungraded': False,
            }), 200

        placeholders = ', '.join(['?'] * len(type_iii_category_keys))
        conn = get_kid_connection_for(kid, read_only=True)

        ungraded_row = conn.execute(
            f"""
            SELECT s.id
            FROM sessions s
            JOIN session_results sr ON sr.session_id = s.id
            WHERE s.type IN ({placeholders})
              AND s.completed_at IS NOT NULL
              AND sr.correct = 0
            GROUP BY s.id, s.completed_at
            ORDER BY s.completed_at DESC, s.id DESC
            LIMIT 1
            """,
            type_iii_category_keys,
        ).fetchone()

        latest_row = conn.execute(
            f"""
            SELECT s.id
            FROM sessions s
            WHERE s.type IN ({placeholders})
              AND s.completed_at IS NOT NULL
            ORDER BY s.completed_at DESC, s.id DESC
            LIMIT 1
            """,
            type_iii_category_keys,
        ).fetchone()
        conn.close()

        return jsonify({
            'session_id': int(ungraded_row[0]) if ungraded_row else None,
            'latest_session_id': int(latest_row[0]) if latest_row else None,
            'has_ungraded': bool(ungraded_row),
        }), 200
    except Exception as e:
        return jsonify({'error': str(e)}), 500


@kids_bp.route('/kids/<kid_id>/report/cards/<card_id>', methods=['GET'])
def get_kid_report_card_detail(kid_id, card_id):
    """Get full practice history for one card in parent report view."""
    try:
        kid = get_kid_for_family(kid_id)
        if not kid:
            return jsonify({'error': 'Kid not found'}), 404

        try:
            card_id_int = int(card_id)
        except (TypeError, ValueError):
            return jsonify({'error': 'Invalid card id'}), 400

        category_key = normalize_shared_deck_tag(request.args.get('categoryKey'))
        conn = get_kid_connection_for(kid, read_only=True)
        card_row = conn.execute(
            """
            SELECT
                c.id,
                c.front,
                c.back,
                c.created_at,
                d.id,
                d.name,
                d.tags
            FROM cards c
            JOIN decks d ON d.id = c.deck_id
            WHERE c.id = ?
            """,
            [card_id_int]
        ).fetchone()
        if not card_row:
            conn.close()
            return jsonify({'error': 'Card not found'}), 404

        with get_shared_decks_connection(read_only=True) as shared_conn:
            shared_tags = get_shared_deck_tags_by_materialized_names(shared_conn, [card_row[5]])
        deck_tags = shared_tags.get(card_row[5], list(card_row[6] or []))

        queue_preview = None
        category_meta_by_key = get_shared_deck_category_meta_by_key()
        session_behavior_type = get_session_behavior_type(category_key, category_meta_by_key)
        if category_key and session_behavior_type != DECK_CATEGORY_BEHAVIOR_TYPE_IV:
            hydrate_kid_category_config_from_db(
                kid,
                category_meta_by_key=category_meta_by_key,
                conn=conn,
            )
            sources = get_shared_merged_source_decks_for_kid(conn, kid, category_key)
            practice_source_ids = [
                int(source['local_deck_id'])
                for source in sources
                if bool(source.get('included_in_queue'))
                and int(source.get('active_card_count') or 0) > 0
            ]
            if practice_source_ids:
                priority_preview = build_practice_priority_preview_for_decks(
                    conn,
                    practice_source_ids,
                    category_key,
                    session_behavior_type,
                )
                details = priority_preview['details_by_card_id'].get(card_id_int) or {}
                queue_rank = details.get('order')
                queue_total = len(priority_preview['order_by_card_id'])
                queue_response_time = details.get('queue_correct_response_time')
                baseline = priority_preview.get('subject_baseline') or {}
                p50 = baseline.get('p50_correct_time')
                p95 = baseline.get('p95_correct_time')
                speed_percentile = None
                if (
                    isinstance(queue_response_time, (int, float)) and queue_response_time > 0
                    and isinstance(p50, (int, float))
                    and isinstance(p95, (int, float))
                    and p95 > p50
                ):
                    speed_percentile = round(max(1, min(99, 50 + ((queue_response_time - p50) / (p95 - p50)) * 45)))
                session_card_count = min(
                    get_category_session_card_count_for_kid(kid, category_key),
                    queue_total,
                )
                queue_preview = {
                    'speed_percentile': speed_percentile,
                    'queue_response_time_ms': queue_response_time,
                    'queue_included_result_ids': details.get('queue_included_result_ids') or [],
                    'queue_excluded_result_ids': details.get('queue_excluded_result_ids') or [],
                    'queue_rank': int(queue_rank) if queue_rank else None,
                    'queue_total': queue_total,
                    'in_next_session': bool(queue_rank and int(queue_rank) <= session_card_count),
                }

        attempts_rows = conn.execute(
            """
            SELECT
                sr.id,
                sr.correct,
                COALESCE(sr.response_time_ms, 0) AS response_time_ms,
                sr.timestamp,
                s.id AS session_id,
                s.type AS session_type,
                s.started_at,
                s.completed_at,
                COALESCE(s.retry_total_response_ms, 0) AS retry_total_response_ms,
                lra.file_name,
                lra.mime_type,
                t1.distractor_answers,
                t1.submitted_answers,
                t1.submitted_grades,
                t4.prompt,
                t4.answer,
                t4.submitted_answers,
                t4.submitted_grades,
                s.delivery_mode
            FROM session_results sr
            JOIN sessions s ON s.id = sr.session_id
            LEFT JOIN lesson_reading_audio lra ON lra.result_id = sr.id
            LEFT JOIN type1_result_item t1 ON t1.result_id = sr.id
            LEFT JOIN type4_result_item t4 ON t4.result_id = sr.id
            WHERE sr.card_id = ?
            ORDER BY COALESCE(s.completed_at, s.started_at, sr.timestamp) ASC, sr.id ASC
            """,
            [card_id_int]
        ).fetchall()
        conn.close()

        attempts = []
        right_count = 0
        wrong_count = 0
        ungraded_count = 0
        response_sum_ms = 0
        timed_attempt_count = 0
        for row in attempts_rows:
            correct_score = int(row[1] or 0)
            is_correct = correct_score == 1 or correct_score <= -2
            response_ms = int(row[2] or 0)
            session_type = normalize_shared_deck_tag(row[5])
            session_behavior_type = get_session_behavior_type(session_type, category_meta_by_key)
            type1_distractor_answers = [
                str(a).strip()
                for a in list(row[11] or [])
                if str(a or '').strip()
            ]
            type1_submitted_answers = [str(a or '') for a in list(row[12] or [])]
            type1_submitted_grades = [int(g) for g in list(row[13] or [])]
            materialized_prompt = str(row[14] or '').strip()
            materialized_answer = str(row[15] or '').strip()
            type4_submitted_answers = [
                str(a).strip()
                for a in list(row[16] or [])
                if str(a or '').strip()
            ]
            type4_submitted_grades = [int(g) for g in list(row[17] or [])]
            submitted_answers = (
                type4_submitted_answers
                if materialized_prompt or materialized_answer or type4_submitted_answers
                else type1_submitted_answers
            )
            submitted_grades = (
                type4_submitted_grades
                if materialized_prompt or materialized_answer or type4_submitted_grades
                else type1_submitted_grades
            )
            attempt_submission_count = max(1, len(submitted_answers)) if materialized_prompt else 1
            avg_response_ms = float(response_ms)
            if materialized_prompt and attempt_submission_count > 1:
                avg_response_ms = (
                    float(response_ms) + float(int(row[8] or 0))
                ) / float(attempt_submission_count)
            attempts.append({
                'result_id': int(row[0]),
                'correct': is_correct,
                'correct_score': correct_score,
                'grade_status': (
                    'pass' if is_correct
                    else ('partial' if correct_score == 2 else ('fail' if correct_score < 0 else 'ungraded'))
                ),
                'response_time_ms': response_ms,
                'avg_response_ms': avg_response_ms,
                'timestamp': row[3].isoformat() if row[3] else None,
                'session_id': int(row[4]) if row[4] is not None else None,
                'session_type': row[5],
                'delivery_mode': row[18],
                'session_behavior_type': session_behavior_type,
                'session_category_display_name': get_deck_category_display_name(session_type, category_meta_by_key),
                'session_started_at': row[6].isoformat() if row[6] else None,
                'session_completed_at': row[7].isoformat() if row[7] else None,
                'retry_total_response_ms': int(row[8] or 0),
                'audio_file_name': row[9] or None,
                'audio_mime_type': row[10] or None,
                'audio_url': f"/api/kids/{kid_id}/lesson-reading/audio/{row[9]}" if row[9] else None,
                'distractor_answers': type1_distractor_answers,
                'materialized_prompt': materialized_prompt,
                'materialized_answer': materialized_answer,
                'submitted_answers': submitted_answers,
                'submitted_grades': submitted_grades,
            })
            if row[18] != 'sheet':
                response_sum_ms += avg_response_ms
                timed_attempt_count += 1
            if correct_score == 1 or correct_score <= SESSION_RESULT_RETRY_FIXED_FIRST:
                right_count += 1
            elif correct_score < 0:
                wrong_count += 1
            else:
                ungraded_count += 1

        attempts_count = len(attempts)
        avg_response_ms = (response_sum_ms / timed_attempt_count) if timed_attempt_count > 0 else 0
        graded_count = right_count + wrong_count
        accuracy_pct = ((right_count * 100.0) / graded_count) if graded_count > 0 else 0

        return jsonify({
            'kid': {
                'id': kid.get('id'),
                'name': kid.get('name'),
                'avatarUrl': kid_avatar.avatar_url_for_kid(kid),
            },
            'card': {
                'id': int(card_row[0]),
                'front': card_row[1] or '',
                'back': card_row[2] or '',
                'created_at': card_row[3].isoformat() if card_row[3] else None,
                'deck_id': int(card_row[4]) if card_row[4] is not None else None,
                'deck_name': card_row[5] or '',
                'deck_tags': deck_tags,
                'chinese_back_content': str(
                    (category_meta_by_key.get(category_key) or {}).get('chinese_back_content') or ''
                ).strip().lower(),
            },
            'summary': {
                'attempt_count': attempts_count,
                'right_count': right_count,
                'wrong_count': wrong_count,
                'ungraded_count': ungraded_count,
                'accuracy_pct': accuracy_pct,
                'avg_response_ms': avg_response_ms,
            },
            'queue_preview': queue_preview,
            'attempts': attempts,
        }), 200
    except Exception as e:
        return jsonify({'error': str(e)}), 500


# ============================================================================
# 5. Report mutations — grade override + response-time backfill
# ============================================================================

@kids_bp.route('/kids/<kid_id>/report/sessions/<session_id>/results/<result_id>/grade', methods=['PUT'])
def grade_kid_report_session_result(kid_id, session_id, result_id):
    """Persist parent pass/fail grade for one session result row."""
    try:
        kid = get_kid_for_family(kid_id)
        if not kid:
            return jsonify({'error': 'Kid not found'}), 404

        try:
            session_id_int = int(session_id)
            result_id_int = int(result_id)
        except (TypeError, ValueError):
            return jsonify({'error': 'Invalid session id or result id'}), 400

        data = request.get_json() or {}
        review_grade_raw = str(data.get('reviewGrade') or '').strip().lower()
        if review_grade_raw not in ('pass', 'fail', 'clear'):
            return jsonify({'error': 'reviewGrade must be "pass", "fail", or "clear"'}), 400

        conn = get_kid_connection_for(kid)
        target = conn.execute(
            """
            SELECT sr.id, sr.correct, s.type
            FROM session_results sr
            JOIN sessions s ON s.id = sr.session_id
            WHERE sr.id = ? AND sr.session_id = ?
            LIMIT 1
            """,
            [result_id_int, session_id_int],
        ).fetchone()
        if not target:
            conn.close()
            return jsonify({'error': 'Session result not found'}), 404

        session_type = normalize_shared_deck_tag(target[2])
        if not is_type_iii_session_type(session_type):
            conn.close()
            return jsonify({'error': 'Only type-III session results support grading'}), 400

        if review_grade_raw == 'clear':
            mapped_correct = 0
            grade_status = ''
        else:
            mapped_correct = 1 if review_grade_raw == 'pass' else -1
            grade_status = review_grade_raw

        conn.execute(
            "UPDATE session_results SET correct = ? WHERE id = ?",
            [mapped_correct, result_id_int]
        )
        conn.close()

        return jsonify({
            'result_id': result_id_int,
            'correct_score': mapped_correct,
            'grade_status': grade_status,
        }), 200
    except Exception as e:
        return jsonify({'error': str(e)}), 500


@kids_bp.route('/kids/<kid_id>/report/results/<result_id>/response-time', methods=['PUT'])
def backfill_kid_report_result_response_time(kid_id, result_id):
    """Backfill type-III response time from browser-observed audio duration."""
    try:
        kid = get_kid_for_family(kid_id)
        if not kid:
            return jsonify({'error': 'Kid not found'}), 404

        try:
            result_id_int = int(result_id)
        except (TypeError, ValueError):
            return jsonify({'error': 'Invalid result id'}), 400
        if result_id_int <= 0:
            return jsonify({'error': 'Invalid result id'}), 400

        data = request.get_json() or {}
        try:
            response_time_ms = int(data.get('responseTimeMs'))
        except (TypeError, ValueError):
            return jsonify({'error': 'responseTimeMs must be an integer'}), 400
        if response_time_ms <= 0:
            return jsonify({'error': 'responseTimeMs must be > 0'}), 400

        conn = get_kid_connection_for(kid)
        try:
            row = conn.execute(
                """
                SELECT
                    sr.id,
                    COALESCE(sr.response_time_ms, 0) AS response_time_ms,
                    s.type
                FROM session_results sr
                JOIN sessions s ON s.id = sr.session_id
                WHERE sr.id = ?
                LIMIT 1
                """,
                [result_id_int]
            ).fetchone()
            if not row:
                return jsonify({'error': 'Session result not found'}), 404

            current_ms = int(row[1] or 0)
            session_type = normalize_shared_deck_tag(row[2])
            if not is_type_iii_session_type(session_type):
                return jsonify({'error': 'Only type-III results support duration backfill'}), 400

            updated = False
            if current_ms <= 0:
                conn.execute(
                    "UPDATE session_results SET response_time_ms = ? WHERE id = ?",
                    [response_time_ms, result_id_int]
                )
                updated = True

            return jsonify({
                'result_id': result_id_int,
                'updated': bool(updated),
                'response_time_ms': int(response_time_ms if updated else current_ms),
            }), 200
        finally:
            conn.close()
    except Exception as e:
        return jsonify({'error': str(e)}), 500


# ============================================================================
# 6. Kid update + delete
# ============================================================================

@kids_bp.route('/kids/<kid_id>', methods=['PUT'])
def update_kid(kid_id):
    """Update a specific kid's metadata"""
    try:
        family_id = current_family_id()
        if not family_id:
            return jsonify({'error': 'Family login required'}), 401
        kid = get_kid_for_family(kid_id)
        if not kid:
            return jsonify({'error': 'Kid not found'}), 404

        data = request.get_json() or {}
        metadata_updates = {}
        session_count_updates_by_key = {}
        include_orphan_updates_by_key = {}
        drill_speed_updates_by_key = {}
        category_meta_by_key = get_shared_deck_category_meta_by_key()
        all_category_keys = {
            normalize_shared_deck_tag(raw_key)
            for raw_key in category_meta_by_key.keys()
            if normalize_shared_deck_tag(raw_key)
        }

        if SESSION_CARD_COUNT_BY_CATEGORY_FIELD in data:
            raw_map = data.get(SESSION_CARD_COUNT_BY_CATEGORY_FIELD)
            if not isinstance(raw_map, dict):
                return jsonify({'error': f'{SESSION_CARD_COUNT_BY_CATEGORY_FIELD} must be an object'}), 400
            card_count_by_category = get_kid_active_card_count_by_deck_category(kid)
            mode_conn = get_kid_connection_for(kid, read_only=True)
            try:
                sheet_mode_keys = {row[0] for row in mode_conn.execute("SELECT category_key FROM deck_category_opt_in WHERE task_delivery_mode = 'sheet'").fetchall()}
            finally:
                mode_conn.close()
            for raw_key, raw_value in raw_map.items():
                key = normalize_shared_deck_tag(raw_key)
                if key not in all_category_keys:
                    return jsonify({'error': f'Unknown category key in {SESSION_CARD_COUNT_BY_CATEGORY_FIELD}: {raw_key}'}), 400
                try:
                    parsed = int(raw_value)
                except (TypeError, ValueError):
                    return jsonify({'error': f'{SESSION_CARD_COUNT_BY_CATEGORY_FIELD}.{key} must be an integer'}), 400
                if parsed < 0:
                    return jsonify({'error': f'{SESSION_CARD_COUNT_BY_CATEGORY_FIELD}.{key} must be 0 or more'}), 400
                behavior_type = str(
                    (category_meta_by_key.get(key) or {}).get('behavior_type') or ''
                ).strip().lower()
                if behavior_type != DECK_CATEGORY_BEHAVIOR_TYPE_IV and key not in sheet_mode_keys:
                    cap = int(card_count_by_category.get(key, 0))
                    if parsed > cap:
                        return jsonify({
                            'error': (
                                f'{SESSION_CARD_COUNT_BY_CATEGORY_FIELD}.{key} '
                                f'cannot exceed {cap} (active card count for this category)'
                            ),
                        }), 400
                session_count_updates_by_key[key] = parsed

        if INCLUDE_ORPHAN_BY_CATEGORY_FIELD in data:
            raw_map = data.get(INCLUDE_ORPHAN_BY_CATEGORY_FIELD)
            if not isinstance(raw_map, dict):
                return jsonify({'error': f'{INCLUDE_ORPHAN_BY_CATEGORY_FIELD} must be an object'}), 400
            for raw_key, raw_value in raw_map.items():
                key = normalize_shared_deck_tag(raw_key)
                if key not in all_category_keys:
                    return jsonify({'error': f'Unknown category key in {INCLUDE_ORPHAN_BY_CATEGORY_FIELD}: {raw_key}'}), 400
                if not isinstance(raw_value, bool):
                    return jsonify({'error': f'{INCLUDE_ORPHAN_BY_CATEGORY_FIELD}.{key} must be a boolean'}), 400
                include_orphan_updates_by_key[key] = raw_value

        if DRILL_SPEED_CUTOFF_MS_BY_CATEGORY_FIELD in data:
            raw_map = data.get(DRILL_SPEED_CUTOFF_MS_BY_CATEGORY_FIELD)
            if not isinstance(raw_map, dict):
                return jsonify({'error': f'{DRILL_SPEED_CUTOFF_MS_BY_CATEGORY_FIELD} must be an object'}), 400
            for raw_key, raw_value in raw_map.items():
                key = normalize_shared_deck_tag(raw_key)
                if key not in all_category_keys:
                    return jsonify({'error': f'Unknown category key in {DRILL_SPEED_CUTOFF_MS_BY_CATEGORY_FIELD}: {raw_key}'}), 400
                try:
                    parsed = int(raw_value)
                except (TypeError, ValueError):
                    return jsonify({'error': f'{DRILL_SPEED_CUTOFF_MS_BY_CATEGORY_FIELD}.{key} must be an integer'}), 400
                if parsed < MIN_DRILL_SPEED_CUTOFF_MS or parsed > MAX_DRILL_SPEED_CUTOFF_MS:
                    return jsonify({
                        'error': (
                            f'{DRILL_SPEED_CUTOFF_MS_BY_CATEGORY_FIELD}.{key} must be between '
                            f'{MIN_DRILL_SPEED_CUTOFF_MS} and {MAX_DRILL_SPEED_CUTOFF_MS}'
                        ),
                    }), 400
                drill_speed_updates_by_key[key] = parsed

        if TYPE_I_NON_CHINESE_DECK_MIX_FIELD in data:
            if not isinstance(data[TYPE_I_NON_CHINESE_DECK_MIX_FIELD], dict):
                return jsonify({'error': f'{TYPE_I_NON_CHINESE_DECK_MIX_FIELD} must be an object'}), 400
            metadata_updates[TYPE_I_NON_CHINESE_DECK_MIX_FIELD] = sanitize_deck_mix_payload(
                data[TYPE_I_NON_CHINESE_DECK_MIX_FIELD]
            )

        has_db_updates = bool(
            session_count_updates_by_key
            or include_orphan_updates_by_key
            or drill_speed_updates_by_key
        )
        if not has_db_updates and not metadata_updates:
            return jsonify({'error': 'No supported fields to update'}), 400

        if has_db_updates:
            kid_conn = get_kid_connection_for(kid)
            try:
                if session_count_updates_by_key:
                    kid_conn.executemany(
                        f"""
                        INSERT INTO {KID_DECK_CATEGORY_OPT_IN_TABLE} (
                          category_key,
                          {KID_DECK_CATEGORY_OPT_IN_COL_SESSION_CARD_COUNT}
                        )
                        VALUES (?, ?)
                        ON CONFLICT (category_key)
                        DO UPDATE SET {KID_DECK_CATEGORY_OPT_IN_COL_SESSION_CARD_COUNT} = EXCLUDED.{KID_DECK_CATEGORY_OPT_IN_COL_SESSION_CARD_COUNT}
                        """,
                        [
                            [key, int(value)]
                            for key, value in session_count_updates_by_key.items()
                        ],
                    )
                if include_orphan_updates_by_key:
                    kid_conn.executemany(
                        f"""
                        INSERT INTO {KID_DECK_CATEGORY_OPT_IN_TABLE} (
                          category_key,
                          {KID_DECK_CATEGORY_OPT_IN_COL_INCLUDE_ORPHAN}
                        )
                        VALUES (?, ?)
                        ON CONFLICT (category_key)
                        DO UPDATE SET {KID_DECK_CATEGORY_OPT_IN_COL_INCLUDE_ORPHAN} = EXCLUDED.{KID_DECK_CATEGORY_OPT_IN_COL_INCLUDE_ORPHAN}
                        """,
                        [
                            [key, bool(value)]
                            for key, value in include_orphan_updates_by_key.items()
                        ],
                    )
                if drill_speed_updates_by_key:
                    kid_conn.executemany(
                        f"""
                        INSERT INTO {KID_DECK_CATEGORY_OPT_IN_TABLE} (
                          category_key,
                          {KID_DECK_CATEGORY_OPT_IN_COL_DRILL_SPEED_CUTOFF_MS}
                        )
                        VALUES (?, ?)
                        ON CONFLICT (category_key)
                        DO UPDATE SET {KID_DECK_CATEGORY_OPT_IN_COL_DRILL_SPEED_CUTOFF_MS} = EXCLUDED.{KID_DECK_CATEGORY_OPT_IN_COL_DRILL_SPEED_CUTOFF_MS}
                        """,
                        [
                            [key, int(value)]
                            for key, value in drill_speed_updates_by_key.items()
                        ],
                    )
            finally:
                kid_conn.close()

        if metadata_updates:
            updated_kid = metadata.update_kid(kid_id, metadata_updates, family_id=family_id)
        else:
            updated_kid = metadata.get_kid_by_id(kid_id, family_id=family_id)
        if not updated_kid:
            return jsonify({'error': 'Kid not found'}), 404
        hydrate_kid_category_config_from_db(
            updated_kid,
            category_meta_by_key=category_meta_by_key,
            force_reload=True,
        )

        return jsonify(updated_kid), 200
    except Exception as e:
        return jsonify({'error': str(e)}), 500


@kids_bp.route('/kids/<kid_id>', methods=['DELETE'])
def delete_kid(kid_id):
    """Delete a kid and their database"""
    try:
        auth_err = require_critical_password()
        if auth_err:
            return auth_err
        family_id = current_family_id()
        if not family_id:
            return jsonify({'error': 'Family login required'}), 401
        kid = get_kid_for_family(kid_id)
        if not kid:
            return jsonify({'error': 'Kid not found'}), 404

        # Delete database file
        kid_db.delete_kid_database_by_path(kid.get('dbFilePath') or get_kid_scoped_db_relpath(kid))
        type3_audio_dir = get_kid_type3_audio_dir(kid)
        if os.path.exists(type3_audio_dir):
            shutil.rmtree(type3_audio_dir, ignore_errors=True)
        kid_avatar.delete_avatar(family_id, kid.get('id'), clear_metadata=False)

        # Delete from metadata
        metadata.delete_kid(kid_id, family_id=family_id)

        return jsonify({'message': 'Kid deleted successfully'}), 200
    except Exception as e:
        return jsonify({'error': str(e)}), 500


# === 7. Kid avatar — GET / PUT / DELETE /kids/<id>/avatar
@kids_bp.route('/kids/<kid_id>/avatar', methods=['GET'])
def get_kid_avatar(kid_id):
    """Serve a kid's cropped avatar PNG (family-scoped, immutably cacheable)."""
    family_id = current_family_id()
    if not family_id:
        return jsonify({'error': 'Family login required'}), 401
    kid = get_kid_for_family(kid_id)
    if not kid:
        return jsonify({'error': 'Kid not found'}), 404
    path = kid_avatar.avatar_path(family_id, kid.get('id'))
    if not os.path.exists(path):
        return jsonify({'error': 'No avatar'}), 404
    response = send_file(path, mimetype='image/png')
    response.headers['Cache-Control'] = 'private, max-age=31536000, immutable'
    return response


@kids_bp.route('/kids/<kid_id>/avatar', methods=['PUT'])
def put_kid_avatar(kid_id):
    """Save a kid's cropped avatar from a base64 PNG data URL."""
    family_id = current_family_id()
    if not family_id:
        return jsonify({'error': 'Family login required'}), 401
    kid = get_kid_for_family(kid_id)
    if not kid:
        return jsonify({'error': 'Kid not found'}), 404
    payload = request.get_json(silent=True) or {}
    try:
        version = kid_avatar.save_avatar(family_id, kid.get('id'), payload.get('imageBase64'))
    except ValueError as exc:
        return jsonify({'error': str(exc)}), 400
    return jsonify({
        'avatarUrl': f"/api/kids/{kid.get('id')}/avatar?v={version}",
        'avatarUpdatedAt': version,
    }), 200


@kids_bp.route('/kids/<kid_id>/avatar', methods=['DELETE'])
def delete_kid_avatar(kid_id):
    """Remove a kid's avatar."""
    family_id = current_family_id()
    if not family_id:
        return jsonify({'error': 'Family login required'}), 401
    kid = get_kid_for_family(kid_id)
    if not kid:
        return jsonify({'error': 'Kid not found'}), 404
    kid_avatar.delete_avatar(family_id, kid.get('id'))
    return jsonify({'message': 'Avatar removed'}), 200


# Card routes

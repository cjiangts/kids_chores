"""Read-only month markers for the parent Home calendar."""
from datetime import datetime, timezone
from zoneinfo import ZoneInfo

from src.services.points import SESSION_FINALIZATION_NOTE_PREFIX


def pending_review_days(conn, month, family_timezone):
    try:
        first = datetime.strptime(month, '%Y-%m')
        if first.strftime('%Y-%m') != month:
            raise ValueError()
        following = first.replace(year=first.year + 1, month=1) if first.month == 12 else first.replace(month=first.month + 1)
    except (TypeError, ValueError):
        raise ValueError('Month must use YYYY-MM')
    tz = ZoneInfo(family_timezone)
    start, end = [value.replace(tzinfo=tz).astimezone(timezone.utc).replace(tzinfo=None)
                  for value in (first, following)]
    rows = conn.execute("""
        WITH review_times AS (
            SELECT submitted_at AS task_day FROM pending_off_app_chore
            UNION ALL
            SELECT COALESCE(s.completed_at, s.started_at) FROM sessions s
            WHERE s.delivery_mode = 'online' AND s.completed_at IS NOT NULL
              AND (
                EXISTS (SELECT 1 FROM session_results r WHERE r.session_id = s.id AND r.correct = 0)
                OR (
                    COALESCE(s.planned_count, 0) > (SELECT COUNT(*) FROM session_results r WHERE r.session_id = s.id)
                    AND NOT EXISTS (SELECT 1 FROM point_event p WHERE p.created_at = s.completed_at AND p.note LIKE ?)
                )
              )
            UNION ALL
            SELECT CASE WHEN EXISTS (SELECT 1 FROM sheet_session_items i WHERE i.session_id = s.id AND i.sheet_kind = 'type2')
                        THEN s.started_at ELSE s.completed_at END
            FROM sessions s
            WHERE s.delivery_mode = 'sheet'
              AND EXISTS (
                  SELECT 1 FROM sheet_session_items i WHERE i.session_id = s.id
                    AND ((i.sheet_kind = 'type2' AND s.completed_at IS NULL)
                         OR (i.sheet_kind = 'type4' AND s.completed_at IS NOT NULL AND i.result_id IS NULL))
              )
        )
        SELECT DISTINCT task_day FROM review_times WHERE task_day >= ? AND task_day < ?
    """, [f'{SESSION_FINALIZATION_NOTE_PREFIX}%', start, end]).fetchall()
    return sorted({row[0].replace(tzinfo=timezone.utc).astimezone(tz).date().isoformat() for row in rows})

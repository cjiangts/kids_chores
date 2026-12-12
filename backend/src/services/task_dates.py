"""A session belongs to its original task day, never the later review day.

Callers compare this timestamp against family-local day bounds converted to UTC.
The completion fallback covers sessions without an original start timestamp.
"""

SESSION_TASK_TIME_SQL = 'COALESCE(s.started_at, s.completed_at)'

"""Local single-process experiment: retain DuckDB instances, never share query handles."""
import atexit
from collections import OrderedDict
from contextlib import contextmanager
import logging
import os
from threading import Condition, Lock, Thread, local
from time import monotonic, sleep

import duckdb

_IDLE_SECONDS = 300
_MAX_DATABASES = 4
_enabled = os.getenv('FLASK_ENV') == 'development' and not os.getenv('RAILWAY_ENVIRONMENT')
_handles = OrderedDict()
_cache_lock = Lock()
_gate = Condition()
_state = local()
_active = 0
_waiting = 0
_exclusive = False
_reaper = None
_log = logging.getLogger(__name__)


@contextmanager
def access(*, maintenance=False, retain=False):
    """Drain API requests and cleanup jobs before replacing or copying DB files."""
    global _active, _waiting, _exclusive
    if not _enabled:
        yield
        return
    with _gate:
        if maintenance:
            _waiting += 1
            try:
                _gate.wait_for(lambda: not _exclusive and not _active)
                _exclusive = True
            finally:
                _waiting -= 1
        else:
            _gate.wait_for(lambda: not _exclusive and not _waiting)
            _active += 1
    try:
        if maintenance:
            _close_all()
        _state.retain = retain and not maintenance
        yield
    finally:
        _state.retain = False
        with _gate:
            if maintenance:
                _exclusive = False
            else:
                _active -= 1
            _gate.notify_all()


def _close_all():
    with _cache_lock:
        while _handles:
            path, (conn, _) = next(iter(_handles.items()))
            conn.close()
            del _handles[path]


def _expire():
    global _reaper
    while True:
        sleep(15)
        try:
            with access():
                with _cache_lock:
                    if not _handles:
                        _reaper = None
                        return
                    expired = [path for path, (_, touched) in _handles.items()
                               if monotonic() - touched >= _IDLE_SECONDS]
                for path in expired:
                    with _cache_lock:
                        if path not in _handles or monotonic() - _handles[path][1] < _IDLE_SECONDS:
                            continue
                        conn, _ = _handles.pop(path)
                    conn.close()
        except Exception:
            _log.exception('Failed to retire idle DuckDB connection')


def retain_database(path):
    """Called after opening a request connection, under the existing DB open lock."""
    global _reaper
    if not getattr(_state, 'retain', False):
        return
    with _cache_lock:
        if path in _handles:
            conn, _ = _handles.pop(path)
        else:
            conn = duckdb.connect(path)
        _handles[path] = (conn, monotonic())
        if _reaper is None:
            _reaper = Thread(target=_expire, daemon=True, name='duckdb-idle-close')
            _reaper.start()
        if len(_handles) > _MAX_DATABASES:
            _, (evicted, _) = _handles.popitem(last=False)
        else:
            return
    evicted.close()


def install(app):
    if not _enabled:
        return
    from flask import g, request

    maintenance_routes = {
        'backup.download_backup', 'backup.restore_backup', 'rebuild_kid_databases',
        'delete_family_account', 'kids.delete_kid',
    }

    @app.before_request
    def enter_db_access():
        if request.path.startswith('/api/'):
            scope = access(maintenance=request.endpoint in maintenance_routes, retain=True)
            scope.__enter__()
            g.db_access = scope

    @app.teardown_request
    def leave_db_access(error):
        scope = g.pop('db_access', None)
        if scope is not None:
            scope.__exit__(None, None, None)

    atexit.register(_close_all)

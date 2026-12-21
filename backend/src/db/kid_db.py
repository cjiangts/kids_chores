"""DuckDB connection manager for individual kid databases"""
import duckdb
import os
from threading import RLock
from typing import Optional

from src.db.duckdb_maintenance import compact_duckdb_file
from src.db.connection_keepalive import retain_database

DATA_DIR = os.path.join(os.path.dirname(__file__), '../../data')
SCHEMA_FILE = os.path.join(os.path.dirname(__file__), 'schema.sql')

_schema_sql_cache: Optional[str] = None
_connection_open_lock = RLock()

def _get_schema_sql() -> str:
    """Read and cache schema.sql contents."""
    global _schema_sql_cache
    if _schema_sql_cache is None:
        parts = []
        for file_path in (SCHEMA_FILE,):
            if not os.path.exists(file_path):
                continue
            with open(file_path, 'r', encoding='utf-8') as f:
                parts.append(f.read().strip())
        _schema_sql_cache = '\n\n'.join(part for part in parts if part)
    return _schema_sql_cache


def _apply_schema_sql(conn: duckdb.DuckDBPyConnection) -> None:
    """Apply the current kid schema to an open connection."""
    conn.execute(_get_schema_sql())


def _connect_kid_db(db_path: str) -> duckdb.DuckDBPyConnection:
    """Open a kid DB connection with UTC as the only DB timestamp timezone."""
    # Only serialize opening/initialization, not queries or the request lifetime.
    with _connection_open_lock:
        path = os.path.realpath(db_path)
        conn = duckdb.connect(path)
        try:
            conn.execute("SET TimeZone='UTC'")
            retain_database(path)
            return conn
        except Exception:
            conn.close()
            raise

def get_absolute_db_path(db_file_path: str) -> str:
    """Resolve a metadata dbFilePath (relative to backend/data) to absolute path."""
    rel = str(db_file_path or '').strip()
    if not rel:
        raise ValueError('db_file_path is required')
    if os.path.isabs(rel):
        return rel
    rel = rel.lstrip('/\\')
    if rel.startswith('data/'):
        rel = rel[5:]
    return os.path.join(DATA_DIR, rel)


def init_kid_database_by_path(db_file_path: str) -> str:
    """Initialize a kid database at provided dbFilePath."""
    db_path = get_absolute_db_path(db_file_path)
    os.makedirs(os.path.dirname(db_path), exist_ok=True)
    conn = _connect_kid_db(db_path)
    try:
        _apply_schema_sql(conn)
    finally:
        conn.close()
    return db_path


def ensure_kid_database_schema_by_path(db_file_path: str) -> str:
    """Apply the current kid schema to an existing database file."""
    db_path = get_absolute_db_path(db_file_path)
    if not os.path.exists(db_path):
        raise FileNotFoundError(f"Database not found at {db_file_path}")
    conn = _connect_kid_db(db_path)
    try:
        _apply_schema_sql(conn)
    finally:
        conn.close()
    return db_path


def get_kid_connection_by_path(db_file_path: str, read_only: bool = False) -> duckdb.DuckDBPyConnection:
    """Get connection using dbFilePath metadata.

    Note: read_only parameter is accepted but ignored. DuckDB does not allow
    mixing read-only and read-write connections to the same file, which causes
    'different configuration' errors under concurrent requests.
    """
    db_path = get_absolute_db_path(db_file_path)
    if not os.path.exists(db_path):
        raise FileNotFoundError(f"Database not found at {db_file_path}")
    return _connect_kid_db(db_path)


def delete_kid_database_by_path(db_file_path: str) -> bool:
    """Delete a kid database by dbFilePath."""
    db_path = get_absolute_db_path(db_file_path)
    if os.path.exists(db_path):
        os.remove(db_path)
        return True
    return False


def rebuild_kid_database_by_path(db_file_path: str) -> dict:
    """Compact one kid DuckDB file (reclaims dead space). See compact_duckdb_file."""
    return compact_duckdb_file(get_absolute_db_path(db_file_path))

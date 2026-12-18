"""Metadata manager for the kids/families JSON store.

A single `data/kids.json` holds the family roster and the kid roster.
All reads/writes go through fcntl-protected helpers (`_with_file_lock`)
so concurrent web workers serialize their access. Mutations always run
read-modify-write inside `_mutate_metadata` to keep the on-disk shape
canonical via `_normalize`.

Layout (search for `# === N. ` banner markers to jump between sections):

    1. Module config + normalization helpers (password/timezone/super-family/trusted browsers)
    2. File I/O primitives (`_with_file_lock`, `_write_metadata_atomic`,
       `_mutate_metadata`, `load_metadata`)
    3. Kid CRUD (list, get, add, delete, update)
    4. Family lookup + auth (list, get, by-username, register, authenticate,
       verify password, is_super_family, trusted browsers)
    5. Family lifecycle (delete, update password)
    6. Family settings (timezone get/set)
"""
import json
import os
import hashlib
import secrets
import tempfile
import threading
from datetime import datetime
from typing import List, Dict, Optional
import fcntl
from zoneinfo import ZoneInfo
from werkzeug.security import generate_password_hash, check_password_hash

METADATA_FILE = os.path.join(os.path.dirname(__file__), '../../data/kids.json')
METADATA_LOCK_FILE = f"{METADATA_FILE}.lock"
PASSWORD_HASH_METHOD = 'pbkdf2:sha256'
INITIAL_FAMILY_TIMEZONE = 'America/New_York'
_METADATA_THREAD_LOCK = threading.RLock()


# =====================================================================
# === 1. Module config + normalization helpers
# =====================================================================
def _normalize(data: Dict) -> Dict:
    """Normalize metadata shape in-memory."""
    if 'families' not in data or not isinstance(data.get('families'), list):
        data['families'] = []
    if 'kids' not in data or not isinstance(data.get('kids'), list):
        data['kids'] = []
    for i, family in enumerate(data['families']):
        if not isinstance(family, dict):
            continue
        timezone_name = _validate_family_timezone(family.get('familyTimezone'))
        super_family = _normalize_super_family_flag(family.get('superFamily'))
        normalized_family = {
            **family,
            'familyTimezone': timezone_name,
            'superFamily': super_family,
            'trustedBrowsers': _normalize_trusted_browsers(family.get('trustedBrowsers')),
        }
        data['families'][i] = normalized_family
    normalized_kids = []
    for kid in data['kids']:
        if not isinstance(kid, dict):
            continue
        next_kid = {key: value for key, value in kid.items() if key != 'birthday'}
        normalized_kids.append(next_kid)
    data['kids'] = normalized_kids
    if 'lastUpdated' not in data:
        data['lastUpdated'] = datetime.now().isoformat()
    return data


def _is_password_hashed(value: str) -> bool:
    """Best-effort check for werkzeug password hash formats."""
    text = str(value or '')
    return text.startswith('pbkdf2:') or text.startswith('scrypt:')


def _validate_family_timezone(value) -> str:
    """Return a valid configured timezone, or raise for broken family config."""
    candidate = str(value or '').strip()
    if not candidate:
        raise ValueError('familyTimezone is missing from family metadata')
    try:
        ZoneInfo(candidate)
    except Exception:
        raise ValueError(f'familyTimezone is invalid: {candidate}')
    return candidate


def _normalize_super_family_flag(value) -> bool:
    """Normalize stored super-family flag to bool."""
    if isinstance(value, bool):
        return value
    text = str(value or '').strip().lower()
    if text in {'1', 'true', 'yes', 'y', 'on'}:
        return True
    if text in {'0', 'false', 'no', 'n', 'off'}:
        return False
    return False


def _normalize_trusted_browsers(value) -> List[Dict]:
    """Return canonical trusted browser entries without exposing token hashes."""
    if not isinstance(value, list):
        return []
    entries = []
    seen_ids = set()
    for item in value:
        if not isinstance(item, dict):
            continue
        entry_id = str(item.get('id') or '').strip()
        token_hash = str(item.get('tokenHash') or '').strip()
        if not entry_id or not token_hash or entry_id in seen_ids:
            continue
        seen_ids.add(entry_id)
        label = str(item.get('label') or '').strip()[:80] or 'Trusted browser'
        created_at = str(item.get('createdAt') or '').strip()
        last_used_at = str(item.get('lastUsedAt') or '').strip()
        entries.append({
            'id': entry_id,
            'label': label,
            'tokenHash': token_hash,
            'createdAt': created_at,
            'lastUsedAt': last_used_at,
        })
    return entries


def _hash_trusted_browser_token(token: str) -> str:
    """Hash one browser trust token for metadata storage."""
    return hashlib.sha256(str(token or '').encode('utf-8')).hexdigest()


def _public_trusted_browser_entry(entry: Dict) -> Dict:
    """Project one trusted-browser entry for API responses."""
    return {
        'id': str(entry.get('id') or ''),
        'label': str(entry.get('label') or 'Trusted browser'),
        'createdAt': str(entry.get('createdAt') or ''),
        'lastUsedAt': str(entry.get('lastUsedAt') or ''),
    }


# =====================================================================
# === 2. File I/O primitives
# =====================================================================
def ensure_metadata_file():
    """Create metadata file if it doesn't exist"""
    os.makedirs(os.path.dirname(METADATA_FILE), exist_ok=True)
    if not os.path.exists(METADATA_FILE):
        # Write initial empty metadata directly to avoid recursion
        initial_data = {'families': [], 'kids': [], 'lastUpdated': datetime.now().isoformat()}
        with open(METADATA_FILE, 'w', encoding='utf-8') as f:
            json.dump(initial_data, f, indent=2, ensure_ascii=False)
    if not os.path.exists(METADATA_LOCK_FILE):
        with open(METADATA_LOCK_FILE, 'a', encoding='utf-8'):
            pass


def _with_file_lock(exclusive: bool, callback):
    """Run callback while holding a process+file lock."""
    ensure_metadata_file()
    lock_mode = fcntl.LOCK_EX if exclusive else fcntl.LOCK_SH
    with _METADATA_THREAD_LOCK:
        with open(METADATA_LOCK_FILE, 'r+', encoding='utf-8') as lock_handle:
            fcntl.flock(lock_handle.fileno(), lock_mode)
            try:
                return callback()
            finally:
                fcntl.flock(lock_handle.fileno(), fcntl.LOCK_UN)


def _write_metadata_atomic(data: Dict):
    """Atomically replace metadata file contents."""
    data = _normalize(data)
    data['lastUpdated'] = datetime.now().isoformat()
    target_dir = os.path.dirname(METADATA_FILE)
    fd, tmp_path = tempfile.mkstemp(prefix='kids_meta_', suffix='.json', dir=target_dir)
    try:
        with os.fdopen(fd, 'w', encoding='utf-8') as tmp_file:
            json.dump(data, tmp_file, indent=2, ensure_ascii=False)
            tmp_file.flush()
            os.fsync(tmp_file.fileno())
        os.replace(tmp_path, METADATA_FILE)
    finally:
        if os.path.exists(tmp_path):
            os.remove(tmp_path)


def _mutate_metadata(mutator):
    """Safely perform read-modify-write metadata updates under one lock."""
    def _op():
        with open(METADATA_FILE, 'r', encoding='utf-8') as f:
            raw_data = json.load(f)
        data = _normalize(raw_data)

        before = json.dumps(raw_data, sort_keys=True, ensure_ascii=False)
        result = mutator(data)
        after = json.dumps(data, sort_keys=True, ensure_ascii=False)
        if before != after:
            _write_metadata_atomic(data)
        return result

    return _with_file_lock(True, _op)

def load_metadata() -> Dict:
    """Load metadata from JSON file."""
    def _op():
        with open(METADATA_FILE, 'r', encoding='utf-8') as f:
            data = json.load(f)
        return _normalize(data)
    return _with_file_lock(False, _op)

# =====================================================================
# === 3. Kid CRUD
# =====================================================================
def get_all_kids(family_id: Optional[str] = None) -> List[Dict]:
    """Get kids, optionally filtered by family id."""
    metadata = load_metadata()
    kids = metadata.get('kids', [])
    if family_id is None:
        return kids
    family_id = str(family_id)
    return [k for k in kids if str(k.get('familyId')) == family_id]


def get_kid_by_id(kid_id, family_id: Optional[str] = None) -> Optional[Dict]:
    """Get a specific kid by ID, optionally constrained to one family."""
    kids = get_all_kids(family_id)
    # Compare as strings to handle both int and str kid_ids
    kid_id_str = str(kid_id)
    return next((k for k in kids if str(k['id']) == kid_id_str), None)

class DuplicateKidNameError(ValueError):
    pass


def add_kid(kid: Dict) -> Dict:
    """Add a new kid. If 'id' is not set, assigns the next available ID atomically.
    Raises DuplicateKidNameError if a kid with the same name already exists in the family."""
    def _op(data: Dict):
        kids = data.get('kids', [])
        family_id_str = str(kid.get('familyId') or '').strip()
        target_name = str(kid.get('name') or '').strip().casefold()
        if family_id_str and target_name:
            for existing in kids:
                if str(existing.get('familyId') or '').strip() != family_id_str:
                    continue
                if str(existing.get('name') or '').strip().casefold() == target_name:
                    raise DuplicateKidNameError(kid.get('name'))
        if kid.get('id') is None:
            kid['id'] = (max((int(k['id']) for k in kids), default=0) + 1)
        kids.append(kid)
        data['kids'] = kids
        return kid
    return _mutate_metadata(_op)

def delete_kid(kid_id, family_id: Optional[str] = None) -> bool:
    """Delete a kid, optionally constrained to one family."""
    kid_id_str = str(kid_id)
    def _op(data: Dict):
        kids = data.get('kids', [])
        original_length = len(kids)
        if family_id is None:
            next_kids = [k for k in kids if str(k['id']) != kid_id_str]
        else:
            scoped_family_id = str(family_id)
            next_kids = [k for k in kids if not (str(k['id']) == kid_id_str and str(k.get('familyId')) == scoped_family_id)]
        if len(next_kids) < original_length:
            data['kids'] = next_kids
            return True
        return False
    return _mutate_metadata(_op)

def update_kid(kid_id, updates: Dict, family_id: Optional[str] = None) -> Optional[Dict]:
    """Update fields for a specific kid, optionally constrained to one family."""
    kid_id_str = str(kid_id)
    def _op(data: Dict):
        kids = data.get('kids', [])
        for i, kid in enumerate(kids):
            same_id = str(kid.get('id')) == kid_id_str
            same_family = family_id is None or str(kid.get('familyId')) == str(family_id)
            if same_id and same_family:
                updated_kid = {**kid, **updates}
                kids[i] = updated_kid
                data['kids'] = kids
                return updated_kid
        return None
    return _mutate_metadata(_op)


# =====================================================================
# === 4. Family lookup + auth
# =====================================================================
def get_all_families() -> List[Dict]:
    """Get all families."""
    metadata = load_metadata()
    return metadata.get('families', [])


def get_family_by_id(family_id: str) -> Optional[Dict]:
    """Get one family by id."""
    family_id = str(family_id)
    for family in get_all_families():
        if str(family.get('id')) == family_id:
            return family
    return None


def get_family_by_username(username: str) -> Optional[Dict]:
    """Get one family by username (case-insensitive)."""
    target = str(username or '').strip().lower()
    if not target:
        return None
    for family in get_all_families():
        if str(family.get('username') or '').strip().lower() == target:
            return family
    return None


def register_family(username: str, password: str) -> Dict:
    """Register a new family account."""
    username = str(username or '').strip()
    password = str(password or '')
    if not username:
        raise ValueError('Username is required')
    if not password:
        raise ValueError('Password is required')

    def _op(data: Dict):
        families = data.get('families', [])
        existing = {
            str(f.get('username') or '').strip().lower()
            for f in families
        }
        if username.strip().lower() in existing:
            raise ValueError('Username already exists')

        next_id = 1 if not families else (max(int(f.get('id', 0)) for f in families) + 1)
        family = {
            'id': str(next_id),
            'username': username,
            'password': generate_password_hash(password, method=PASSWORD_HASH_METHOD),
            'familyTimezone': INITIAL_FAMILY_TIMEZONE,
            'superFamily': len(families) == 0,
            'createdAt': datetime.now().isoformat(),
        }
        families.append(family)
        data['families'] = families
        return family
    return _mutate_metadata(_op)


def authenticate_family(username: str, password: str) -> Optional[Dict]:
    """Authenticate a family by username/password."""
    family = get_family_by_username(username)
    if not family:
        return None
    stored_password = str(family.get('password') or '')
    plain_input = str(password or '')
    if not stored_password:
        return None

    if not _is_password_hashed(stored_password):
        return None
    if not check_password_hash(stored_password, plain_input):
        return None

    return family


def get_family_password_token(family_id: str) -> Optional[str]:
    """Return a stable token derived from the family's password hash.

    Stored in the session at login; checked on every authenticated request so
    that changing the password invalidates all existing sessions for that
    family across every device.
    """
    family = get_family_by_id(str(family_id or ''))
    if not family:
        return None
    stored_password = str(family.get('password') or '')
    if not stored_password:
        return None
    return stored_password[:24]


def verify_family_password(family_id: str, password: str) -> bool:
    """Verify a family's password by family id."""
    family = get_family_by_id(str(family_id or ''))
    if not family:
        return False
    stored_password = str(family.get('password') or '')
    plain_input = str(password or '')
    if not stored_password or not plain_input:
        return False
    if not _is_password_hashed(stored_password):
        return False
    return check_password_hash(stored_password, plain_input)


def is_super_family(family_id: str) -> bool:
    """Return whether one family account is marked as super."""
    family = get_family_by_id(str(family_id or ''))
    if not family:
        return False
    return _normalize_super_family_flag(family.get('superFamily'))


def list_trusted_browsers(family_id: str) -> List[Dict]:
    """List trusted browsers for one family without token hashes."""
    family = get_family_by_id(str(family_id or ''))
    if not family:
        return []
    return [_public_trusted_browser_entry(entry) for entry in _normalize_trusted_browsers(family.get('trustedBrowsers'))]


def add_trusted_browser(family_id: str, label: str) -> Optional[Dict]:
    """Create and persist a trusted browser token for one family."""
    family_id = str(family_id or '').strip()
    if not family_id:
        return None
    clean_label = str(label or '').strip()[:80] or 'Trusted browser'
    token = secrets.token_urlsafe(32)
    token_hash = _hash_trusted_browser_token(token)
    entry_id = secrets.token_urlsafe(9)
    now = datetime.now().isoformat()

    def _op(data: Dict):
        families = data.get('families', [])
        for i, family in enumerate(families):
            if str(family.get('id')) != family_id:
                continue
            entries = _normalize_trusted_browsers(family.get('trustedBrowsers'))
            entry = {
                'id': entry_id,
                'label': clean_label,
                'tokenHash': token_hash,
                'createdAt': now,
                'lastUsedAt': now,
            }
            entries.append(entry)
            families[i] = {**family, 'trustedBrowsers': entries}
            data['families'] = families
            return {**_public_trusted_browser_entry(entry), 'token': token}
        return None

    return _mutate_metadata(_op)


def verify_trusted_browser(family_id: str, token: str) -> Optional[Dict]:
    """Verify one trusted browser token and update last-used time."""
    family_id = str(family_id or '').strip()
    clean_token = str(token or '').strip()
    if not family_id or not clean_token:
        return None
    token_hash = _hash_trusted_browser_token(clean_token)
    now = datetime.now().isoformat()

    def _op(data: Dict):
        families = data.get('families', [])
        for i, family in enumerate(families):
            if str(family.get('id')) != family_id:
                continue
            entries = _normalize_trusted_browsers(family.get('trustedBrowsers'))
            matched = None
            for j, entry in enumerate(entries):
                if str(entry.get('tokenHash') or '') != token_hash:
                    continue
                updated = {**entry, 'lastUsedAt': now}
                entries[j] = updated
                matched = updated
                break
            if matched is None:
                return None
            families[i] = {**family, 'trustedBrowsers': entries}
            data['families'] = families
            return _public_trusted_browser_entry(matched)
        return None

    return _mutate_metadata(_op)


def rename_trusted_browser(family_id: str, browser_id: str, token: str, label: str) -> Optional[Dict]:
    token_hash = _hash_trusted_browser_token(token)

    def _op(data: Dict):
        families = data.get('families', [])
        for i, family in enumerate(families):
            if str(family.get('id')) != family_id:
                continue
            entries = _normalize_trusted_browsers(family.get('trustedBrowsers'))
            for j, entry in enumerate(entries):
                if entry['id'] != browser_id or not secrets.compare_digest(entry['tokenHash'], token_hash):
                    continue
                entries[j] = {**entry, 'label': label}
                families[i] = {**family, 'trustedBrowsers': entries}
                data['families'] = families
                return _public_trusted_browser_entry(entries[j])
        return None

    return _mutate_metadata(_op)


def delete_trusted_browser(family_id: str, browser_id: str) -> bool:
    """Delete one trusted browser entry for a family."""
    family_id = str(family_id or '').strip()
    browser_id = str(browser_id or '').strip()
    if not family_id or not browser_id:
        return False

    def _op(data: Dict):
        families = data.get('families', [])
        for i, family in enumerate(families):
            if str(family.get('id')) != family_id:
                continue
            entries = _normalize_trusted_browsers(family.get('trustedBrowsers'))
            next_entries = [entry for entry in entries if str(entry.get('id') or '') != browser_id]
            if len(next_entries) == len(entries):
                return False
            families[i] = {**family, 'trustedBrowsers': next_entries}
            data['families'] = families
            return True
        return False

    return _mutate_metadata(_op)


# =====================================================================
# === 5. Family lifecycle (delete + password update)
# =====================================================================
def delete_family(family_id: str) -> Dict:
    """Delete one family and all of its kids from metadata."""
    family_id = str(family_id or '')
    if not family_id:
        return {'deleted': False, 'family': None, 'kids': []}

    def _op(data: Dict):
        families = data.get('families', [])
        target_family = None
        next_families = []
        for family in families:
            if str(family.get('id')) == family_id:
                target_family = family
                continue
            next_families.append(family)
        if target_family is None:
            return {'deleted': False, 'family': None, 'kids': []}

        kids = data.get('kids', [])
        deleted_kids = [kid for kid in kids if str(kid.get('familyId')) == family_id]
        next_kids = [kid for kid in kids if str(kid.get('familyId')) != family_id]

        data['families'] = next_families
        data['kids'] = next_kids
        return {'deleted': True, 'family': target_family, 'kids': deleted_kids}

    return _mutate_metadata(_op)


def update_family_password(family_id: str, current_password: str, new_password: str) -> bool:
    """Update one family's password after validating current password."""
    family_id = str(family_id or '')
    current_password = str(current_password or '')
    new_password = str(new_password or '')
    if not family_id or not current_password or not new_password:
        return False

    def _op(data: Dict):
        families = data.get('families', [])
        for i, family in enumerate(families):
            if str(family.get('id')) != family_id:
                continue
            stored_password = str(family.get('password') or '')
            if not _is_password_hashed(stored_password):
                return False
            if not check_password_hash(stored_password, current_password):
                return False
            families[i] = {
                **family,
                'password': generate_password_hash(new_password, method=PASSWORD_HASH_METHOD),
                'trustedBrowsers': [],
            }
            data['families'] = families
            return True
        return False
    return _mutate_metadata(_op)


# =====================================================================
# === 6. Family settings (timezone)
# =====================================================================
def get_family_timezone(family_id: str) -> str:
    """Get the configured family timezone."""
    family = get_family_by_id(str(family_id or ''))
    if not family:
        raise KeyError(f'Family not found: {family_id}')
    return _validate_family_timezone(family.get('familyTimezone'))


def update_family_timezone(family_id: str, family_timezone: str) -> bool:
    """Update family-level timezone."""
    family_id = str(family_id or '')
    timezone_name = _validate_family_timezone(family_timezone)
    if not family_id:
        return False

    def _op(data: Dict):
        families = data.get('families', [])
        for i, family in enumerate(families):
            if str(family.get('id')) != family_id:
                continue
            families[i] = {**family, 'familyTimezone': timezone_name}
            data['families'] = families
            return True
        return False

    return _mutate_metadata(_op)

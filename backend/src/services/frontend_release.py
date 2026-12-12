"""One frontend release identity and immutable, self-contained worker scripts."""
from functools import lru_cache
from hashlib import sha256
from pathlib import Path

FRONTEND = Path(__file__).resolve().parents[3] / 'frontend'


@lru_cache(maxsize=1)
def release():
    sources = {
        '/' + str(path.relative_to(FRONTEND)): path.read_bytes()
        for path in sorted(FRONTEND.rglob('*'))
        if path.is_file() and path.suffix in {'.js', '.css', '.html'}
    }
    digest = sha256()
    for name, content in sources.items():
        digest.update(name.encode() + b'\0' + content + b'\0')
    version = digest.hexdigest()[:24]
    stamp = lambda content: content.replace(b'__APP_RELEASE__', version.encode())
    offline = b'\n;\n'.join(sources[name] for name in (
        '/offline/store.js', '/offline/practice-data.js', '/offline/practice-api.js',
        '/offline/parent-api.js', '/offline-worker.js',
    ))
    return {
        'version': version,
        'runtime': stamp(sources['/app-runtime.js']),
        'online': stamp(sources['/service-worker.js']),
        'offline': stamp(offline),
    }


def worker_url(mode, version=None):
    return f"/app-workers/{version or release()['version']}/{mode}.js"

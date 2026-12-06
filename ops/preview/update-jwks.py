#!/usr/bin/env python3
import json
import os
import tempfile
import urllib.request
from pathlib import Path


TARGET = Path('/etc/tmc-preview/github-oidc-jwks.json')
URL = 'https://token.actions.githubusercontent.com/.well-known/jwks'


def main():
    request = urllib.request.Request(URL, headers={'User-Agent': 'tmc-preview-controller'})
    with urllib.request.urlopen(request, timeout=15) as response:
        data = response.read(256 * 1024 + 1)
    if len(data) > 256 * 1024:
        raise ValueError('jwks_too_large')
    value = json.loads(data)
    keys = value.get('keys')
    if not isinstance(keys, list) or not keys or len(keys) > 20:
        raise ValueError('invalid_jwks')
    if any(key.get('kty') != 'RSA' or key.get('use') != 'sig' or not key.get('kid') for key in keys):
        raise ValueError('invalid_jwks')

    TARGET.parent.mkdir(parents=True, exist_ok=True)
    fd, temp_name = tempfile.mkstemp(prefix='.github-oidc-jwks.', dir=TARGET.parent)
    try:
        with os.fdopen(fd, 'w', encoding='utf-8') as stream:
            json.dump(value, stream, separators=(',', ':'))
            stream.flush()
            os.fsync(stream.fileno())
        os.chmod(temp_name, 0o644)
        os.replace(temp_name, TARGET)
    finally:
        if os.path.exists(temp_name):
            os.unlink(temp_name)


if __name__ == '__main__':
    main()

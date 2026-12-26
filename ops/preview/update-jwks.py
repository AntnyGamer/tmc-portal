#!/usr/bin/env python3
import json
import urllib.request
from pathlib import Path
from reconcile import atomic_json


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

    atomic_json(TARGET, value)


if __name__ == '__main__':
    main()

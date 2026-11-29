#!/usr/bin/env python3
"""Moves the SFW boards' two AI moderation branches from one router install to this one.

Run as root from this install folder on the node, in order:
  python3 switch.py <previous-install-dir> inventory       record current settings and the planned change
  python3 switch.py <previous-install-dir> canary <board>  switch one board
  python3 switch.py <previous-install-dir> apply           switch the rest
  python3 switch.py <previous-install-dir> verify          check every board matches the plan
Settings are read from the community databases read-only and written only through `bitsocial community edit`.
Each previous install gets its own state in rollouts/<previous-install-name>/ (manifest.json and backups/), so
rolling back, by running this from the previous install with this install as <previous-install-dir>, never
reuses another rollout's manifest. A verified rollout is kept under a timestamped name when the same pair is
inventoried again; an unverified one must be finished first.
"""
import copy
import hashlib
import json
import os
import re
import sqlite3
import subprocess
import sys
import tempfile
import time
from collections import Counter
from pathlib import Path

base = Path('/root/.local/share/bitsocial')
install = Path(__file__).resolve().parent
entry = str(install / 'router.mjs')


def get(address):
    with sqlite3.connect('file:' + str(base / 'communities' / address) + '?mode=ro', uri=True) as db:
        row = db.execute("select value from keyv where key='keyv:INTERNAL_COMMUNITY'").fetchone()
    return json.loads(row[0])['value']


def digest(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True).encode()).hexdigest()


def challenges(community):
    return community.get('settings', {}).get('challenges', [])


def sfw(community):
    return community.get('features', {}).get('safeForWork') is True


def boards():
    return subprocess.check_output(['bitsocial', 'community', 'list', '-q'], text=True).splitlines()


def inventory(previous, state):
    manifest = state / 'manifest.json'
    if manifest.exists():
        assert (state / 'verified').exists(), str(manifest) + ' is an unverified rollout; finish it with canary, apply and verify'
        state.rename(state.with_name(state.name + time.strftime('.%Y%m%dT%H%M%S')))
    # Without a manifest, backups/ is left from an interrupted inventory and is rewritten.
    (state / 'backups').mkdir(parents=True, exist_ok=True)
    data = {}
    for address in boards():
        community = get(address)
        current = challenges(community)
        branches = [i for i, c in enumerate(current) if c.get('path') == previous]
        record = {'sfw': sfw(community), 'before': digest(current), 'target': False}
        if branches:
            options = [current[i]['options'] for i in branches]
            assert sfw(community) and len(branches) == 2, address
            assert {o['branch'] for o in options} == {'allow', 'review'}, address
            assert options[0] == dict(options[1], branch=options[0]['branch']), address
            (state / 'backups' / (address + '.json')).write_text(json.dumps({'settings': {'challenges': current}}))
            planned = copy.deepcopy(current)
            for i in branches:
                planned[i]['path'] = entry
            record.update(target=True, after=digest(planned))
        elif sfw(community):
            print('SFW board not on the previous router, left alone:', address)
        data[address] = record
    # Publish the manifest only once it is fully written, so a failed write leaves no partial rollout behind.
    partial = state / 'manifest.json.partial'
    partial.write_text(json.dumps(data))
    os.replace(partial, manifest)
    print('inventoried', len(data), 'boards,', sum(r['target'] for r in data.values()), 'to switch')


def switch(previous, state, only=None):
    data = json.loads((state / 'manifest.json').read_text())
    if only:
        assert data.get(only, {}).get('target'), only + ' is not a board to switch'
    for address, record in data.items():
        if not record['target'] or (only and address != only):
            continue
        current = challenges(get(address))
        if digest(current) == record['after']:
            continue
        assert digest(current) == record['before'], address + ' changed since inventory'
        for c in current:
            if c.get('path') == previous:
                c['path'] = entry
        assert digest(current) == record['after'], address
        with tempfile.NamedTemporaryFile(dir='/dev/shm', mode='w') as settings:
            json.dump({'settings': {'challenges': current}}, settings)
            settings.flush()
            result = subprocess.run(
                ['bitsocial', 'community', 'edit', address, '--jsonFile', settings.name],
                stdout=subprocess.DEVNULL,
                stderr=subprocess.PIPE,
            )
        if result.returncode:
            print('CLI rejected', address, re.findall(rb'ERR_[A-Z_]+', result.stderr)[:5])
            sys.exit(1)
        for _ in range(10):
            if digest(challenges(get(address))) == record['after']:
                break
            time.sleep(0.5)
        else:
            raise RuntimeError('readback mismatch ' + address)
        print('switched', address, flush=True)


def verify(state):
    data = json.loads((state / 'manifest.json').read_text())
    assert set(boards()) == set(data), 'board list changed since inventory'
    counts = Counter()
    for address, record in data.items():
        community = get(address)
        assert sfw(community) == record['sfw'] and digest(challenges(community)) == record.get('after', record['before']), address
        counts['switched' if record['target'] else 'untouched'] += 1
    (state / 'verified').touch()
    print(dict(counts))


if __name__ == '__main__':
    os.umask(0o077)
    os.chdir(install)
    if len(sys.argv) < 3:
        sys.exit(__doc__)
    previous_install = Path(sys.argv[1]).resolve()
    assert previous_install != install, 'the previous install must be another folder'
    previous = str(previous_install / 'router.mjs')
    state = Path('rollouts', previous_install.name)
    mode = sys.argv[2]
    if mode == 'inventory':
        inventory(previous, state)
    elif mode == 'canary':
        switch(previous, state, only=sys.argv[3])
    elif mode == 'apply':
        switch(previous, state)
    elif mode == 'verify':
        verify(state)
    else:
        sys.exit(__doc__)

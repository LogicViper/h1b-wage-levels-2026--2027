#!/usr/bin/env python3
"""
Check DOL's OFLC wage-data downloads page for a revised copy of this site's wage file.

- Downloads the current wage year's zip and compares it byte-for-byte with data/.
  If DOL has revised it, the new zip replaces the old one (rebuild with
  scripts/process_oflc_data.py afterwards).
- Reports when DOL lists a newer wage year (that needs a new site, not an update).

Outputs (also written to $GITHUB_OUTPUT when run in GitHub Actions):
  changed=true|false     the wage file differs from the committed copy
  updated_on=<text>      DOL's "Updated On" date for this wage year, if found
  newer_year=<YYYY-YY>   newest wage year listed, if newer than this site's

Usage:  python3 scripts/check_dol_update.py
"""

import hashlib
import io
import os
import re
import sys
import urllib.request
import zipfile

ROOT = os.path.normpath(os.path.join(os.path.dirname(os.path.abspath(__file__)), '..'))
WAGE_YEAR = '2026-27'                      # keep in step with process_oflc_data.CURRENT_YEAR
PAGE_URL = 'https://flag.dol.gov/wage-data/wage-data-downloads'
ZIP_NAME = f'OFLC_Wages_{WAGE_YEAR}.zip'
LOCAL_ZIP = os.path.join(ROOT, 'data', ZIP_NAME)
USER_AGENT = 'Mozilla/5.0 (compatible; h1b-wage-levels data check)'


def fetch(url):
    req = urllib.request.Request(url, headers={'User-Agent': USER_AGENT})
    with urllib.request.urlopen(req, timeout=120) as res:
        return res.read()


def output(name, value):
    print(f'{name}={value}')
    path = os.environ.get('GITHUB_OUTPUT')
    if path:
        with open(path, 'a', encoding='utf-8') as f:
            f.write(f'{name}={value}\n')


def main():
    page = fetch(PAGE_URL).decode('utf-8', errors='replace')

    links = dict.fromkeys(re.findall(r'href="([^"]*OFLC_Wages_(\d{4})-(\d{2})\.zip)"', page))
    if not links:
        sys.exit(f'No OFLC wage zip links found on {PAGE_URL}; the page layout may have changed.')
    by_year = {f'{start}-{end}': url for url, start, end in links}

    newest = max(by_year, key=lambda y: int(y[:4]))
    output('newer_year', newest if int(newest[:4]) > int(WAGE_YEAR[:4]) else '')

    if WAGE_YEAR not in by_year:
        sys.exit(f'{ZIP_NAME} is no longer listed on {PAGE_URL}.')
    url = by_year[WAGE_YEAR]
    if url.startswith('/'):
        url = 'https://flag.dol.gov' + url

    # "7/2026 - 6/2027 | July 1, 2026 | ..." -> "July 1, 2026"
    text = re.sub(r'<[^>]+>', ' ', page)
    start, end = int(WAGE_YEAR[:4]), int(WAGE_YEAR[:4]) + 1
    m = re.search(rf'7/{start}\s*-\s*6/{end}\s+([A-Z][a-z]+ \d{{1,2}}(?:st|nd|rd|th)?, \d{{4}})', text)
    output('updated_on', m.group(1) if m else '')

    remote = fetch(url)
    with zipfile.ZipFile(io.BytesIO(remote)) as zf:
        if not any(os.path.basename(n) == 'ALC_Export.csv' for n in zf.namelist()):
            sys.exit(f'{ZIP_NAME} from DOL has no ALC_Export.csv; refusing to use it.')

    with open(LOCAL_ZIP, 'rb') as f:
        local = f.read()
    changed = hashlib.sha256(remote).digest() != hashlib.sha256(local).digest()
    if changed:
        with open(LOCAL_ZIP, 'wb') as f:
            f.write(remote)
        print(f'DOL revised {ZIP_NAME}: {len(local):,} -> {len(remote):,} bytes; replaced data/{ZIP_NAME}')
    else:
        print(f'{ZIP_NAME} matches DOL ({len(remote):,} bytes, sha256 {hashlib.sha256(remote).hexdigest()[:12]}...)')
    output('changed', 'true' if changed else 'false')


if __name__ == '__main__':
    main()

#!/usr/bin/env python3
"""
Build the app's JSON data files from the OFLC 2026-27 wage release.

Source:  https://flag.dol.gov/wage-data/wage-data-downloads
         "7/2026 - 6/2027" series, file OFLC_Wages_2026-27.zip (updated July 1, 2026)

Reads the CSVs directly out of data/OFLC_Wages_2026-27.zip and writes:
  data/wages.json        { area: { soc: [l1, l2, l3, l4] } }      annual USD
  data/occupations.json  [ { code, title } ]                      sorted by SOC code
  data/geography.json    { area: { areaName, state, counties } }
  data/counties.json     { "County, ST": { area, areaName, state, county } }

Usage:  python3 scripts/process_oflc_data.py
"""

import csv
import io
import json
import os
import zipfile

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..')
ZIP_PATH = os.path.join(ROOT, 'data', 'OFLC_Wages_2026-27.zip')
OUTPUT_DIR = os.path.join(ROOT, 'data')

# OFLC publishes hourly wages; annualize at 40 h/week * 52 weeks.
HOURS_PER_YEAR = 2080

# The map (us-atlas counties-10m) still uses names that OFLC's Geography.csv
# no longer does: Connecticut's eight legacy counties (OFLC now uses planning
# regions) and Alaska boroughs/census areas without their suffix. These aliases
# let those map shapes resolve to a wage area. Values are OFLC area codes.
COUNTY_ALIASES = {
    'CT': {
        'Fairfield County': '14860',     # Bridgeport-Stamford-Danbury
        'Hartford County': '25540',      # Hartford-West Hartford-East Hartford
        'Middlesex County': '25540',
        'Tolland County': '25540',
        'New Haven County': '35300',     # New Haven
        'New London County': '35980',    # Norwich-New London-Willimantic
        'Litchfield County': '900001',   # Connecticut nonmetropolitan area
        'Windham County': '900001',
    },
    'AK': {
        'Anchorage': '11260',
        'Matanuska-Susitna': '11260',
        'Fairbanks North Star': '21820',
        'Southeast Fairbanks': '21820',
        **{name: '200006' for name in [   # Alaska nonmetropolitan area
            'Aleutians East', 'Aleutians West', 'Bethel', 'Bristol Bay', 'Denali',
            'Dillingham', 'Haines', 'Hoonah-Angoon', 'Juneau', 'Kenai Peninsula',
            'Ketchikan Gateway', 'Kodiak Island', 'Kusilvak', 'Lake and Peninsula',
            'Nome', 'North Slope', 'Northwest Arctic', 'Petersburg',
            'Prince of Wales-Hyder', 'Sitka', 'Skagway', 'Valdez-Cordova',
            'Wrangell', 'Yakutat', 'Yukon-Koyukuk',
        ]},
    },
    'NM': {
        'Doña Ana County': '29740',      # Las Cruces (OFLC spells it "Dona Ana")
    },
}


def read_csv(zf, name):
    with zf.open(name) as raw:
        return list(csv.DictReader(io.TextIOWrapper(raw, encoding='utf-8')))


def build_wages(rows):
    wages = {}
    for row in rows:
        try:
            levels = [round(float(row[f'Level{i}']) * HOURS_PER_YEAR) for i in range(1, 5)]
        except (ValueError, KeyError):
            continue
        wages.setdefault(row['Area'], {})[row['SocCode']] = levels
    return wages


def build_occupations(rows, wages):
    with_wages = {soc for area in wages.values() for soc in area}
    occs = [{'code': r['soccode'].strip(), 'title': r['Title'].strip()}
            for r in rows if r['soccode'].strip() in with_wages]
    return sorted(occs, key=lambda o: o['code'])


def build_geography(rows):
    """Area -> name, its first-listed state, and member counties (app.js relies on this shape)."""
    geography = {}
    for row in rows:
        area = geography.setdefault(row['Area'], {
            'areaName': row['AreaName'],
            'state': row['StateAb'],
            'counties': [],
        })
        area['counties'].append(row['CountyTownName'])
    return geography


def build_counties(rows, geography):
    """
    County search index keyed "County, ST". Each county uses its own row's state;
    multi-state metro areas (e.g. Allentown PA-NJ) must not stamp the area's first
    state onto every member county.
    """
    index = {}
    for row in rows:
        key = f"{row['CountyTownName']}, {row['StateAb']}"
        index[key] = {
            'area': row['Area'],
            'areaName': row['AreaName'],
            'state': row['StateAb'],
            'county': row['CountyTownName'],
        }
    for state, aliases in COUNTY_ALIASES.items():
        for county, area in aliases.items():
            key = f'{county}, {state}'
            if key in index:
                continue  # real OFLC row wins
            if area not in geography:
                raise SystemExit(f'Alias {key!r} points at unknown area {area}')
            index[key] = {
                'area': area,
                'areaName': geography[area]['areaName'],
                'state': state,
                'county': county,
            }
    return index


def write_json(name, data, **kwargs):
    path = os.path.join(OUTPUT_DIR, name)
    with open(path, 'w', encoding='utf-8') as f:
        json.dump(data, f, ensure_ascii=False, **kwargs)
    print(f'  wrote {name:<18} {os.path.getsize(path) / 1024:>9,.0f} KB')


def main():
    print(f'Reading {os.path.relpath(ZIP_PATH, ROOT)}')
    with zipfile.ZipFile(ZIP_PATH) as zf:
        alc = read_csv(zf, 'ALC_Export.csv')
        geo_rows = read_csv(zf, 'Geography.csv')
        occ_rows = read_csv(zf, 'oes_soc_occs.csv')

    wages = build_wages(alc)
    occupations = build_occupations(occ_rows, wages)
    geography = build_geography(geo_rows)
    counties = build_counties(geo_rows, geography)

    print(f'  {len(wages)} areas, {sum(len(v) for v in wages.values()):,} area/occupation pairs, '
          f'{len(occupations)} occupations, {len(counties)} county keys')

    write_json('wages.json', wages, separators=(',', ':'))
    write_json('occupations.json', occupations, indent=2)
    write_json('geography.json', geography, separators=(',', ':'))
    write_json('counties.json', counties, separators=(',', ':'))

    sj = wages.get('41940', {}).get('15-1252')
    if sj:
        print('\nSpot check, Software Developers (15-1252) in San Jose (41940):')
        for i, w in enumerate(sj, 1):
            print(f'  Level {i}: ${w:,}/year')


if __name__ == '__main__':
    main()

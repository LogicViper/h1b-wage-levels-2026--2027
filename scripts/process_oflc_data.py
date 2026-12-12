#!/usr/bin/env python3
"""
Build the app's JSON data files from the OFLC wage releases and the Census place list.

Sources
  https://flag.dol.gov/wage-data/wage-data-downloads
    data/OFLC_Wages_2026-27.zip   "7/2026 - 6/2027" series (current wage year)
    data/OFLC_Wages_2025-26.zip   "7/2025 - 6/2026" series (previous year, for year-over-year)
  https://www2.census.gov/geo/docs/reference/codes2020/
    data/census/national_place_by_county<year>.txt   cities/towns -> counties (newest file is used)

Writes
  data/wages/<year>/<soc>.json   { area: [l1, l2, l3, l4] }   annual USD, one file per occupation
  data/occupations.json          [ { code, title } ]           current year, sorted by SOC code
  data/geography.json            { area: { areaName, state, counties } }
  data/counties.json             { "County, ST": { area, areaName, state, county } }
  data/cities.json               { counties: ["County, ST", ...], places: [[name, flags, countyIdx...], ...] }
                                 flags: 1 = incorporated city/town, 2 = major city (ranked first)

Usage:  python3 scripts/process_oflc_data.py
"""

import csv
import glob
import io
import json
import os
import re
import shutil
import unicodedata
import zipfile

ROOT = os.path.normpath(os.path.join(os.path.dirname(os.path.abspath(__file__)), '..'))
DATA = os.path.join(ROOT, 'data')

CURRENT_YEAR = '2026-27'
PREVIOUS_YEAR = '2025-26'
YEARS = {year: os.path.join(DATA, f'OFLC_Wages_{year}.zip') for year in (CURRENT_YEAR, PREVIOUS_YEAR)}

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

# Places people search for that are not Census "places": New York City's boroughs and
# townships (county subdivisions) that are major H-1B employer hubs. Only the county is
# given here; the wage area always comes from OFLC's county list.
EXTRA_PLACES = [
    ('Manhattan', 'NY', 'New York County'),
    ('Brooklyn', 'NY', 'Kings County'),
    ('Queens', 'NY', 'Queens County'),
    ('The Bronx', 'NY', 'Bronx County'),
    ('Staten Island', 'NY', 'Richmond County'),
    ('Edison', 'NJ', 'Middlesex County'),
    ('Woodbridge', 'NJ', 'Middlesex County'),
    ('Piscataway', 'NJ', 'Middlesex County'),
    ('East Brunswick', 'NJ', 'Middlesex County'),
    ('Plainsboro', 'NJ', 'Middlesex County'),
    ('Parsippany-Troy Hills', 'NJ', 'Morris County'),
    ('Bridgewater', 'NJ', 'Somerset County'),
    ('West Windsor', 'NJ', 'Mercer County'),
    ('Cranberry Township', 'PA', 'Butler County'),
    # Connecticut job centers, by planning region (the 2020 Census file predates regions)
    ('Stamford', 'CT', 'Western Connecticut Planning Region'),
    ('Greenwich', 'CT', 'Western Connecticut Planning Region'),
    ('Norwalk', 'CT', 'Western Connecticut Planning Region'),
    ('Danbury', 'CT', 'Western Connecticut Planning Region'),
    ('Bridgeport', 'CT', 'Greater Bridgeport Planning Region'),
    ('Hartford', 'CT', 'Capitol Planning Region'),
    ('West Hartford', 'CT', 'Capitol Planning Region'),
    ('New Haven', 'CT', 'South Central Connecticut Planning Region'),
    ('Middletown', 'CT', 'Lower Connecticut River Valley Planning Region'),
    ('Waterbury', 'CT', 'Naugatuck Valley Planning Region'),
    ('New London', 'CT', 'Southeastern Connecticut Planning Region'),
    ('Norwich', 'CT', 'Southeastern Connecticut Planning Region'),
    ('Groton', 'CT', 'Southeastern Connecticut Planning Region'),
]

# Search ranking hint only (Census place files carry no population): when several places
# share a name, these list first. Largest U.S. cities plus common H-1B employer hubs.
MAJOR_CITIES = {
    'AK': ['Anchorage'], 'CT': ['Stamford', 'Hartford', 'New Haven', 'Bridgeport'], 'AL': ['Birmingham', 'Huntsville', 'Montgomery', 'Mobile'],
    'AR': ['Little Rock', 'Bentonville', 'Fayetteville'], 'AZ': ['Phoenix', 'Tucson', 'Mesa', 'Chandler', 'Scottsdale', 'Tempe', 'Gilbert'],
    'CA': ['Los Angeles', 'San Diego', 'San Jose', 'San Francisco', 'Fresno', 'Sacramento', 'Long Beach', 'Oakland',
           'Irvine', 'Fremont', 'Santa Clara', 'Sunnyvale', 'Mountain View', 'Palo Alto', 'Cupertino', 'Menlo Park',
           'San Mateo', 'Redwood City', 'Milpitas', 'Pleasanton', 'Riverside', 'Anaheim', 'Santa Ana', 'Pasadena'],
    'CO': ['Denver', 'Colorado Springs', 'Aurora', 'Boulder', 'Fort Collins'], 'DC': ['Washington'],
    'DE': ['Wilmington', 'Newark'], 'FL': ['Jacksonville', 'Miami', 'Tampa', 'Orlando', 'St. Petersburg', 'Tallahassee', 'Fort Lauderdale'],
    'GA': ['Atlanta', 'Alpharetta', 'Augusta-Richmond County', 'Athens-Clarke County', 'Savannah'], 'HI': ['Urban Honolulu'],
    'IA': ['Des Moines', 'Cedar Rapids', 'Iowa City'], 'ID': ['Boise City'],
    'IL': ['Chicago', 'Naperville', 'Schaumburg', 'Springfield', 'Champaign', 'Peoria'],
    'IN': ['Indianapolis', 'Fort Wayne', 'Carmel', 'West Lafayette'], 'KS': ['Wichita', 'Overland Park', 'Kansas City'],
    'KY': ['Louisville/Jefferson County', 'Lexington-Fayette'], 'LA': ['New Orleans', 'Baton Rouge'],
    'MA': ['Boston', 'Cambridge', 'Worcester', 'Springfield', 'Burlington', 'Waltham'], 'MD': ['Baltimore', 'Bethesda', 'Rockville', 'Columbia'],
    'ME': ['Portland'], 'MI': ['Detroit', 'Ann Arbor', 'Grand Rapids', 'Troy', 'Lansing'], 'MN': ['Minneapolis', 'St. Paul', 'Rochester'],
    'MO': ['Kansas City', 'St. Louis', 'Springfield', 'Columbia'], 'MS': ['Jackson'], 'NC': ['Charlotte', 'Raleigh', 'Durham', 'Cary', 'Greensboro', 'Chapel Hill'],
    'NE': ['Omaha', 'Lincoln'], 'NH': ['Manchester', 'Nashua'],
    'NJ': ['Newark', 'Jersey City', 'Princeton', 'Hoboken', 'Edison', 'Iselin', 'Parsippany-Troy Hills'],
    'NM': ['Albuquerque'], 'NV': ['Las Vegas', 'Henderson', 'Reno'],
    'NY': ['New York', 'Buffalo', 'Rochester', 'Albany', 'Syracuse', 'Yonkers', 'White Plains', 'Ithaca'],
    'OH': ['Columbus', 'Cleveland', 'Cincinnati', 'Toledo', 'Akron', 'Dayton', 'Dublin'], 'OK': ['Oklahoma City', 'Tulsa'],
    'OR': ['Portland', 'Hillsboro', 'Beaverton', 'Eugene'], 'PA': ['Philadelphia', 'Pittsburgh', 'Allentown', 'Harrisburg', 'State College'],
    'RI': ['Providence'], 'SC': ['Charleston', 'Columbia', 'Greenville'], 'TN': ['Nashville-Davidson', 'Memphis', 'Knoxville', 'Chattanooga'],
    'TX': ['Houston', 'San Antonio', 'Dallas', 'Austin', 'Fort Worth', 'El Paso', 'Arlington', 'Plano', 'Irving', 'Frisco',
           'Richardson', 'McKinney', 'College Station', 'Round Rock'],
    'UT': ['Salt Lake City', 'Provo', 'Lehi'], 'VA': ['Virginia Beach', 'Richmond', 'Arlington', 'Alexandria', 'Reston', 'Herndon', 'Tysons', 'Ashburn'],
    'WA': ['Seattle', 'Redmond', 'Bellevue', 'Kirkland', 'Bothell', 'Spokane', 'Tacoma', 'Vancouver'], 'WI': ['Milwaukee', 'Madison'],
}

PLACE_SUFFIX = re.compile(
    r'\s+(?:city and borough|unified government|consolidated government|metropolitan government|'
    r'metro government|urban county|zona urbana|comunidad|municipality|corporation|township|'
    r'borough|village|town|city|CDP)$', re.IGNORECASE)


# ---------------------------------------------------------------- OFLC files

def read_zip_csv(zip_path, basename):
    """Read a CSV from the zip wherever it sits (2025-26 nests files in a folder)."""
    with zipfile.ZipFile(zip_path) as zf:
        matches = [n for n in zf.namelist() if os.path.basename(n) == basename]
        if len(matches) != 1:
            raise SystemExit(f'{os.path.basename(zip_path)}: expected one {basename}, found {matches}')
        with zf.open(matches[0]) as raw:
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


def split_by_occupation(wages):
    by_soc = {}
    for area, socs in wages.items():
        for soc, levels in socs.items():
            by_soc.setdefault(soc, {})[area] = levels
    return by_soc


# ---------------------------------------------------------------- Census places

def fold(text):
    """Lowercase, strip accents and punctuation: 'Doña Ana County' -> 'dona ana county'."""
    text = unicodedata.normalize('NFKD', text).encode('ascii', 'ignore').decode()
    return re.sub(r'[^a-z0-9 ]', '', text.lower()).strip()


def newest_place_file():
    files = sorted(glob.glob(os.path.join(DATA, 'census', 'national_place_by_county*.txt')))
    if not files:
        raise SystemExit('No Census place file in data/census/')
    return files[-1]


def build_cities(counties_index):
    """
    Cities, towns and census-designated places, each with the counties it lies in.
    Counties are stored once and referenced by index; the browser resolves each to its
    wage area through counties.json. A place spanning two wage areas keeps both.
    """
    county_area = {(fold(v['county']), v['state']): (v['county'], v['area']) for v in counties_index.values()}

    path = newest_place_file()
    with open(path, encoding='utf-8') as f:
        rows = list(csv.DictReader(f, delimiter='|'))

    # Before 2022, Census still listed Connecticut's legacy counties, which do not line
    # up with the planning regions OFLC uses. Only trust CT rows from newer files.
    ct_uses_regions = any(r['STATE'] == 'CT' and 'Planning Region' in r['COUNTYNAME'] for r in rows)

    places = {}
    skipped = set()
    for r in rows:
        state = r['STATE']
        # FUNCSTAT 'F' rows are kept on purpose: Census uses it for the "(balance)" part of
        # consolidated cities such as Nashville, Indianapolis and Louisville.
        if state == 'CT' and not ct_uses_regions:
            continue
        name = PLACE_SUFFIX.sub('', r['PLACENAME'].replace(' (balance)', '')).strip()
        match = county_area.get((fold(r['COUNTYNAME']), state))
        if not match:
            skipped.add((r['COUNTYNAME'], state))
            continue
        entry = places.setdefault((name, state), {'incorporated': False, 'counties': {}})
        entry['incorporated'] |= r['TYPE'] != 'CENSUS DESIGNATED PLACE'
        entry['counties'][match[0]] = match[1]

    for name, state, county in EXTRA_PLACES:
        county_name, area = county_area[(fold(county), state)]
        places[(name, state)] = {'incorporated': True, 'counties': {county_name: area}}

    county_keys = sorted({f'{county}, {state}' for (_, state), v in places.items() for county in v['counties']})
    county_ix = {k: i for i, k in enumerate(county_keys)}
    major = {(name, state) for state, names in MAJOR_CITIES.items() for name in names}
    missing = sorted(f'{n}, {s}' for n, s in major if (n, s) not in places)
    if missing:
        raise SystemExit(f'MAJOR_CITIES not found among places: {missing}')
    city_rows = [[name, int(v['incorporated']) | (2 if (name, state) in major else 0)]
                 + [county_ix[f'{county}, {state}'] for county in sorted(v['counties'])]
                 for (name, state), v in sorted(places.items())]
    multi = sum(1 for v in places.values() if len(set(v['counties'].values())) > 1)
    return {'counties': county_keys, 'places': city_rows}, {
        'file': os.path.basename(path),
        'connecticut': ct_uses_regions,
        'count': len(city_rows),
        'multi_area': multi,
        'unmatched_counties': sorted(skipped),
    }


# ---------------------------------------------------------------- output

def write_json(relpath, data, **kwargs):
    path = os.path.join(DATA, relpath)
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, 'w', encoding='utf-8') as f:
        json.dump(data, f, ensure_ascii=False, **kwargs)
    return os.path.getsize(path)


def write_year(year, wages):
    out_dir = os.path.join(DATA, 'wages', year)
    shutil.rmtree(out_dir, ignore_errors=True)
    total = 0
    by_soc = split_by_occupation(wages)
    for soc, areas in by_soc.items():
        total += write_json(os.path.join('wages', year, f'{soc}.json'), areas, separators=(',', ':'))
    print(f'  wrote wages/{year}/          {len(by_soc)} occupation files, {total / 1024 / 1024:.1f} MB total')


def main():
    wages_by_year = {}
    for year, zip_path in YEARS.items():
        print(f'Reading {os.path.relpath(zip_path, ROOT)}')
        wages_by_year[year] = build_wages(read_zip_csv(zip_path, 'ALC_Export.csv'))

    current = YEARS[CURRENT_YEAR]
    geo_rows = read_zip_csv(current, 'Geography.csv')
    occ_rows = read_zip_csv(current, 'oes_soc_occs.csv')

    wages = wages_by_year[CURRENT_YEAR]
    occupations = build_occupations(occ_rows, wages)
    geography = build_geography(geo_rows)
    counties = build_counties(geo_rows, geography)
    cities, city_info = build_cities(counties)

    print(f'  {len(wages)} areas, {sum(len(v) for v in wages.values()):,} area/occupation pairs, '
          f'{len(occupations)} occupations, {len(counties)} county keys')

    for year, year_wages in wages_by_year.items():
        write_year(year, year_wages)
    for name, data, kw in [
        ('occupations.json', occupations, {'indent': 2}),
        ('geography.json', geography, {'separators': (',', ':')}),
        ('counties.json', counties, {'separators': (',', ':')}),
        ('cities.json', cities, {'separators': (',', ':')}),
    ]:
        print(f'  wrote {name:<20} {write_json(name, data, **kw) / 1024:>8,.0f} KB')

    print(f"\nCities: {city_info['count']:,} places from {city_info['file']}, "
          f"{city_info['multi_area']} span more than one wage area; "
          f"Connecticut {'included' if city_info['connecticut'] else 'limited to the hand-mapped job centers (other towns need a 2022+ Census file)'}")
    if city_info['unmatched_counties']:
        print(f"  places in unmatched counties skipped: {city_info['unmatched_counties']}")

    sj = wages.get('41940', {}).get('15-1252')
    if sj:
        print('\nSpot check, Software Developers (15-1252) in San Jose (41940):')
        for i, w in enumerate(sj, 1):
            print(f'  Level {i}: ${w:,}/year')


if __name__ == '__main__':
    main()

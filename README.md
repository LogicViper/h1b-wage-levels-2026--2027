# H1B Wage Levels 2026–27

An interactive visualization tool to understand your position under the H1B wage-weighted selection framework, using the OFLC prevailing wage data series **7/2026 – 6/2027** (wage year July 1, 2026 – June 30, 2027).

Looking for the previous year (July 2025 – June 2026)? See [h1b-wage-levels-2026](https://github.com/LogicViper/h1b-wage-levels-2026).

## Live Demo

**[View Live Dashboard](https://logicviper.github.io/h1b-wage-levels-2026--2027/)**

## Features

- **Interactive US County Map** - Visualize wage levels across all US counties
- **City or county search** - Type "Sunnyvale" or "Edison, NJ"; cities that span two wage areas show both
- **H-1B lottery entries** - Each level shows how many entries it earns under the weighted selection rule
- **Year-over-year check** - Flags when the 2026–27 thresholds moved your salary down (or up) a level from 2025–26
- **Shareable links** - Salary, occupation and location live in the URL (`?salary=150000&soc=15-1252&city=Sunnyvale, CA`)
- **Occupation Selection** - Search all 846 SOC occupations with OFLC wage data; only the chosen one is downloaded
- **Salary Adjustment Calculator** - See the raise needed to reach each wage level
- **Multi-Location Comparison** - Compare your level across several areas side by side
- **Responsive Design** - Works on desktop, tablet, and mobile devices

## Wage Levels and Lottery Entries

Under DHS's weighted selection final rule ([90 FR 60965](https://www.federalregister.gov/d/2025-23853), effective
February 27, 2026), each H-1B cap registration is entered into the selection pool once per OEWS wage level.

| Level | Color | Lottery entries |
|-------|-------|-----------------|
| Level 4 | Green | 4 |
| Level 3 | Light green | 3 |
| Level 2 | Yellow | 2 |
| Level 1 | Orange | 1 |
| Below Level 1 | Red | 1, only when the prevailing wage comes from a non-OEWS survey |

If the job has several worksites, the lowest level among them counts.

## Data

All wage thresholds come from the OFLC **2026-2027 Wage Files** (updated July 1, 2026), downloaded from the
[OFLC Wage Data Downloads](https://flag.dol.gov/wage-data/wage-data-downloads) page. They are the same data
the [FLAG Wage Search](https://flag.dol.gov/wage-data/wage-search) serves for the "7/2026 - 6/2027" data series.

- `data/OFLC_Wages_2026-27.zip`, `data/OFLC_Wages_2025-26.zip` - the untouched DOL releases (ACWIA `ALC_Export.csv`, `Geography.csv`, occupations, technical release notes); 2025-26 powers the year-over-year comparison
- `data/wages/<year>/<soc>.json` - one file per occupation, `{ area: [L1, L2, L3, L4] }`, hourly wages × 2080 hours, rounded to whole dollars
- `data/geography.json`, `data/counties.json` - OFLC wage areas and the county → area lookup
- `data/cities.json` - cities, towns and communities → counties, from the U.S. Census Bureau's [2020 place-by-county file](https://www2.census.gov/geo/docs/reference/codes2020/) (`data/census/`), plus NYC boroughs, NJ/PA township hubs and Connecticut job centers mapped by hand in `scripts/process_oflc_data.py`
- `data/occupations.json` - SOC codes and titles that have wage data
- `data/cost_of_living.json` - cost-of-living index used by the salary calculator

To rebuild every JSON file:

```bash
python3 scripts/process_oflc_data.py
```

**Connecticut:** the 2020 Census file still uses Connecticut's old counties, while OFLC uses planning regions, so city
search covers only the hand-mapped Connecticut job centers. Dropping a 2022-or-later `national_place_by_county<year>.txt`
into `data/census/` and rebuilding adds every Connecticut town automatically.

### Automatic DOL revision check

`.github/workflows/check-dol-update.yml` runs on the 3rd of every month (and on demand from the Actions tab). It runs
`scripts/check_dol_update.py`, which compares `data/OFLC_Wages_2026-27.zip` byte-for-byte with DOL's copy. If DOL has
revised the file, the workflow rebuilds the data and opens a pull request; merging it redeploys the site. If DOL lists
a newer wage year, it opens an issue instead.

For the pull request step to work, the repository owner must enable **Settings → Actions → General → Workflow
permissions → Allow GitHub Actions to create and approve pull requests**.

## Technology Stack

- **HTML5** - Semantic structure
- **CSS3** - Custom properties, Flexbox, Grid, responsive design
- **JavaScript** - Vanilla JS, ES6+
- **D3.js v7** - SVG-based map visualization
- **TopoJSON** - Efficient geographic data format

## Local Development

1. Clone the repository:
   ```bash
   git clone https://github.com/LogicViper/h1b-wage-levels-2026--2027.git
   cd h1b-wage-levels-2026--2027
   ```

2. Start a local server:
   ```bash
   npx http-server -p 3000
   ```

3. Open http://localhost:3000 in your browser

## Deployment

`.github/workflows/deploy.yml` publishes the site to GitHub Pages on every push to `main`
(Pages source: **GitHub Actions**).

The link-preview image `og-image.png` is rendered from `scripts/og-image.html`: serve the repo, open that page at a
1200×630 viewport and screenshot it.

## License

MIT License - feel free to use and modify for your own projects.

## Credits

- Wage data from the [Office of Foreign Labor Certification](https://flag.dol.gov/wage-data/wage-data-downloads), U.S. Department of Labor
- Map data from [US Atlas TopoJSON](https://github.com/topojson/us-atlas)

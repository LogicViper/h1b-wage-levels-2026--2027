# H1B Wage Levels 2026–27

An interactive visualization tool to understand your position under the H1B wage-weighted selection framework, using the OFLC prevailing wage data series **7/2026 – 6/2027** (wage year July 1, 2026 – June 30, 2027).

Looking for the previous year (July 2025 – June 2026)? See [h1b-wage-levels-2026](https://github.com/LogicViper/h1b-wage-levels-2026).

## Live Demo

**[View Live Dashboard](https://logicviper.github.io/h1b-wage-levels-2026--2027/)**

## Features

- **Interactive US County Map** - Visualize wage levels across all US counties
- **Real-time Calculations** - Enter your salary to see your wage level across different regions
- **Occupation Selection** - Search all 846 SOC occupations with OFLC wage data
- **Hover Tooltips** - View detailed wage thresholds for any county
- **Salary Adjustment Calculator** - See the raise needed to reach each wage level
- **Multi-Location Comparison** - Compare your level across several areas side by side
- **Responsive Design** - Works on desktop, tablet, and mobile devices

## Wage Levels

| Level | Color | Description |
|-------|-------|-------------|
| Below Level 1 | Red | Below the Level 1 prevailing wage |
| Level 1 | Orange | Entry level |
| Level 2 | Yellow | Qualified |
| Level 3 | Light green | Experienced |
| Level 4 | Green | Fully competent |

## Data

All wage thresholds come from the OFLC **2026-2027 Wage Files** (updated July 1, 2026), downloaded from the
[OFLC Wage Data Downloads](https://flag.dol.gov/wage-data/wage-data-downloads) page. They are the same data
the [FLAG Wage Search](https://flag.dol.gov/wage-data/wage-search) serves for the "7/2026 - 6/2027" data series.

- `data/OFLC_Wages_2026-27.zip` - the untouched DOL release (ACWIA `ALC_Export.csv`, `Geography.csv`, occupations, technical release notes)
- `data/wages.json` - `{ area: { soc: [L1, L2, L3, L4] } }`, hourly wages × 2080 hours, rounded to whole dollars
- `data/geography.json`, `data/counties.json` - OFLC wage areas and the county → area lookup
- `data/occupations.json` - SOC codes and titles that have wage data
- `data/cost_of_living.json` - cost-of-living index used by the salary calculator

To rebuild the JSON files after DOL publishes a revision, replace the zip and run:

```bash
python3 scripts/process_oflc_data.py
```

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

`.github/workflows/deploy.yml` publishes the site to GitHub Pages on every push to `main`.
Enable it once under **Settings → Pages → Source: GitHub Actions**.

## License

MIT License - feel free to use and modify for your own projects.

## Credits

- Wage data from the [Office of Foreign Labor Certification](https://flag.dol.gov/wage-data/wage-data-downloads), U.S. Department of Labor
- Map data from [US Atlas TopoJSON](https://github.com/topojson/us-atlas)

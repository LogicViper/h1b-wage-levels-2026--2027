/**
 * H1B Wage Levels 2026–27 - Data Module
 * Loads OFLC wage data (U.S. Department of Labor) one occupation at a time,
 * plus the county and city lookups used by search.
 */

const WageData = {
  CURRENT_YEAR: '2026-27',
  PREVIOUS_YEAR: '2025-26',
  yearLabels: { '2026-27': '2026–27', '2025-26': '2025–26' },

  geography: null,   // { areaCode: { areaName, state, counties } }
  counties: null,    // { "County Name, ST": { area, areaName, state, county } }
  occupations: [],   // [{ code, title }]

  wageCache: {},     // { year: { socCode: { areaCode: [l1, l2, l3, l4] } | null } }
  pending: {},       // in-flight fetches, keyed "year/soc"
  cityIndex: null,   // built lazily from data/cities.json
  citiesPromise: null,
  countyIndex: null,

  loaded: false,
  loading: false,

  /**
   * Load the small lookup files needed before anything renders.
   * Wage thresholds are fetched per occupation by loadOccupation().
   */
  async loadData() {
    if (this.loaded || this.loading) return;
    this.loading = true;
    try {
      const [geo, counties, occupations] = await Promise.all(
        ['geography', 'counties', 'occupations'].map(async name => {
          const res = await fetch(`data/${name}.json`);
          if (!res.ok) throw new Error(`Failed to load data/${name}.json`);
          return res.json();
        })
      );
      this.geography = geo;
      this.counties = counties;
      this.occupations = occupations;
      this.loaded = true;
    } finally {
      this.loading = false;
    }
  },

  /**
   * Fetch one occupation's thresholds for the current and previous wage year.
   * Safe to call repeatedly; each file is fetched once.
   */
  async loadOccupation(socCode) {
    if (!socCode) return;
    await Promise.all([
      this.loadYear(this.CURRENT_YEAR, socCode, true),
      this.loadYear(this.PREVIOUS_YEAR, socCode, false)
    ]);
  },

  loadYear(year, socCode, required) {
    const cache = this.wageCache[year] || (this.wageCache[year] = {});
    if (socCode in cache) return Promise.resolve();
    const key = `${year}/${socCode}`;
    if (!this.pending[key]) {
      this.pending[key] = fetch(`data/wages/${year}/${socCode}.json`)
        .then(res => {
          if (res.status === 404) return null;   // occupation has no data that year
          if (!res.ok) throw new Error(`Failed to load wages for ${socCode} (${year})`);
          return res.json();
        })
        .then(data => { cache[socCode] = data; })
        .catch(err => {
          if (required) throw err;
          console.warn(err);                     // year-over-year is optional
          cache[socCode] = null;
        })
        .finally(() => { delete this.pending[key]; });
    }
    return this.pending[key];
  },

  /**
   * Wage thresholds for an area and occupation, or null.
   * The occupation must have been loaded with loadOccupation().
   */
  getWages(areaCode, socCode, year = this.CURRENT_YEAR) {
    const levels = this.wageCache[year]?.[socCode]?.[areaCode];
    if (!levels) return null;
    return { l1: levels[0], l2: levels[1], l3: levels[2], l4: levels[3] };
  },

  /** Wage level for a salary against thresholds: 0 = below L1, 1-4, or -1 without data. */
  levelFor(salary, wages) {
    if (!wages) return -1;
    if (salary >= wages.l4) return 4;
    if (salary >= wages.l3) return 3;
    if (salary >= wages.l2) return 2;
    if (salary >= wages.l1) return 1;
    return 0;
  },

  calculateWageLevel(salary, areaCode, socCode, year = this.CURRENT_YEAR) {
    return this.levelFor(salary, this.getWages(areaCode, socCode, year));
  },

  /**
   * H-1B weighted selection (DHS final rule, 90 FR 60965, effective Feb 27, 2026):
   * a registration is entered once per OEWS wage level, IV = 4 ... I = 1. A wage below
   * Level I (possible only with a non-OEWS prevailing wage source) is entered as Level I.
   */
  lotteryEntries(level) {
    return level < 0 ? null : Math.max(1, level);
  },

  entriesText(level) {
    const n = this.lotteryEntries(level);
    return n === null ? '' : `${n} ${n === 1 ? 'entry' : 'entries'}`;
  },

  levelName(level) {
    return ['Below Level 1', 'Level 1', 'Level 2', 'Level 3', 'Level 4'][level] || 'No data';
  },

  getAreaInfo(areaCode) {
    return this.geography?.[areaCode] || null;
  },

  getOccupations() {
    return this.occupations || [];
  },

  isMetro(areaCode) {
    return String(areaCode).length === 5;  // OFLC metro areas use 5-digit CBSA codes
  },

  /** "St. Louis" -> "st louis"; accents, punctuation and common abbreviations folded. */
  fold(text) {
    return String(text)
      .normalize('NFD').replace(/[̀-ͯ]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, ' ')
      .replace(/\bsaint\b/g, 'st')
      .replace(/\bfort\b/g, 'ft')
      .replace(/\bmount\b/g, 'mt')
      .trim();
  },

  /** Fetch data/cities.json once (about 200 KB) the first time someone searches. */
  loadCities() {
    if (!this.citiesPromise) {
      this.citiesPromise = fetch('data/cities.json')
        .then(res => {
          if (!res.ok) throw new Error('Failed to load city list');
          return res.json();
        })
        .then(({ counties, places }) => {
          this.cityIndex = places.map(([name, flags, ...countyIdx]) => {
            const countyKeys = countyIdx.map(i => counties[i]);
            return {
              name,
              state: countyKeys[0].slice(-2),
              fold: this.fold(name),
              incorporated: (flags & 1) === 1,
              major: (flags & 2) === 2,
              countyKeys
            };
          });
        })
        .catch(err => {
          this.citiesPromise = null;  // allow a retry on the next keystroke
          throw err;
        });
    }
    return this.citiesPromise;
  },

  buildCountyIndex() {
    this.countyIndex = Object.entries(this.counties).map(([key, c]) => ({
      key,
      name: c.county,
      state: c.state,
      fold: this.fold(c.county),
      bare: this.fold(c.county.replace(/ (County|Parish|Borough|Census Area|Municipality|Municipio|Planning Region|city)$/i, ''))
    }));
  },

  /**
   * Search counties and (once loaded) cities. Accepts "Sunnyvale", "springfield, il",
   * "Las Vegas NV". A city in more than one wage area returns one result per area.
   * @returns {Array<{kind, name, state, areaCode, areaName, counties, split, incorporated}>}
   */
  searchPlaces(query, { limit = 10, stateFilter = null } = {}) {
    if (!this.counties) return [];
    if (!this.countyIndex) this.buildCountyIndex();

    let q = this.fold(query);
    let st = stateFilter;
    const m = String(query).match(/^(.*?)[,\s]+([A-Za-z]{2})\s*$/);
    if (m && this.stateNames[m[2].toUpperCase()] && this.fold(m[1]).length >= 2) {
      st = m[2].toUpperCase();
      q = this.fold(m[1]);
    }
    if (q.length < 2) return [];

    const tier = (folded, bare) => {
      if (folded === q || bare === q) return 0;
      if (folded.startsWith(q) || (bare && bare.startsWith(q))) return 1;
      if (folded.includes(' ' + q)) return 2;
      if (q.length >= 3 && folded.includes(q)) return 3;
      return -1;
    };

    const hits = [];
    for (const c of this.countyIndex) {
      if (st && c.state !== st) continue;
      const t = tier(c.fold, c.bare);
      if (t >= 0) hits.push({ t, kind: 'county', item: c, major: false });
    }
    for (const p of this.cityIndex || []) {
      if (st && p.state !== st) continue;
      const t = tier(p.fold, null);
      if (t >= 0) hits.push({ t, kind: 'city', item: p, major: p.major });
    }

    const firstArea = h => this.counties[h.kind === 'city' ? h.item.countyKeys[0] : h.item.key].area;
    hits.sort((a, b) =>
      a.t - b.t ||
      (b.major - a.major) ||
      ((a.kind === 'city' ? 0 : 1) - (b.kind === 'city' ? 0 : 1)) ||
      (this.isMetro(firstArea(b)) - this.isMetro(firstArea(a))) ||
      ((b.item.incorporated ? 1 : 0) - (a.item.incorporated ? 1 : 0)) ||
      a.item.name.length - b.item.name.length ||
      a.item.state.localeCompare(b.item.state)
    );

    const results = [];
    for (const h of hits) {
      if (results.length >= limit) break;
      if (h.kind === 'county') {
        const c = this.counties[h.item.key];
        results.push({
          kind: 'county', name: c.county, state: c.state, areaCode: c.area,
          areaName: c.areaName, counties: [c.county], split: 1, incorporated: false
        });
        continue;
      }
      // Group the city's counties by wage area; one result per area.
      const byArea = new Map();
      for (const key of h.item.countyKeys) {
        const c = this.counties[key];
        if (!byArea.has(c.area)) byArea.set(c.area, { areaName: c.areaName, counties: [] });
        byArea.get(c.area).counties.push(c.county);
      }
      for (const [areaCode, info] of byArea) {
        results.push({
          kind: 'city', name: h.item.name, state: h.item.state, areaCode,
          areaName: info.areaName, counties: info.counties, split: byArea.size,
          incorporated: h.item.incorporated
        });
      }
    }
    return results;
  },

  /** Find a city by exact name and state (used for shared links). */
  findCity(name, stateAbbr) {
    return (this.cityIndex || []).find(p => p.name === name && p.state === stateAbbr) || null;
  },

  // FIPS state codes to abbreviations (for map integration)
  fipsToState: {
    '01': 'AL', '02': 'AK', '04': 'AZ', '05': 'AR', '06': 'CA',
    '08': 'CO', '09': 'CT', '10': 'DE', '11': 'DC', '12': 'FL',
    '13': 'GA', '15': 'HI', '16': 'ID', '17': 'IL', '18': 'IN',
    '19': 'IA', '20': 'KS', '21': 'KY', '22': 'LA', '23': 'ME',
    '24': 'MD', '25': 'MA', '26': 'MI', '27': 'MN', '28': 'MS',
    '29': 'MO', '30': 'MT', '31': 'NE', '32': 'NV', '33': 'NH',
    '34': 'NJ', '35': 'NM', '36': 'NY', '37': 'NC', '38': 'ND',
    '39': 'OH', '40': 'OK', '41': 'OR', '42': 'PA', '44': 'RI',
    '45': 'SC', '46': 'SD', '47': 'TN', '48': 'TX', '49': 'UT',
    '50': 'VT', '51': 'VA', '53': 'WA', '54': 'WV', '55': 'WI',
    '56': 'WY'
  },

  // State abbreviations to names
  stateNames: {
    'AL': 'Alabama', 'AK': 'Alaska', 'AZ': 'Arizona', 'AR': 'Arkansas',
    'CA': 'California', 'CO': 'Colorado', 'CT': 'Connecticut', 'DE': 'Delaware',
    'DC': 'District of Columbia', 'FL': 'Florida', 'GA': 'Georgia', 'HI': 'Hawaii',
    'ID': 'Idaho', 'IL': 'Illinois', 'IN': 'Indiana', 'IA': 'Iowa',
    'KS': 'Kansas', 'KY': 'Kentucky', 'LA': 'Louisiana', 'ME': 'Maine',
    'MD': 'Maryland', 'MA': 'Massachusetts', 'MI': 'Michigan', 'MN': 'Minnesota',
    'MS': 'Mississippi', 'MO': 'Missouri', 'MT': 'Montana', 'NE': 'Nebraska',
    'NV': 'Nevada', 'NH': 'New Hampshire', 'NJ': 'New Jersey', 'NM': 'New Mexico',
    'NY': 'New York', 'NC': 'North Carolina', 'ND': 'North Dakota', 'OH': 'Ohio',
    'OK': 'Oklahoma', 'OR': 'Oregon', 'PA': 'Pennsylvania', 'RI': 'Rhode Island',
    'SC': 'South Carolina', 'SD': 'South Dakota', 'TN': 'Tennessee', 'TX': 'Texas',
    'UT': 'Utah', 'VT': 'Vermont', 'VA': 'Virginia', 'WA': 'Washington',
    'WV': 'West Virginia', 'WI': 'Wisconsin', 'WY': 'Wyoming', 'PR': 'Puerto Rico'
  }
};

window.WageData = WageData;

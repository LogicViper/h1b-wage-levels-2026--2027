/**
 * H1B Wage Levels 2026–27 - Main Application
 * Interactive US county map with real OFLC wage level visualization
 */

(function () {
    'use strict';

    // Configuration
    const CONFIG = {
        colors: {
            belowLevel1: '#e74c3c',  // Red - Can't work
            level1: '#e67e22',       // Orange
            level2: '#f1c40f',       // Yellow
            level3: '#2ecc71',       // Light Green  
            level4: '#27ae60',       // Green - Best chance
            noData: '#cccccc'        // Gray - No data available
        },
        topoJsonUrl: 'https://cdn.jsdelivr.net/npm/us-atlas@3/counties-10m.json',
        defaultSalary: 120000,
        defaultOccupation: '15-2051', // Data Scientists
        multiCompareOccupation: '15-1252', // Software Developers
        // defaultState: 'MA',
        // defaultCounty: 'Suffolk County'
        ruleUrl: 'https://www.federalregister.gov/d/2025-23853'
    };

    // Application state
    const state = {
        salary: CONFIG.defaultSalary,
        occupation: CONFIG.defaultOccupation,
        selectedState: null, // Changed from '' to null
        selectedCounty: '',
        countyData: null,
        countyToArea: {},      // Map "CountyName|State" to OFLC area code
        stateCounties: {},     // Map state abbr to list of counties
        highlightedCounty: null,
        tooltipLocked: false,  // Whether tooltip is locked (requires X to dismiss)
        currentAreaCode: null, // Track current area for calculator
        currentAreaName: null,
        svg: null,
        tooltip: null,
        projection: null,
        path: null,
        zoom: null,            // D3 zoom behavior
        currentTransform: null, // Current zoom transform
        selection: null,       // { countyName, stateAbbr, areaCode, place } shown in the locked tooltip
        ready: false           // true once startup (and any shared-link restore) is done
    };

    /**
     * Initialize the application
     */
    async function init() {
        console.log('Initializing H1B Wage Levels Dashboard...');

        // Cache DOM elements
        state.tooltip = document.getElementById('tooltip');

        // Show loading state
        const mapContainer = document.getElementById('map');
        mapContainer.innerHTML = '<div class="loading">Loading wage data...</div>';

        try {
            // Load the lookup files, then only the occupations this view needs
            await WageData.loadData();

            // Build lookup tables
            buildLookupTables();

            const linked = readUrlState();
            await Promise.all([
                WageData.loadOccupation(state.occupation),
                WageData.loadOccupation(CONFIG.multiCompareOccupation)
            ]);

            // Initialize filters with real occupation data
            initFilters();
            initStateCountyDropdowns();
            initCountySearch();
            setupEventListeners();
            setupZoomControls();

            // Comparison Tool
            initComparisonTool();

            // Load and render map (don't block other features if this fails)
            try {
                await loadMap();
                // Set up map container mouse leave
                setupMapMouseLeave();

                // Handle pending default selection
                if (state.pendingDefaultSelection) {
                    const pd = state.pendingDefaultSelection;
                    zoomToState(pd.state);
                    highlightCountyByArea(pd.county, pd.state, pd.areaCode, true);
                    state.pendingDefaultSelection = null;
                }
            } catch (mapError) {
                console.error('Map failed to load:', mapError);
                mapContainer.innerHTML = `<div class="loading" style="color: #c41e3a;">
                    Map unavailable. Other features still work below.
                </div>`;
            }

            // Load COL data for calculator
            await SalaryCalculator.loadCOLData();

            // Initialize new features (these work independently of the map)
            initSalaryCalculator();
            initMultiCompare();
            initShareButton();

            // Restore the place from a shared link
            await applyLinkedPlace(linked);
            state.ready = true;
            syncUrl();

            console.log('Dashboard ready!');
        } catch (error) {
            console.error('Failed to initialize:', error);
            mapContainer.innerHTML = `<div class="loading" style="color: #c41e3a;">
                Failed to load data. Please refresh the page.
            </div>`;
        }
    }

    /**
     * Build lookup tables for county → area mapping
     */
    function buildLookupTables() {
        state.countyToArea = {};
        state.stateCounties = {};

        if (!WageData.counties) return;

        for (const [key, data] of Object.entries(WageData.counties)) {
            // Map county+state to area code - Standard Match
            const mapKey = `${data.county}|${data.state}`;
            state.countyToArea[mapKey] = data.area;

            // Normalized Match (lowercase, no punctuation, no common suffixes)
            // This handles mismatches like "St." vs "Saint", "O'Brien" vs "Obrien", etc.
            const cleanCounty = data.county.toLowerCase()
                .replace(' county', '')
                .replace(' parish', '')
                .replace(' borough', '')
                .replace(' census area', '')
                .replace(' city', '') // Handle independent cities
                .replace(/\./g, '')
                .replace(/'/g, '')
                .trim();

            const mapKeyNorm = `${cleanCounty}|${data.state}`;
            if (!state.countyToArea[mapKeyNorm]) {
                state.countyToArea[mapKeyNorm] = data.area;
            }

            // Also handle "Saint" <-> "St" conversion
            if (cleanCounty.includes('st ')) {
                const saintCounty = cleanCounty.replace('st ', 'saint ');
                const mapKeySaint = `${saintCounty}|${data.state}`;
                state.countyToArea[mapKeySaint] = data.area;
            } else if (cleanCounty.includes('saint ')) {
                const stCounty = cleanCounty.replace('saint ', 'st ');
                const mapKeySt = `${stCounty}|${data.state}`;
                state.countyToArea[mapKeySt] = data.area;
            }

            // Group counties by state
            if (!state.stateCounties[data.state]) {
                state.stateCounties[data.state] = [];
            }
            if (!state.stateCounties[data.state].some(c => c.county === data.county)) {
                state.stateCounties[data.state].push({
                    county: data.county,
                    area: data.area,
                    areaName: data.areaName
                });
            }
        }

        // Pass 2: Ingest from WageData.geography to ensure 100% coverage
        // This covers "Balance of State" areas and any counties missing from counties.json
        if (WageData.geography) {
            for (const [areaCode, areaData] of Object.entries(WageData.geography)) {
                if (areaData.counties && Array.isArray(areaData.counties)) {
                    areaData.counties.forEach(cName => {
                        const stateAbbr = areaData.state;
                        // Use the full name (e.g. "St. Francis County")
                        const mapKey = `${cName}|${stateAbbr}`;
                        if (!state.countyToArea[mapKey]) {
                            state.countyToArea[mapKey] = areaCode;
                        }

                        // Generate normalized keys
                        const cleanCounty = cName.toLowerCase()
                            .replace(' county', '')
                            .replace(' parish', '')
                            .replace(' borough', '')
                            .replace(' census area', '')
                            .replace(' city', '')
                            .replace(/\./g, '')
                            .replace(/'/g, '')
                            .replace(/ñ/g, 'n')
                            .trim();

                        const mapKeyNorm = `${cleanCounty}|${stateAbbr}`;
                        if (!state.countyToArea[mapKeyNorm]) {
                            state.countyToArea[mapKeyNorm] = areaCode;
                        }

                        // Handle Saint/St variations
                        if (cleanCounty.includes('st ')) {
                            const saintCounty = cleanCounty.replace('st ', 'saint ');
                            state.countyToArea[`${saintCounty}|${stateAbbr}`] = areaCode;
                        } else if (cleanCounty.includes('saint ')) {
                            const stCounty = cleanCounty.replace('saint ', 'st ');
                            state.countyToArea[`${stCounty}|${stateAbbr}`] = areaCode;
                        }
                    });
                }
            }
        }




        // Sort counties within each state
        for (const st in state.stateCounties) {
            state.stateCounties[st].sort((a, b) => a.county.localeCompare(b.county));
        }
    }

    /**
     * Initialize filter dropdowns with real OFLC occupation data
     */
    function initFilters() {
        const occupationInput = document.getElementById('occupation');
        const occupationValue = document.getElementById('occupation-value');
        const occupationResults = document.getElementById('occupation-results');

        // Build occupation list for searching
        const occupationsList = WageData.occupations.map(occ => ({
            code: occ.code,
            title: occ.title,
            display: `${occ.title} (${occ.code})`
        }));

        // Show the starting occupation and salary (defaults, or from a shared link)
        const defaultOcc = occupationsList.find(o => o.code === state.occupation);
        if (defaultOcc) {
            occupationInput.value = defaultOcc.display;
            occupationValue.value = defaultOcc.code;
        }
        document.getElementById('salary').value = state.salary.toLocaleString();

        let debounceTimer;

        // Occupation search input handler
        occupationInput.addEventListener('input', (e) => {
            clearTimeout(debounceTimer);
            const query = e.target.value.trim().toLowerCase();

            if (query.length === 0) {
                // Show all occupations when cleared
                occupationResults.innerHTML = occupationsList.map(o => `
                    <div class="search-result-item" data-code="${o.code}" data-display="${o.display}">
                        <strong>${o.title}</strong> <small>(${o.code})</small>
                    </div>
                `).join('');
                occupationResults.style.display = 'block';
                return;
            }

            debounceTimer = setTimeout(() => {
                // Filter occupations by title or code
                const results = occupationsList.filter(o =>
                    o.title.toLowerCase().includes(query) ||
                    o.code.toLowerCase().includes(query)
                );

                if (results.length === 0) {
                    occupationResults.innerHTML = '<div class="search-result-item no-results">No occupations found</div>';
                } else {
                    occupationResults.innerHTML = results.map(o => `
                        <div class="search-result-item" data-code="${o.code}" data-display="${o.display}">
                            <strong>${o.title}</strong> <small>(${o.code})</small>
                        </div>
                    `).join('');
                }

                occupationResults.style.display = 'block';
            }, 100);
        });

        // Handle occupation result selection
        occupationResults.addEventListener('click', async (e) => {
            const item = e.target.closest('.search-result-item');
            if (!item || item.classList.contains('no-results')) return;

            const code = item.dataset.code;
            const display = item.dataset.display;

            occupationInput.value = display;
            occupationValue.value = code;
            occupationResults.style.display = 'none';

            // Fetch this occupation's thresholds, then refresh everything that shows them
            occupationInput.classList.add('is-loading');
            try {
                await WageData.loadOccupation(code);
            } catch (err) {
                console.error(err);
                alert('Could not load wage data for this occupation. Please try again.');
                return;
            } finally {
                occupationInput.classList.remove('is-loading');
            }
            if (occupationValue.value !== code) return;  // a newer pick superseded this one
            state.occupation = code;
            refreshAll();
        });

        // Close results when clicking outside
        document.addEventListener('click', (e) => {
            if (!e.target.closest('#occupation') && !e.target.closest('#occupation-results')) {
                occupationResults.style.display = 'none';
            }
        });

        // Allow keyboard navigation
        occupationInput.addEventListener('keydown', (e) => {
            if (e.key === 'Escape') {
                occupationResults.style.display = 'none';
            }
        });

        // Show all occupations on focus
        occupationInput.addEventListener('focus', (e) => {
            occupationResults.innerHTML = occupationsList.map(o => `
                <div class="search-result-item" data-code="${o.code}" data-display="${o.display}">
                    <strong>${o.title}</strong> <small>(${o.code})</small>
                </div>
            `).join('');
            occupationResults.style.display = 'block';
        });
    }

    /**
     * Initialize state and county dropdown hierarchy
     */
    function initStateCountyDropdowns() {
        const stateInput = document.getElementById('state-filter');
        const stateValue = document.getElementById('state-filter-value');
        const stateResults = document.getElementById('state-results');
        const stateClearBtn = document.getElementById('state-clear');
        const countySelect = document.getElementById('county-filter');
        const countyClearBtn = document.getElementById('county-clear');

        if (!stateInput || !countySelect) return;

        // Build state list for searching
        const statesList = Object.keys(state.stateCounties).sort().map(abbr => ({
            abbr: abbr,
            name: WageData.stateNames[abbr] || abbr
        }));

        // State clear button handler - clears state and returns to full country view
        if (stateClearBtn) {
            stateClearBtn.addEventListener('click', (e) => {
                e.stopPropagation();
                stateInput.value = '';
                stateValue.value = '';
                state.selectedState = null; // Changed from '' to null
                state.selectedCounty = '';
                unlockTooltip();
                clearHighlight();
                updateCountyDropdown();
                updateCountyColors();
                resetZoom();

                // Clear county search too
                const countySearch = document.getElementById('county-search');
                if (countySearch) countySearch.value = '';
            });
        }

        // County clear button handler - clears county and returns to state view
        if (countyClearBtn) {
            countyClearBtn.addEventListener('click', (e) => {
                e.stopPropagation();
                countySelect.value = '';
                state.selectedCounty = '';
                unlockTooltip();
                clearHighlight();

                // Clear county search too
                const countySearch = document.getElementById('county-search');
                if (countySearch) countySearch.value = '';
            });
        }

        let debounceTimer;

        // State search input handler
        stateInput.addEventListener('input', (e) => {
            clearTimeout(debounceTimer);
            const query = e.target.value.trim().toLowerCase();

            if (query.length === 0) {
                stateResults.style.display = 'none';
                stateResults.innerHTML = '';
                // Clear state selection
                stateValue.value = '';
                state.selectedState = null; // Changed from '' to null
                state.selectedCounty = '';
                unlockTooltip();
                updateCountyDropdown();
                updateCountyColors();
                resetZoom();
                return;
            }

            debounceTimer = setTimeout(() => {
                // Filter states by name or abbreviation
                const results = statesList.filter(s =>
                    s.name.toLowerCase().includes(query) ||
                    s.abbr.toLowerCase().includes(query)
                ).slice(0, 10);

                if (results.length === 0) {
                    stateResults.innerHTML = '<div class="search-result-item no-results">No states found</div>';
                } else {
                    stateResults.innerHTML = results.map(s => `
                        <div class="search-result-item" data-abbr="${s.abbr}" data-name="${s.name}">
                            <strong>${s.name}</strong> <small>(${s.abbr})</small>
                        </div>
                    `).join('');
                }

                stateResults.style.display = 'block';
            }, 100);
        });

        // Handle state result selection
        stateResults.addEventListener('click', (e) => {
            const item = e.target.closest('.search-result-item');
            if (!item || item.classList.contains('no-results')) return;

            const abbr = item.dataset.abbr;
            const name = item.dataset.name;

            stateInput.value = name;
            stateValue.value = abbr;
            stateResults.style.display = 'none';

            // Update state
            state.selectedState = abbr;
            state.selectedCounty = '';
            unlockTooltip();
            updateCountyDropdown();
            updateCountyColors();
            zoomToState(abbr);
        });

        // Close results when clicking outside
        document.addEventListener('click', (e) => {
            if (!e.target.closest('.filter-group.search-container') ||
                (e.target.closest('.filter-group.search-container') &&
                    !e.target.closest('#state-filter') &&
                    !e.target.closest('#state-results'))) {
                if (!e.target.closest('.filter-group.search-container') ||
                    e.target.id === 'county-search') {
                    stateResults.style.display = 'none';
                }
            }
        });

        // Allow keyboard navigation
        stateInput.addEventListener('keydown', (e) => {
            if (e.key === 'Escape') {
                stateResults.style.display = 'none';
            }
        });

        // Show all states on focus if empty
        stateInput.addEventListener('focus', (e) => {
            if (e.target.value.trim() === '') {
                stateResults.innerHTML = statesList.map(s => `
                    <div class="search-result-item" data-abbr="${s.abbr}" data-name="${s.name}">
                        <strong>${s.name}</strong> <small>(${s.abbr})</small>
                    </div>
                `).join('');
                stateResults.style.display = 'block';
            }
        });

        // County change handler
        countySelect.addEventListener('change', (e) => {
            const value = e.target.value;
            if (!value) {
                state.selectedCounty = '';
                unlockTooltip();
                clearHighlight();
                return;
            }

            // Value format: "CountyName|AreaCode"
            const [countyName, areaCode] = value.split('|');
            state.selectedCounty = countyName;

            // Highlight the county and lock tooltip
            highlightCountyByArea(countyName, state.selectedState, areaCode, true);
        });

        // Apply Defaults if available
        if (CONFIG.defaultState) {
            const stateName = WageData.stateNames[CONFIG.defaultState];
            if (stateName) {
                // Set state
                stateInput.value = stateName;
                stateValue.value = CONFIG.defaultState;
                state.selectedState = CONFIG.defaultState;

                // Trigger updates
                updateCountyDropdown();
                updateCountyColors(); // This might be early if map isn't ready, but safe

                // Set county if available
                if (CONFIG.defaultCounty) {
                    const countyOption = Array.from(countySelect.options)
                        .find(opt => opt.text === CONFIG.defaultCounty);

                    if (countyOption) {
                        countySelect.value = countyOption.value;
                        const [countyName, areaCode] = countyOption.value.split('|');
                        state.selectedCounty = countyName;

                        // We need to wait for map to load to highlight/zoom
                        // We'll set a flag or try immediate if map is ready (checked in functions)
                        // Ideally, we do this after map load, but this function runs before map load.
                        // So let's store the intent and execute it in init() or after map load.
                        state.pendingDefaultSelection = {
                            state: CONFIG.defaultState,
                            county: CONFIG.defaultCounty,
                            areaCode: areaCode
                        };
                    }
                }
            }
        }
    }


    /**
     * Update county dropdown based on selected state
     */
    function updateCountyDropdown() {
        const countySelect = document.getElementById('county-filter');

        if (!state.selectedState) {
            countySelect.innerHTML = '<option value="">(Select State First)</option>';
            return;
        }

        const counties = state.stateCounties[state.selectedState] || [];

        countySelect.innerHTML = '<option value="">(All Counties)</option>';
        counties.forEach(c => {
            const option = document.createElement('option');
            option.value = `${c.county}|${c.area}`;
            option.textContent = c.county;
            countySelect.appendChild(option);
        });
    }

    /**
     * Initialize county search with autocomplete
     */
    function initCountySearch() {
        const searchInput = document.getElementById('county-search');
        const searchResults = document.getElementById('search-results');

        if (!searchInput || !searchResults) return;

        attachPlaceSearch(searchInput, searchResults, {
            limit: 8,
            onSelect: (r) => {
                searchInput.value = placeLabel(r);
                selectPlace(r);
            }
        });

        // Close results when clicking outside
        document.addEventListener('click', (e) => {
            if (!e.target.closest('.search-container')) {
                searchResults.style.display = 'none';
            }
        });

        // Allow keyboard navigation
        searchInput.addEventListener('keydown', (e) => {
            if (e.key === 'Escape') {
                searchResults.style.display = 'none';
            }
        });
    }

    /**
     * Wire a text input to the combined city + county search.
     * The city list (~200 KB) is fetched on the first keystroke; county results show meanwhile.
     */
    function attachPlaceSearch(input, resultsEl, { limit = 8, stateFilter = () => null, onSelect }) {
        let debounceTimer;
        let lastResults = [];

        const render = () => {
            const query = input.value.trim();
            if (query.length < 2) {
                resultsEl.style.display = 'none';
                resultsEl.innerHTML = '';
                return;
            }
            lastResults = WageData.searchPlaces(query, { limit, stateFilter: stateFilter() });
            resultsEl.innerHTML = lastResults.length
                ? lastResults.map((r, i) => placeResultHtml(r, i)).join('')
                : `<div class="search-result-item no-results">No matching city or county.
                       <br><small>Connecticut towns: search the planning region, e.g. "Capitol".</small></div>`;
            resultsEl.style.display = 'block';
        };

        input.addEventListener('input', () => {
            clearTimeout(debounceTimer);
            debounceTimer = setTimeout(render, 120);
            if (!WageData.cityIndex) {
                WageData.loadCities().then(render).catch(err => console.error(err));
            }
        });

        input.addEventListener('focus', () => {
            if (!WageData.cityIndex) WageData.loadCities().catch(() => {});
        });

        resultsEl.addEventListener('click', (e) => {
            const item = e.target.closest('.search-result-item');
            if (!item || item.classList.contains('no-results')) return;
            const r = lastResults[Number(item.dataset.index)];
            resultsEl.style.display = 'none';
            if (r) onSelect(r);
        });

        input.addEventListener('keydown', (e) => {
            if (e.key === 'Escape') resultsEl.style.display = 'none';
            if (e.key === 'Enter' && lastResults.length && resultsEl.style.display === 'block') {
                e.preventDefault();
                resultsEl.style.display = 'none';
                onSelect(lastResults[0]);
            }
        });
    }

    function placeLabel(r) {
        return `${r.name}, ${r.state}`;
    }

    function escapeHtml(text) {
        return String(text).replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]);
    }

    function placeResultHtml(r, index) {
        const tag = r.kind === 'county' ? 'County' : (r.incorporated ? 'City' : 'Community');
        const where = r.kind === 'city' ? `${escapeHtml(r.counties.join(', '))} → ` : '';
        const split = r.split > 1
            ? `<div class="split-note">Spans ${r.split} wage areas: pick the county your worksite is in</div>`
            : '';
        return `
            <div class="search-result-item" data-index="${index}">
                <strong>${escapeHtml(r.name)}</strong>, ${r.state}
                <span class="result-tag result-tag-${r.kind}">${tag}</span>
                <br><small>${where}${escapeHtml(r.areaName)}</small>
                ${split}
            </div>`;
    }

    /**
     * Select a search result (city or county): sync the state/county filters,
     * zoom the map and open the locked tooltip.
     */
    function selectPlace(r) {
        const county = r.counties[0];
        const stateAbbr = r.state;

        document.getElementById('state-filter').value = WageData.stateNames[stateAbbr] || stateAbbr;
        document.getElementById('state-filter-value').value = stateAbbr;
        state.selectedState = stateAbbr;
        state.selectedCounty = county;
        updateCountyDropdown();
        document.getElementById('county-filter').value = `${county}|${r.areaCode}`;
        updateCountyColors();

        const place = r.kind === 'city' ? { name: r.name, state: r.state, split: r.split, counties: r.counties } : null;
        zoomToState(stateAbbr);
        highlightCountyByArea(county, stateAbbr, r.areaCode, true, place);
    }

    /**
     * Unlock tooltip (allow hover again)
     */
    function unlockTooltip() {
        state.tooltipLocked = false;
        state.tooltip.classList.remove('locked');
        // Shift zoom controls back to left
        const zoomControls = document.querySelector('.zoom-controls');
        if (zoomControls) zoomControls.classList.remove('shifted');
    }

    /**
     * Clear county highlight
     */
    function clearHighlight() {
        // Clear ALL highlighted counties, not just the one in state
        if (state.svg) {
            state.svg.selectAll('.county.highlighted').classed('highlighted', false);
        }
        state.highlightedCounty = null;
        state.selection = null;
        state.tooltip.classList.remove('visible');
        unlockTooltip();

        // Clear current area for calculator
        state.currentAreaCode = null;
        state.currentAreaName = null;
        updateSalaryGaps(); // Update calculator
        syncUrl();
    }

    /**
     * Highlight a county on the map by area code.
     * @param {object|null} place - { name, state, split } when the user picked a city
     */
    function highlightCountyByArea(countyName, stateAbbr, areaCode, lockTooltip = false, place = null) {
        clearHighlight();

        // Get wage data for this area
        const wages = WageData.getWages(areaCode, state.occupation);
        const level = wages ? WageData.calculateWageLevel(state.salary, areaCode, state.occupation) : -1;
        const areaInfo = WageData.getAreaInfo(areaCode);

        // Show details with lock if specified
        state.selection = { countyName, stateAbbr, areaCode, place };
        showCountyDetails(countyName, stateAbbr, areaCode, wages, level, areaInfo, lockTooltip, place);

        // Find and highlight ONLY the specific county selected, not the entire metro area
        if (!state.svg) return;

        // Normalize the county name for comparison
        const normalizeCountyName = (name) => {
            return name.toLowerCase()
                .replace(' county', '')
                .replace(' parish', '')
                .replace(' borough', '')
                .replace(' census area', '')
                .replace(' city', '')
                .replace(/\./g, '')
                .replace(/'/g, '')
                .replace(/ñ/g, 'n')
                .trim();
        };

        // A city can cover several counties of one wage area (New York City: five)
        const targets = new Set((place?.counties?.length ? place.counties : [countyName]).map(normalizeCountyName));

        state.svg.selectAll('.county').each(function (d) {
            const fipsState = String(d.id).padStart(5, '0').substring(0, 2);
            const fipsStateAbbr = WageData.fipsToState[fipsState];

            if (fipsStateAbbr === stateAbbr) {
                const cName = d.properties?.name;
                if (cName && targets.has(normalizeCountyName(cName))) {
                    const element = d3.select(this);
                    element.classed('highlighted', true);
                    element.raise(); // Bring to front so stroke is visible on all sides
                    state.highlightedCounty = element;
                }
            }
        });

        // Store current area for calculator
        state.currentAreaCode = areaCode;
        state.currentAreaName = place ? `${place.name}, ${place.state}` : `${countyName}, ${stateAbbr}`;
        updateSalaryGaps(); // Update calculator
        syncUrl();
    }

    /**
     * Show detailed info for a selected county
     */
    function showCountyDetails(countyName, stateAbbr, areaCode, wages, level, areaInfo, lockTooltip = false, place = null) {
        const stateName = WageData.stateNames[stateAbbr] || stateAbbr;
        const title = place ? `${place.name}, ${stateName}` : `${countyName}, ${stateName}`;
        const placeCounties = place?.counties?.length ? place.counties : [countyName];
        const countyLine = place
            ? `<strong>${placeCounties.length > 1 ? 'Counties' : 'County'}:</strong> ${escapeHtml(placeCounties.join(', '))}<br>`
            : '';
        const splitLine = place && place.split > 1
            ? `<div class="split-note">${escapeHtml(place.name)} spans ${place.split} wage areas. This is the one for ${escapeHtml(placeCounties.join(', '))}; search again to pick another.</div>`
            : '';

        // Add close button if locked
        const closeButton = lockTooltip ?
            '<button class="tooltip-close" onclick="window.closeLockedTooltip()" title="Close">✕</button>' : '';

        let content;
        if (wages && level >= 0) {
            content = `
                ${closeButton}
                <div class="tooltip-title">${escapeHtml(title)}</div>
                <div class="tooltip-content">
                    ${countyLine}<strong>Area:</strong> ${areaInfo?.areaName || 'N/A'}<br>
                    <strong>Your Salary:</strong> $${state.salary.toLocaleString()}<br><br>
                    <strong>${WageData.yearLabels[WageData.CURRENT_YEAR]} thresholds (annual):</strong><br>
                    Level 1: $${wages.l1.toLocaleString()}<br>
                    Level 2: $${wages.l2.toLocaleString()}<br>
                    Level 3: $${wages.l3.toLocaleString()}<br>
                    Level 4: $${wages.l4.toLocaleString()}
                </div>
                ${levelBadgeHtml(level)}
                ${yoyHtml(areaCode, state.salary, state.occupation)}
                ${splitLine}
            `;
        } else {
            content = `
                ${closeButton}
                <div class="tooltip-title">${escapeHtml(title)}</div>
                <div class="tooltip-content">
                    ${countyLine}<strong>Area:</strong> ${areaInfo?.areaName || 'N/A'}<br><br>
                    ⚠️ No wage data available for the selected occupation in this area.
                </div>
                ${splitLine}
            `;
        }

        state.tooltip.innerHTML = content;
        state.tooltip.style.left = `20px`;
        state.tooltip.style.top = `20px`;
        state.tooltip.classList.add('visible');

        if (lockTooltip) {
            state.tooltipLocked = true;
            state.tooltip.classList.add('locked');
            // Shift zoom controls to right to avoid overlap
            const zoomControls = document.querySelector('.zoom-controls');
            if (zoomControls) zoomControls.classList.add('shifted');
        }
    }

    const LEVEL_COLORS = () => [
        CONFIG.colors.belowLevel1, CONFIG.colors.level1, CONFIG.colors.level2,
        CONFIG.colors.level3, CONFIG.colors.level4
    ];

    /** Colored bar: "Level 2 · 2 lottery entries" (below L1 explains the Level 1 rule). */
    function levelBadgeHtml(level, compact = false) {
        if (level < 0) return '';
        const color = LEVEL_COLORS()[level];
        const text = level === 0
            ? (compact ? 'Below Level 1 · 1 entry*' : 'Below Level 1 · counts as 1 entry only with a non-DOL wage survey')
            : `${WageData.levelName(level)} · ${WageData.entriesText(level)} in the lottery`;
        return `<div class="tooltip-level" style="background-color: ${color}; color: ${level <= 1 ? '#fff' : '#333'};">${text}</div>`;
    }

    /** "▼ Was Level 3 in 2025–26" when the new wage year moved this salary. */
    function yoyHtml(areaCode, salary, occupation) {
        const prev = WageData.getWages(areaCode, occupation, WageData.PREVIOUS_YEAR);
        const cur = WageData.getWages(areaCode, occupation);
        if (!prev || !cur) return '';
        const before = WageData.levelFor(salary, prev);
        const now = WageData.levelFor(salary, cur);
        const year = WageData.yearLabels[WageData.PREVIOUS_YEAR];
        if (before === now) {
            return `<div class="yoy yoy-same">Same level as in ${year}</div>`;
        }
        const down = now < before;
        return `<div class="yoy ${down ? 'yoy-down' : 'yoy-up'}">${down ? '▼' : '▲'} Was ${WageData.levelName(before)} in ${year}${down ? ': new thresholds moved this salary down' : ''}</div>`;
    }

    /** Re-render the locked tooltip after salary or occupation changes. */
    function refreshSelection() {
        const sel = state.selection;
        if (!sel || !state.tooltipLocked) return;
        const wages = WageData.getWages(sel.areaCode, state.occupation);
        const level = wages ? WageData.calculateWageLevel(state.salary, sel.areaCode, state.occupation) : -1;
        showCountyDetails(sel.countyName, sel.stateAbbr, sel.areaCode, wages, level,
            WageData.getAreaInfo(sel.areaCode), true, sel.place);
    }

    /** One place to refresh every view after salary or occupation changes. */
    function refreshAll() {
        updateCountyColors();
        updateComparison();
        updateSalaryGaps();
        refreshSelection();
        syncUrl();
    }

    // Global function to close locked tooltip
    window.closeLockedTooltip = function () {
        state.selectedCounty = '';

        // Reset county dropdown
        const countySelect = document.getElementById('county-filter');
        if (countySelect) countySelect.value = '';

        // Clear search input
        const searchInput = document.getElementById('county-search');
        if (searchInput) searchInput.value = '';

        clearHighlight();
    };

    /**
     * Set up map container mouse leave handler
     */
    function setupMapMouseLeave() {
        const mapContainer = document.getElementById('map');

        mapContainer.addEventListener('mouseleave', () => {
            // Only hide tooltip if not locked
            if (!state.tooltipLocked) {
                state.tooltip.classList.remove('visible');
            }
        });
    }

    /**
     * Zoom to fit a specific state
     */
    function zoomToState(stateAbbr) {
        if (!state.svg || !state.countyData) return;

        const stateFips = Object.entries(WageData.fipsToState).find(([fips, abbr]) => abbr === stateAbbr)?.[0];
        if (!stateFips) return;

        // Get all counties in this state
        const counties = topojson.feature(state.countyData, state.countyData.objects.counties);
        const stateCounties = counties.features.filter(d => d.id.substring(0, 2) === stateFips);

        if (stateCounties.length === 0) return;

        // Calculate bounds
        const bounds = state.path.bounds({
            type: 'FeatureCollection',
            features: stateCounties
        });

        const mapContainer = document.getElementById('map');
        const width = mapContainer.clientWidth;
        const height = mapContainer.clientHeight || 500;

        const [[x0, y0], [x1, y1]] = bounds;
        const dx = x1 - x0;
        const dy = y1 - y0;
        const x = (x0 + x1) / 2;
        const y = (y0 + y1) / 2;

        // Calculate scale with padding
        const scale = Math.min(8, 0.85 / Math.max(dx / width, dy / height));
        const translate = [width / 2 - scale * x, height / 2 - scale * y];

        // Apply zoom transform
        const transform = d3.zoomIdentity
            .translate(translate[0], translate[1])
            .scale(scale);

        state.svg.transition()
            .duration(750)
            .call(state.zoom.transform, transform);

        state.currentTransform = transform;

        // Add county labels after zoom
        setTimeout(() => {
            addCountyLabels(stateAbbr, stateCounties, scale);
        }, 800);
    }

    /**
     * Add county name labels for a zoomed state
     * NOTE: Disabled as per user request - labels were cluttering the view
     */
    function addCountyLabels(stateAbbr, stateCounties, scale) {
        // Labels disabled - just remove any existing labels
        if (state.svg) {
            state.svg.selectAll('.county-label').remove();
            state.svg.selectAll('.county-labels').remove();
        }
        return;
    }

    /**
     * Reset zoom to initial view
     */
    function resetZoom() {
        if (!state.svg) return;

        // Remove county labels
        state.svg.selectAll('.county-label').remove();
        state.svg.selectAll('.county-labels').remove();

        state.svg.transition()
            .duration(750)
            .call(state.zoom.transform, d3.zoomIdentity);

        state.currentTransform = null;
    }

    /**
     * Zoom in by a fixed factor
     */
    function zoomIn() {
        if (!state.svg || !state.zoom) return;
        state.svg.transition()
            .duration(300)
            .call(state.zoom.scaleBy, 1.5);
    }

    /**
     * Zoom out by a fixed factor
     */
    function zoomOut() {
        if (!state.svg || !state.zoom) return;
        state.svg.transition()
            .duration(300)
            .call(state.zoom.scaleBy, 0.67);
    }

    /**
     * Set up zoom control buttons
     */
    function setupZoomControls() {
        const zoomInBtn = document.getElementById('zoom-in');
        const zoomOutBtn = document.getElementById('zoom-out');
        const zoomResetBtn = document.getElementById('zoom-reset');

        if (zoomInBtn) {
            zoomInBtn.addEventListener('click', zoomIn);
        }
        if (zoomOutBtn) {
            zoomOutBtn.addEventListener('click', zoomOut);
        }
        if (zoomResetBtn) {
            zoomResetBtn.addEventListener('click', resetZoom);
        }
    }

    /**
     * Load TopoJSON data and render map
     */
    async function loadMap() {
        const mapContainer = document.getElementById('map');
        mapContainer.innerHTML = '<div class="loading">Loading map...</div>';

        try {
            const response = await fetch(CONFIG.topoJsonUrl);
            if (!response.ok) throw new Error('Failed to load map data');

            const us = await response.json();
            state.countyData = us;

            // Clear loading state
            mapContainer.innerHTML = '';

            // Render the map
            renderMap(us);
        } catch (error) {
            console.error('Error loading map:', error);
            mapContainer.innerHTML = `<div class="loading" style="color: #c41e3a;">
                Failed to load map. Please refresh the page.
            </div>`;
        }
    }

    /**
     * Render the US county map
     */
    function renderMap(us) {
        const mapContainer = document.getElementById('map');
        const width = mapContainer.clientWidth;
        const height = mapContainer.clientHeight || 500;

        // Create SVG
        state.svg = d3.select('#map')
            .append('svg')
            .attr('viewBox', `0 0 ${width} ${height}`)
            .attr('preserveAspectRatio', 'xMidYMid meet');

        // Create main group for zooming
        const g = state.svg.append('g').attr('class', 'map-group');

        // Create projection
        state.projection = d3.geoAlbersUsa()
            .scale(width * 1.05)
            .translate([width / 2, height / 2]);

        state.path = d3.geoPath().projection(state.projection);

        // Set up zoom behavior
        state.zoom = d3.zoom()
            .scaleExtent([1, 12])
            .on('zoom', (event) => {
                g.attr('transform', event.transform);
                state.currentTransform = event.transform;

                // Adjust stroke width based on zoom
                const strokeWidth = 0.3 / event.transform.k;
                g.selectAll('.county').style('stroke-width', `${strokeWidth}px`);

                // Adjust state border stroke
                g.selectAll('.state-border').style('stroke-width', `${1 / event.transform.k}px`);
            });

        state.svg.call(state.zoom);

        // Get features
        const counties = topojson.feature(us, us.objects.counties);

        // Draw counties
        g.append('g')
            .attr('class', 'counties')
            .selectAll('path')
            .data(counties.features)
            .enter()
            .append('path')
            .attr('class', 'county')
            .attr('d', state.path)
            .attr('fill', d => getCountyColor(d))
            .attr('data-fips', d => d.id)
            .on('mouseover', handleMouseOver)
            .on('mousemove', handleMouseMove)
            .on('mouseout', handleMouseOut)
            .on('click', handleCountyClick);

        // Draw state borders
        g.append('path')
            .datum(topojson.mesh(us, us.objects.states, (a, b) => a !== b))
            .attr('class', 'state-border')
            .attr('d', state.path);
    }

    /**
     * Get color for a county based on wage level
     */
    function getCountyColor(county) {
        // Ensure ID is treated as a 5-digit string (handles numeric IDs safely)
        const fips = String(county.id).padStart(5, '0');
        const fipsState = fips.substring(0, 2);
        const stateAbbr = WageData.fipsToState[fipsState];

        if (!stateAbbr) return CONFIG.colors.noData;

        // Filter by selected state if set
        if (state.selectedState && stateAbbr !== state.selectedState) {
            return '#e8e8e8'; // Muted color for non-selected states
        }

        // Get county name from properties
        const countyName = county.properties?.name;
        if (!countyName) return CONFIG.colors.noData;

        // Find the OFLC area for this county
        const key1 = `${countyName} County|${stateAbbr}`;
        const key2 = `${countyName}|${stateAbbr}`;
        let areaCode = state.countyToArea[key1] || state.countyToArea[key2];

        // If not found, try normalized lookup
        if (!areaCode) {
            const cleanName = countyName.toLowerCase()
                .replace(/\./g, '')
                .replace(/'/g, '')
                .trim();
            const keyNorm = `${cleanName}|${stateAbbr}`;
            areaCode = state.countyToArea[keyNorm];
        }

        if (!areaCode) return CONFIG.colors.noData;

        // Get wage level
        const level = WageData.calculateWageLevel(state.salary, areaCode, state.occupation);

        switch (level) {
            case 0: return CONFIG.colors.belowLevel1;
            case 1: return CONFIG.colors.level1;
            case 2: return CONFIG.colors.level2;
            case 3: return CONFIG.colors.level3;
            case 4: return CONFIG.colors.level4;
            default: return CONFIG.colors.levelBelow;
        }
    }

    /**
     * Update all county colors
     */
    function updateCountyColors() {
        if (!state.svg) return;

        state.svg.selectAll('.county')
            .transition()
            .duration(300)
            .attr('fill', d => getCountyColor(d));
    }

    /**
     * Handle mouse over county
     */
    function handleMouseOver(event, d) {
        // Don't show hover tooltip if tooltip is locked
        if (state.tooltipLocked) return;

        const fips = d.id;
        const fipsState = fips.substring(0, 2);
        const stateAbbr = WageData.fipsToState[fipsState];

        // Don't show tooltip for counties outside selected state
        if (state.selectedState && stateAbbr !== state.selectedState) {
            return;
        }

        const tooltip = state.tooltip;
        const stateName = WageData.stateNames[stateAbbr] || 'Unknown';
        const countyName = d.properties?.name || `County ${fips}`;

        // Find OFLC area
        const key1 = `${countyName} County|${stateAbbr}`;
        const key2 = `${countyName}|${stateAbbr}`;
        let areaCode = state.countyToArea[key1] || state.countyToArea[key2];

        // If not found, try normalized lookup
        if (!areaCode) {
            const cleanName = countyName.toLowerCase()
                .replace(/\./g, '')
                .replace(/'/g, '')
                .trim();
            const keyNorm = `${cleanName}|${stateAbbr}`;
            areaCode = state.countyToArea[keyNorm];
        }

        const wages = areaCode ? WageData.getWages(areaCode, state.occupation) : null;
        const level = wages ? WageData.calculateWageLevel(state.salary, areaCode, state.occupation) : -1;
        const areaInfo = areaCode ? WageData.getAreaInfo(areaCode) : null;

        let content;
        if (wages && level >= 0) {
            content = `
                <div class="tooltip-title">${countyName}, ${stateName}</div>
                <div class="tooltip-content">
                    <strong>Area:</strong> ${areaInfo?.areaName || 'N/A'}<br>
                    <strong>Wage Thresholds:</strong><br>
                    L1: $${wages.l1.toLocaleString()} | L2: $${wages.l2.toLocaleString()}<br>
                    L3: $${wages.l3.toLocaleString()} | L4: $${wages.l4.toLocaleString()}
                </div>
                ${levelBadgeHtml(level, true)}
                ${yoyHtml(areaCode, state.salary, state.occupation)}
            `;
        } else {
            content = `
                <div class="tooltip-title">${countyName}, ${stateName}</div>
                <div class="tooltip-content">
                    No wage data for this occupation in this area.
                </div>
            `;
        }

        tooltip.innerHTML = content;
        tooltip.classList.add('visible');
    }

    /**
     * Handle mouse move
     */
    function handleMouseMove(event) {
        // Don't move tooltip if locked
        if (state.tooltipLocked) return;

        const tooltip = state.tooltip;
        const mapContainer = document.getElementById('map');
        const rect = mapContainer.getBoundingClientRect();

        let x = event.clientX - rect.left + 15;
        let y = event.clientY - rect.top + 15;

        // Prevent tooltip from going outside container
        const tooltipRect = tooltip.getBoundingClientRect();
        if (x + tooltipRect.width > rect.width) {
            x = event.clientX - rect.left - tooltipRect.width - 15;
        }
        if (y + tooltipRect.height > rect.height) {
            y = event.clientY - rect.top - tooltipRect.height - 15;
        }

        tooltip.style.left = `${x}px`;
        tooltip.style.top = `${y}px`;
    }

    /**
     * Handle mouse out
     */
    function handleMouseOut() {
        // Only hide if not locked
        if (!state.tooltipLocked && !state.highlightedCounty) {
            state.tooltip.classList.remove('visible');
        }
    }

    /**
     * Handle county click
     */
    function handleCountyClick(event, d) {
        const fips = String(d.id).padStart(5, '0');
        const fipsState = fips.substring(0, 2);
        const stateAbbr = WageData.fipsToState[fipsState];
        const countyName = d.properties?.name || `County ${fips}`;

        const key1 = `${countyName} County|${stateAbbr}`;
        const key2 = `${countyName}|${stateAbbr}`;
        const areaCode = state.countyToArea[key1] || state.countyToArea[key2];

        if (areaCode) {
            // Update state search input
            document.getElementById('state-filter').value = WageData.stateNames[stateAbbr] || stateAbbr;
            document.getElementById('state-filter-value').value = stateAbbr;
            state.selectedState = stateAbbr;
            updateCountyDropdown();

            const countySelect = document.getElementById('county-filter');
            countySelect.value = `${countyName} County|${areaCode}`;

            // Update Quick Search field to match
            const quickSearch = document.getElementById('county-search');
            if (quickSearch) {
                quickSearch.value = `${countyName} County, ${stateAbbr}`;
            }

            // Zoom to state if not already
            zoomToState(stateAbbr);

            // Highlight with locked tooltip
            highlightCountyByArea(countyName, stateAbbr, areaCode, true);
        }
    }

    /**
     * Set up event listeners for filters
     */
    function setupEventListeners() {
        // Salary input
        const salaryInput = document.getElementById('salary');
        salaryInput.addEventListener('input', debounce((e) => {
            const value = parseSalary(e.target.value);
            if (value > 0) {
                state.salary = value;
                refreshAll();
            }
        }, 300));

        salaryInput.addEventListener('blur', (e) => {
            const value = parseSalary(e.target.value);
            if (value > 0) {
                e.target.value = value.toLocaleString();
            }
        });

        // Note: Occupation input is handled in initFilters()

        // Handle window resize
        window.addEventListener('resize', debounce(() => {
            if (state.countyData) {
                document.getElementById('map').innerHTML = '';
                renderMap(state.countyData);

                // Re-apply state zoom if selected
                if (state.selectedState) {
                    setTimeout(() => zoomToState(state.selectedState), 100);
                }
            }
        }, 250));
    }

    /**
     * Parse salary string to number
     */
    function parseSalary(str) {
        if (!str) return 0;
        const cleaned = str.replace(/[$,\s]/g, '');
        return parseInt(cleaned, 10) || 0;
    }

    /**
     * Debounce function
     */
    function debounce(func, wait) {
        let timeout;
        return function executedFunction(...args) {
            const later = () => {
                clearTimeout(timeout);
                func(...args);
            };
            clearTimeout(timeout);
            timeout = setTimeout(later, wait);
        };
    }

    // Comparison Tool Logic
    function initComparisonTool() {
        const compSection = document.getElementById('comparison-tool');
        const locA = document.getElementById('comp-loc-a');
        const locB = document.getElementById('comp-loc-b');

        // Populate dropdowns with sorted Areas
        if (!WageData.geography) return;
        const areas = Object.values(WageData.geography).sort((a, b) => a.areaName.localeCompare(b.areaName));

        areas.forEach(area => {
            // Find key by object value
            const code = Object.keys(WageData.geography).find(key => WageData.geography[key] === area);
            if (code) {
                const optA = new Option(area.areaName, code);
                const optB = new Option(area.areaName, code);
                locA.add(optA);
                locB.add(optB);
            }
        });

        // Set Defaults: Boston (14460) vs San Francisco (41860)
        locA.value = '14460';
        locB.value = '41860';

        // Event Listeners
        locA.addEventListener('change', updateComparison);
        locB.addEventListener('change', updateComparison);

        // Show section
        compSection.classList.remove('hidden');

        // Initial Update
        updateComparison();
    }

    function updateComparison() {
        const locA = document.getElementById('comp-loc-a').value;
        const locB = document.getElementById('comp-loc-b').value;

        // Get fresh salary directly from input to avoid stale state
        const salaryInput = document.getElementById('salary');
        const salary = salaryInput ? parseSalary(salaryInput.value) : state.salary;
        const occupation = state.occupation;

        if (!occupation || !salary) return;

        updateNode('node-a', locA, salary, occupation);
        updateNode('node-b', locB, salary, occupation);
    }

    function updateNode(nodeId, areaCode, salary, occupation) {
        const container = document.getElementById(nodeId);
        const node = container.querySelector('.comp-node');
        const label = container.querySelector('.comp-level-label');
        const text = container.querySelector('.comp-hike-text');
        let yoy = container.querySelector('.comp-yoy');
        if (!yoy) {
            yoy = document.createElement('div');
            yoy.className = 'comp-yoy';
            container.appendChild(yoy);
        }
        yoy.innerHTML = '';

        if (!areaCode) {
            node.className = 'comp-node no-data';
            label.textContent = 'Select Area';
            text.textContent = 'Please select a location to see comparisons.';
            return;
        }

        const level = WageData.calculateWageLevel(salary, areaCode, occupation);
        const wages = WageData.getWages(areaCode, occupation);

        // Reset classes
        node.className = 'comp-node';
        if (level === 0) node.classList.add('level-below');
        else if (level >= 1 && level <= 4) node.classList.add(`level-${level}`);
        else node.classList.add('no-data');

        // Label: level and lottery entries
        label.textContent = (level >= 0 && level <= 4)
            ? `${WageData.levelName(level)} · ${WageData.entriesText(level)}${level === 0 ? '*' : ''}`
            : 'No Data';

        if (!wages) {
            text.textContent = 'No wage data available for this occupation.';
            return;
        }
        yoy.innerHTML = yoyHtml(areaCode, salary, occupation);

        // Calculate next level logic
        let targetLevel = level + 1;
        if (level === 0) targetLevel = 1;

        if (level >= 4) {
            text.textContent = 'You are at the highest wage level: 4 lottery entries.';
            return;
        }

        const targetWage = wages[`l${targetLevel}`];
        if (!targetWage) {
            text.textContent = 'Data unavailable for next level.';
            return;
        }

        const diff = targetWage - salary;
        if (diff <= 0) {
            text.textContent = 'You meet the requirements for this level.';
        } else {
            const percent = Math.round((diff / salary) * 100);

            // Handle edge cases where salary is very low (e.g. user typing)
            if (salary < 10000) {
                // If salary is unrealistically low (< $10k), showing % is confusing (e.g. 10000%)
                text.innerHTML = `Need <strong>$${diff.toLocaleString()} hike</strong> to reach <strong>Level ${targetLevel}</strong> (${WageData.entriesText(targetLevel)}) in this location.`;
            } else {
                const percentStr = percent.toLocaleString();
                text.innerHTML = `Need <strong>${percentStr}% hike</strong> ($${diff.toLocaleString()}) to reach <strong>Level ${targetLevel}</strong> (${WageData.entriesText(targetLevel)}) in this location.`;
            }
        }
    }

    /**
     * Initialize Salary Calculator
     */
    function initSalaryCalculator() {
        // Salary and occupation changes reach the calculator through refreshAll()
        updateSalaryGaps();
    }

    /**
     * Update salary gaps display
     */
    function updateSalaryGaps() {
        const container = document.getElementById('salary-gaps-container');
        if (!container) return;

        // Use currently highlighted area from map
        const areaCode = state.currentAreaCode || '41860'; // Default to San Francisco

        const wages = WageData.getWages(areaCode, state.occupation);

        // Update header text in the new span
        const headerLocation = document.getElementById('salary-header-county');
        if (headerLocation) {
            headerLocation.textContent = state.currentAreaName
                ? state.currentAreaName
                : `${WageData.getAreaInfo(areaCode)?.areaName || ''} (default: search or click the map to change)`;
        }

        if (!wages) {
            container.innerHTML = '<p style="text-align: center; color: #9ca3af;">Click on a county on the map to see salary gaps</p>';
            return;
        }

        const gapData = SalaryCalculator.calculateSalaryGaps(state.salary, wages);
        if (!gapData) return;

        const levelColors = ['#dc2626', '#f97316', '#facc15', '#22c55e', '#15803d'];
        const levelLabels = [1, 2, 3, 4].map(l => `Level ${l} · ${WageData.entriesText(l)}`);

        let html = yoyBannerHtml(areaCode) + '<div class="salary-gaps">';

        Object.keys(gapData.gaps).forEach((key, index) => {
            const level = index + 1;
            const gap = gapData.gaps[key];
            const thresholdKey = `l${level}`; // Use l1, l2, l3, l4 format
            const threshold = gapData.thresholds[thresholdKey];
            const isCurrent = gapData.currentLevel === level;
            const isAchieved = gapData.currentLevel >= level;

            const progress = isAchieved ? 100 : Math.min(100, (state.salary / threshold) * 100);

            html += `
                <div class="gap-card ${isCurrent ? 'current-level' : ''} ${isAchieved ? 'achieved' : ''}">
                    <div class="gap-card-header">
                        <span class="gap-card-title">${levelLabels[index]}</span>
                        <span class="gap-card-status">${isAchieved ? '✅' : '🎯'}</span>
                    </div>
                    <div class="gap-card-amount">
                        ${gap > 0 ? `+$${gap.toLocaleString()}` : 'Achieved'}
                    </div>
                    <div class="gap-card-label">
                        Threshold: $${threshold.toLocaleString()}
                    </div>
                    <div class="gap-progress">
                        <div class="gap-progress-bar" style="width: ${progress}%; background-color: ${levelColors[index]};"></div>
                    </div>
                </div>
            `;
        });

        html += '</div>';
        container.innerHTML = html;
    }

    /** Calculator banner when the 2026–27 thresholds put this salary at a different level. */
    function yoyBannerHtml(areaCode) {
        const prev = WageData.getWages(areaCode, state.occupation, WageData.PREVIOUS_YEAR);
        const cur = WageData.getWages(areaCode, state.occupation);
        if (!prev || !cur) return '';
        const before = WageData.levelFor(state.salary, prev);
        const now = WageData.levelFor(state.salary, cur);
        if (before === now) return '';
        const down = now < before;
        const newL = Math.max(1, before);
        const need = down && before >= 1 ? cur[`l${newL}`] - state.salary : 0;
        return `
            <div class="yoy-banner ${down ? 'yoy-down' : 'yoy-up'}">
                ${down ? '▼' : '▲'} At $${state.salary.toLocaleString()} you were <strong>${WageData.levelName(before)}</strong>
                in ${WageData.yearLabels[WageData.PREVIOUS_YEAR]}; the ${WageData.yearLabels[WageData.CURRENT_YEAR]}
                thresholds put you at <strong>${WageData.levelName(now)}</strong>.
                ${need > 0 ? `A raise of $${need.toLocaleString()} gets ${WageData.levelName(newL)} back.` : ''}
            </div>`;
    }

    /**
     * Initialize Multi-Location Comparison
     */
    function initMultiCompare() {
        const stateInput = document.getElementById('multi-state-input');
        const stateValue = document.getElementById('multi-state-value');
        const stateResults = document.getElementById('multi-state-results');
        const stateClearBtn = document.getElementById('multi-state-clear');

        const countyInput = document.getElementById('multi-county-input');
        const countyValue = document.getElementById('multi-county-value');
        const countyResults = document.getElementById('multi-county-results');
        const countyClearBtn = document.getElementById('multi-county-clear');

        const addBtn = document.getElementById('add-location-btn');
        const multiOccupation = document.getElementById('multi-occupation');
        const multiSalary = document.getElementById('multi-salary');

        if (!countyInput || !addBtn || !multiOccupation || !multiSalary || !stateInput) return;

        // Clear Handlers
        if (stateClearBtn) {
            stateClearBtn.addEventListener('click', () => {
                stateInput.value = '';
                stateValue.value = '';
                stateResults.style.display = 'none';

                // Reset county placeholder
                countyInput.placeholder = 'Search city or county...';
            });
        }

        if (countyClearBtn) {
            countyClearBtn.addEventListener('click', () => {
                countyInput.value = '';
                countyValue.value = '';
                countyResults.style.display = 'none';
            });
        }

        // Populate occupation dropdown
        const occupations = WageData.getOccupations();
        occupations.forEach(occ => {
            const option = new Option(occ.title, occ.code);
            multiOccupation.add(option);
        });
        multiOccupation.value = CONFIG.multiCompareOccupation;

        // Prepare State Data
        const statesList = Object.keys(state.stateCounties).sort().map(abbr => ({
            abbr: abbr,
            name: WageData.stateNames[abbr] || abbr
        }));

        // --- State Search Logic ---
        let stateDebounce;
        stateInput.addEventListener('input', (e) => {
            clearTimeout(stateDebounce);
            const query = e.target.value.trim().toLowerCase();

            // Clear selection logic
            if (query === '') {
                stateValue.value = '';
                // Optional: Clear county too? User request implies independence, but usually clearing state might affect filtering.
                // For now, let's just reset result display
                stateResults.style.display = 'none';
                return;
            }

            stateDebounce = setTimeout(() => {
                const results = statesList.filter(s =>
                    s.name.toLowerCase().includes(query) || s.abbr.toLowerCase().includes(query)
                );

                if (results.length === 0) {
                    stateResults.innerHTML = '<div class="search-result-item no-results">No states found</div>';
                } else {
                    stateResults.innerHTML = results.map(s => `
                        <div class="search-result-item" data-abbr="${s.abbr}" data-name="${s.name}">
                            <strong>${s.name}</strong> <small>(${s.abbr})</small>
                        </div>
                    `).join('');
                }
                stateResults.style.display = 'block';
            }, 100);
        });

        stateResults.addEventListener('click', (e) => {
            const item = e.target.closest('.search-result-item');
            if (!item || item.classList.contains('no-results')) return;

            const abbr = item.dataset.abbr;
            const name = item.dataset.name;

            stateInput.value = name;
            stateValue.value = abbr;
            stateResults.style.display = 'none';

            // Clear county input if state changes to encourage re-selection within context
            countyInput.value = '';
            countyValue.value = '';
            countyInput.placeholder = `Search city or county in ${abbr}...`;
        });

        // Focus show all (State)
        stateInput.addEventListener('focus', () => {
            if (stateInput.value.trim() === '') {
                stateResults.innerHTML = statesList.map(s => `
                    <div class="search-result-item" data-abbr="${s.abbr}" data-name="${s.name}">
                        <strong>${s.name}</strong> <small>(${s.abbr})</small>
                    </div>
                `).join('');
                stateResults.style.display = 'block';
            }
        });


        // --- City / County search (limited to the chosen state, if any) ---
        let pickedLabel = '';
        attachPlaceSearch(countyInput, countyResults, {
            limit: 10,
            stateFilter: () => stateValue.value || null,
            onSelect: (r) => {
                countyInput.value = placeLabel(r);
                countyValue.value = r.areaCode;
                pickedLabel = r.kind === 'city' ? placeLabel(r) : `${r.name}, ${r.state}`;
                if (stateValue.value !== r.state) {
                    const stateObj = statesList.find(s => s.abbr === r.state);
                    if (stateObj) {
                        stateInput.value = stateObj.name;
                        stateValue.value = r.state;
                    }
                }
            }
        });


        // Shared: Close on click outside
        document.addEventListener('click', (e) => {
            if (!e.target.closest('#multi-state-input') && !e.target.closest('#multi-state-results')) {
                stateResults.style.display = 'none';
            }
            if (!e.target.closest('#multi-county-input') && !e.target.closest('#multi-county-results')) {
                countyResults.style.display = 'none';
            }
        });


        // Update auto-update logic to use updateAll
        multiSalary.addEventListener('input', debounce(() => MultiCompare.updateAll(), 300));
        multiOccupation.addEventListener('change', async () => {
            const code = multiOccupation.value;
            try {
                await WageData.loadOccupation(code);
            } catch (err) {
                console.error(err);
                alert('Could not load wage data for this occupation. Please try again.');
                return;
            }
            if (multiOccupation.value === code) MultiCompare.updateAll();
        });

        // Add location button handler
        addBtn.addEventListener('click', () => {
            const selectedCode = countyValue.value;
            if (!selectedCode) {
                alert('Please select a location');
                return;
            }

            const areaInfo = WageData.getAreaInfo(selectedCode);
            const salary = parseInt(multiSalary.value) || 150000;
            const occupation = multiOccupation.value || CONFIG.multiCompareOccupation;

            if (areaInfo) {
                const success = MultiCompare.addLocation(selectedCode, areaInfo.areaName, pickedLabel || areaInfo.state, salary, occupation);
                if (success) {
                    // Reset the location field; keep the state filter for the next pick
                    countyInput.value = '';
                    countyValue.value = '';
                    pickedLabel = '';
                }
            }
        });

        // Initialize the comparison module
        MultiCompare.init();
    }

    // ---------------------------------------------------------------- shareable links
    // ?salary=150000&soc=15-1252&city=Sunnyvale, CA   (or &county=Santa Clara County, CA)
    // &area=<code> is added only for a city that spans more than one wage area.

    function readUrlState() {
        const p = new URLSearchParams(window.location.search);
        const salary = parseSalary(p.get('salary') || '');
        if (salary > 0 && salary < 10000000) state.salary = salary;
        const soc = p.get('soc');
        if (soc && WageData.occupations.some(o => o.code === soc)) state.occupation = soc;
        return { city: p.get('city'), county: p.get('county'), area: p.get('area') };
    }

    /** "Santa Clara, CA" or "Santa Clara County, CA" -> the counties.json key. */
    function resolveCountyKey(name, stateAbbr) {
        const direct = `${name}, ${stateAbbr}`;
        if (WageData.counties[direct]) return direct;
        const target = WageData.fold(name);
        const strip = n => WageData.fold(n.replace(/ (County|Parish|Borough|Census Area|Municipality|Municipio|city)$/i, ''));
        return Object.keys(WageData.counties).find(key => {
            const c = WageData.counties[key];
            return c.state === stateAbbr && (WageData.fold(c.county) === target || strip(c.county) === target);
        }) || null;
    }

    async function applyLinkedPlace(linked) {
        const searchBox = document.getElementById('county-search');
        if (linked.county) {
            const m = linked.county.match(/^(.*),\s*([A-Za-z]{2})$/);
            const key = m && resolveCountyKey(m[1].trim(), m[2].toUpperCase());
            if (!key) return;
            const c = WageData.counties[key];
            const r = { kind: 'county', name: c.county, state: c.state, areaCode: c.area, areaName: c.areaName, counties: [c.county], split: 1 };
            selectPlace(r);
            if (searchBox) searchBox.value = placeLabel(r);
        } else if (linked.city) {
            const m = linked.city.match(/^(.*),\s*([A-Za-z]{2})$/);
            if (!m) return;
            try {
                await WageData.loadCities();
            } catch (err) {
                console.error(err);
                return;
            }
            const name = m[1].trim();
            const matches = WageData.searchPlaces(name, { limit: 50, stateFilter: m[2].toUpperCase() })
                .filter(r => r.kind === 'city' && r.name === name);
            const r = matches.find(x => x.areaCode === linked.area) || matches[0];
            if (!r) return;
            selectPlace(r);
            if (searchBox) searchBox.value = placeLabel(r);
        }
    }

    function shareUrl() {
        const p = new URLSearchParams();
        p.set('salary', state.salary);
        p.set('soc', state.occupation);
        const sel = state.selection;
        if (sel) {
            if (sel.place) {
                p.set('city', `${sel.place.name}, ${sel.place.state}`);
                if (sel.place.split > 1) p.set('area', sel.areaCode);
            } else {
                const key = resolveCountyKey(sel.countyName, sel.stateAbbr);
                p.set('county', key || `${sel.countyName}, ${sel.stateAbbr}`);
            }
        }
        return `${window.location.origin}${window.location.pathname}?${p.toString()}`;
    }

    /** Keep the address bar matching the view so it can be bookmarked or shared. */
    function syncUrl() {
        if (!state.ready) return;  // don't overwrite a shared link before it has been applied
        window.history.replaceState(null, '', shareUrl());
    }

    function initShareButton() {
        const btn = document.getElementById('share-link');
        const status = document.getElementById('share-status');
        if (!btn) return;
        btn.addEventListener('click', async () => {
            const url = shareUrl();
            try {
                await navigator.clipboard.writeText(url);
                status.textContent = 'Link copied';
            } catch {
                window.prompt('Copy this link:', url);
                status.textContent = '';
            }
            clearTimeout(btn._timer);
            btn._timer = setTimeout(() => { status.textContent = ''; }, 2500);
        });
    }

    // Expose state to window for new features
    window.appState = state;

    // Initialize when DOM is ready

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }

})();

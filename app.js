const SHEET_CSV_URL = "https://docs.google.com/spreadsheets/d/e/2PACX-1vSdzKtM7BsIKzYCs9Y4UAEyCK6AiQXK4CuuWITkVQzUtdaTiO6oyA-a0TllvzKwNMnwtntM0vnNv13x/pub?output=csv";

// =========================================================================
// HELPERS
// =========================================================================
function formatMilesChains(totalMiles) {
  const value = Number(totalMiles) || 0;
  let mi = Math.floor(value);
  let ch = Math.round((value - mi) * 80);
  if (ch === 80) {
    mi += 1;
    ch = 0;
  }
  return `${mi.toLocaleString()} mi ${String(ch).padStart(2, '0')} ch`;
}

function cleanIntString(val) {
  if (val === null || val === undefined) return '';
  let s = String(val).trim();
  if (!s) return '';
  if (/^-?\d+\.0+$/.test(s)) {
    s = s.replace(/\.0+$/, '');
  }
  return s;
}

function escapeHtml(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function normalizeStationName(name) {
  return String(name ?? '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/&/g, ' and ')
    .replace(/\b(?:railway|rail)\s+station\s*$/i, '')
    .replace(/\bstation\s*$/i, '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
}

const STATION_NAME_ALIASES = new Map([
  ['loughborough', 'loughboroughleics'],
  ['newportsouthwales', 'newportswales'],
  ['heathrowcentral', 'heathrowterminals2and3'],
  ['heathrowairportterminal5', 'heathrowterminal5'],
  ['heathrowterminals2and3railstationonly', 'heathrowterminals2and3'],
  ['heathrowterminal5railstationonly', 'heathrowterminal5'],
  ['hamstead', 'hamsteadbirmingham'],
  ['witton', 'wittonwestmidlands'],
  ['lake', 'lakeisleofwight']
]);
const NON_NATIONAL_RAIL_STOPS = new Set([
  'castlesquare',
  'parkgate',
  'sheffieldcathedral'
]);
const STATION_REGIONS = [
  'North East',
  'North West',
  'Yorkshire and the Humber',
  'East Midlands',
  'West Midlands',
  'East of England',
  'London',
  'South East',
  'South West',
  'Wales',
  'Scotland'
];
const STATION_MILESTONES = [1, 10, 25, 50, 100, 250, 500, 1000, 1500, 2000, 2500];

function stationMatchKey(name) {
  const key = normalizeStationName(name);
  return STATION_NAME_ALIASES.get(key) || key;
}

function extractDate(ts) {
  if (!ts) return '';
  const s = String(ts).trim();
  // Handles ISO "2026-12-27T10:15:00" or "2026-12-27 10:15:00" or "27/12/2026"
  const isoMatch = s.match(/^(\d{4}-\d{2}-\d{2})/);
  if (isoMatch) return isoMatch[1];
  const ukMatch = s.match(/^(\d{2})\/(\d{2})\/(\d{4})/);
  if (ukMatch) return `${ukMatch[3]}-${ukMatch[2]}-${ukMatch[1]}`;
  const d = new Date(s);
  if (!Number.isNaN(d.getTime())) {
    return d.toISOString().slice(0, 10);
  }
  return s.slice(0, 10);
}

function extractTime(ts) {
  if (!ts) return '';
  const match = String(ts).trim().match(/(?:T|\s)(\d{1,2}):(\d{2})(?::(\d{2}))?/);
  return match
    ? `${String(match[1]).padStart(2, '0')}:${match[2]}:${match[3] || '00'}`
    : '';
}

function calcDelayMinutes(actualStr, planStr) {
  if (!actualStr || !planStr) return null;
  const act = new Date(String(actualStr).replace(' ', 'T'));
  const plan = new Date(String(planStr).replace(' ', 'T'));
  if (Number.isNaN(act.getTime()) || Number.isNaN(plan.getTime())) return null;
  return Math.round((act.getTime() - plan.getTime()) / 60000);
}

// =========================================================================
// APP STATE & INIT
// =========================================================================
document.addEventListener('DOMContentLoaded', () => {
  document.getElementById('copyright-year').textContent = new Date().getFullYear();
  Chart.defaults.color = '#94a3b8';
  Chart.defaults.borderColor = '#334155';
  Chart.defaults.font.family = "'Inter', system-ui, sans-serif";

  const state = {
    data: {
      summary: { unique_journeys: 0, total_miles: 0, unique_stations: 0, unique_units: 0 },
      operators: [],
      monthly: [],
      classes: [],
      units: [],
      stations: [],
      journeys: [],
      recent_journeys: [],
      station_visits: []
    },
    activePage: 'overview',
    journeyPage: 0,
    journeySortDir: 'desc',
    charts: {},
    stationReference: null,
    stationReferencePromise: null,
    stationMap: null,
    stationMarkers: null,
    stationMarkerRecords: [],
    stationMapVisibility: { visited: true, unvisited: true },
    highlightedStationCode: null,
    rsSort: { key: 'sightings', dir: 'desc' }
  };

  function destroyChart(key) {
    if (state.charts[key]) {
      state.charts[key].destroy();
      delete state.charts[key];
    }
  }

  function setStatus(mode, text) {
    const dot = document.getElementById('live-status-dot');
    const label = document.getElementById('live-status-text');
    label.textContent = text;
    if (mode === 'loading') {
      dot.className = 'w-2 h-2 rounded-full bg-[#38bdf8] animate-pulse';
    } else if (mode === 'live') {
      dot.className = 'w-2 h-2 rounded-full bg-[#22c55e]';
    } else if (mode === 'local') {
      dot.className = 'w-2 h-2 rounded-full bg-[#38bdf8]';
    } else {
      dot.className = 'w-2 h-2 rounded-full bg-rose-400';
    }
  }

  function updateLastRefreshed() {
    const refreshedAt = new Date();
    const formatted = new Intl.DateTimeFormat(undefined, {
      dateStyle: 'medium',
      timeStyle: 'short'
    }).format(refreshedAt);
    const label = document.getElementById('last-updated');
    label.textContent = `Updated ${formatted}`;
    label.title = `Data last refreshed ${formatted}`;
  }

  function showBanner(msg, type = 'info') {
    const el = document.getElementById('status-banner');
    const styles = {
      success: 'bg-emerald-950/60 border-[#22c55e]/50 text-emerald-200',
      error: 'bg-rose-950/60 border-rose-500/50 text-rose-200',
      info: 'bg-sky-950/60 border-[#38bdf8]/50 text-sky-200'
    }[type] || 'bg-[#1e293b] border-[#334155] text-[#f8fafc]';
    el.className = `rounded-xl px-4 py-3 text-sm font-medium border flex items-center justify-between gap-3 ${styles}`;
    el.innerHTML = `<span>${escapeHtml(msg)}</span><button type="button" id="dismiss-banner-btn" class="text-xs underline opacity-80 hover:opacity-100 shrink-0">Dismiss</button>`;
    el.classList.remove('hidden');
    document.getElementById('dismiss-banner-btn').addEventListener('click', () => el.classList.add('hidden'));
  }

  function hideBanner() {
    document.getElementById('status-banner').classList.add('hidden');
  }

  // =====================================================================
  // PROCESS CSV ROWS (Deduplicate journeys by uuid; all rows for RS)
  // =====================================================================
  function processCSVRows(rows) {
    const journeysMap = new Map();
    const opsMap = new Map();
    const monthlyMap = new Map();
    const stationsMap = new Map();
    const classesMap = new Map();
    const unitsMap = new Map();

    let totalMiles = 0;

    for (const row of rows) {
      const uuid = String(row.uuid || '').trim();
      const origin = String(row.origin_name || 'Unknown').trim();
      const dest = String(row.destination_name || 'Unknown').trim();
      const op = String(row.operator_name || 'Unknown').trim();
      const operatorCode = String(row.operator_code || '').trim().toUpperCase();
      const identity = String(row.identity || '—').trim();
      const miles = parseFloat(row.distance_miles) || 0;
      const unitId = cleanIntString(row.vehicle_identifier);
      const cls = unitId
        ? cleanIntString(row.vehicle_search_class) || (unitId.length >= 3 ? unitId.slice(0, 3) : 'Other')
        : '';

      const depStr = row.time_departure_act || row.time_departure_plan || '';
      const date = extractDate(depStr);
      const departure_time = extractTime(depStr);
      const arrDelay = calcDelayMinutes(row.time_arrival_act, row.time_arrival_plan);

      // 1. Deduplicated Journey Aggregation
      const jKey = uuid || `${date}|${origin}|${dest}|${identity}`;
      if (!journeysMap.has(jKey)) {
        journeysMap.set(jKey, {
          date,
          departure_time,
          origin_name: origin,
          destination_name: dest,
          operator_name: op,
          operator_code: operatorCode,
          identity,
          distance_miles: miles,
          arr_delay_min: arrDelay,
          rolling_stock: new Map()
        });

        totalMiles += miles;
        opsMap.set(op, (opsMap.get(op) || 0) + 1);

        const month = date.slice(0, 7);
        if (/^\d{4}-\d{2}$/.test(month)) {
          if (!monthlyMap.has(month)) monthlyMap.set(month, { month, journeys: 0, miles: 0 });
          const m = monthlyMap.get(month);
          m.journeys += 1;
          m.miles += miles;
        }

        if (origin) {
          if (!stationsMap.has(origin)) stationsMap.set(origin, { station: origin, departures: 0, arrivals: 0, total: 0, ops: new Set() });
          const sO = stationsMap.get(origin);
          sO.departures += 1;
          sO.total += 1;
          sO.ops.add(op);
        }
        if (dest) {
          if (!stationsMap.has(dest)) stationsMap.set(dest, { station: dest, departures: 0, arrivals: 0, total: 0, ops: new Set() });
          const sD = stationsMap.get(dest);
          sD.arrivals += 1;
          sD.total += 1;
          sD.ops.add(op);
        }
      } else if (!journeysMap.get(jKey).operator_code && operatorCode) {
        journeysMap.get(jKey).operator_code = operatorCode;
      }

      const journey = journeysMap.get(jKey);
      if (departure_time && !journey.departure_time) journey.departure_time = departure_time;
      if (unitId) journey.rolling_stock.set(unitId, cls);

      // 2. Rolling Stock Aggregation (ALL rows with non-empty vehicle_identifier)
      if (unitId) {
        if (!unitsMap.has(unitId)) {
          unitsMap.set(unitId, { unit_num: unitId, class_num: cls, sightings: 0, miles: 0, ops: new Set(), last_seen: date });
        }
        const u = unitsMap.get(unitId);
        u.sightings += 1;
        u.miles += miles;
        u.ops.add(op);
        if (date && date > u.last_seen) u.last_seen = date;

        if (!classesMap.has(cls)) {
          classesMap.set(cls, { class_num: cls, sightings: 0, units: new Set(), miles: 0, ops: new Set() });
        }
        const c = classesMap.get(cls);
        c.sightings += 1;
        c.units.add(unitId);
        c.miles += miles;
        c.ops.add(op);
      }
    }

    const journeys = Array.from(journeysMap.values())
      .map(journey => ({
        ...journey,
        rolling_stock: Array.from(journey.rolling_stock, ([unit_num, class_num]) => ({ unit_num, class_num }))
      }))
      .sort((a, b) => {
        if (a.date !== b.date) return a.date < b.date ? 1 : -1;
        return a.departure_time < b.departure_time ? 1 : a.departure_time > b.departure_time ? -1 : 0;
      });

    const stationVisits = new Map();
    for (const station of stationsMap.values()) {
      const key = stationMatchKey(station.station);
      if (!key || key === 'unknown') continue;
      if (!stationVisits.has(key)) {
        stationVisits.set(key, { key, departures: 0, arrivals: 0, total: 0, names: new Set() });
      }
      const visits = stationVisits.get(key);
      visits.departures += station.departures;
      visits.arrivals += station.arrivals;
      visits.total += station.total;
      visits.names.add(station.station);
    }

    return {
      summary: {
        unique_journeys: journeys.length,
        total_miles: totalMiles,
        unique_stations: stationsMap.size,
        unique_units: unitsMap.size
      },
      operators: Array.from(opsMap.entries())
        .map(([name, journeysCount]) => ({ name, journeys: journeysCount }))
        .sort((a, b) => b.journeys - a.journeys),
      monthly: Array.from(monthlyMap.values()).sort((a, b) => a.month.localeCompare(b.month)),
      classes: Array.from(classesMap.values())
        .map(c => ({
          class_num: c.class_num,
          sightings: c.sightings,
          unique_units: c.units.size,
          miles: c.miles,
          operators: Array.from(c.ops).sort().join(', ')
        }))
        .sort((a, b) => b.sightings - a.sightings),
      units: Array.from(unitsMap.values())
        .map(u => ({
          unit_num: u.unit_num,
          class_num: u.class_num,
          sightings: u.sightings,
          miles: u.miles,
          operators: Array.from(u.ops).sort().join(', '),
          last_seen: u.last_seen || '—'
        }))
        .sort((a, b) => b.sightings - a.sightings),
      stations: Array.from(stationsMap.values())
        .map(s => ({
          station: s.station,
          departures: s.departures,
          arrivals: s.arrivals,
          total: s.total,
          operators: Array.from(s.ops).sort().join(', ')
        }))
        .sort((a, b) => b.total - a.total),
      station_visits: Array.from(stationVisits.values(), visit => ({
        ...visit,
        names: Array.from(visit.names).sort()
      })),
      journeys,
      recent_journeys: journeys.slice(0, 5)
    };
  }

  // =====================================================================
  // FETCH LIVE GOOGLE SHEET CSV
  // =====================================================================
  function fetchLiveSheet(isManual = false) {
    const icon = document.getElementById('refresh-icon');
    icon.classList.add('animate-spin');
    setStatus('loading', 'Loading live sheet...');

    const url = `${SHEET_CSV_URL}&_t=${Date.now()}`;
    Papa.parse(url, {
      download: true,
      header: true,
      skipEmptyLines: true,
      complete: (results) => {
        icon.classList.remove('animate-spin');
        if (!results || !results.data || !results.data.length) {
          setStatus('offline', 'Offline / Fallback');
          showBanner('The live Google Sheet returned no rows.', 'error');
          return;
        }
        state.data = processCSVRows(results.data);
        updateLastRefreshed();
        setStatus('live', `Live · ${state.data.summary.unique_journeys.toLocaleString()} journeys`);
        if (isManual) {
          showBanner(`Refreshed live sheet: ${state.data.summary.unique_journeys.toLocaleString()} unique journeys loaded.`, 'success');
        } else {
          hideBanner();
        }
        renderActivePage();
      },
      error: (err) => {
        icon.classList.remove('animate-spin');
        setStatus('offline', 'Offline / Fallback');
        showBanner(`Could not fetch live Google Sheet (${err?.message || 'network or CORS error'}). Use "Refresh Data" to try again.`, 'error');
      }
    });
  }

  // =====================================================================
  // PAGE 1: OVERVIEW
  // =====================================================================
  function renderOverview() {
    const d = state.data;
    const s = d.summary;

    document.getElementById('kpi-journeys').textContent = s.unique_journeys.toLocaleString();
    document.getElementById('kpi-distance').textContent = formatMilesChains(s.total_miles);
    document.getElementById('kpi-stations').textContent = s.unique_stations.toLocaleString();
    document.getElementById('kpi-units').textContent = s.unique_units.toLocaleString();

    renderMonthlyChart();

    const topOps = d.operators.slice(0, 12);
    destroyChart('operators');
    state.charts.operators = new Chart(document.getElementById('chart-operators'), {
      type: 'bar',
      data: {
        labels: topOps.map(o => o.name),
        datasets: [{
          label: 'Journeys',
          data: topOps.map(o => o.journeys),
          backgroundColor: '#38bdf8',
          hoverBackgroundColor: '#7dd3fc',
          borderRadius: 5
        }]
      },
      options: {
        indexAxis: 'y',
        responsive: true,
        maintainAspectRatio: false,
        plugins: { legend: { display: false } },
        scales: {
          x: { beginAtZero: true, grid: { color: '#334155' }, ticks: { precision: 0 } },
          y: { grid: { display: false }, ticks: { font: { size: 11 } } }
        }
      }
    });

    renderJourneysTable();
  }

  function renderMonthlyChart() {
    const now = new Date();
    const monthValues = [];
    for (let i = 11; i >= 0; i -= 1) {
      const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
      monthValues.push(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`);
    }
    const monthMap = new Map(state.data.monthly.map(m => [m.month, m]));
    const chartRows = monthValues.map(month => {
      const data = monthMap.get(month);
      return data ? data : { month, journeys: 0, miles: 0 };
    });

    destroyChart('monthly');
    state.charts.monthly = new Chart(document.getElementById('chart-monthly'), {
      type: 'bar',
      data: {
        labels: chartRows.map(m => m.month),
        datasets: [
          {
            type: 'bar',
            label: 'Journeys',
            data: chartRows.map(m => m.journeys),
            yAxisID: 'yJourneys',
            backgroundColor: 'rgba(56, 189, 248, 0.85)',
            borderRadius: 4
          },
          {
            type: 'line',
            label: 'Miles travelled',
            data: chartRows.map(m => +m.miles.toFixed(1)),
            yAxisID: 'yMiles',
            borderColor: '#22c55e',
            backgroundColor: '#22c55e',
            pointBackgroundColor: '#22c55e',
            pointBorderColor: '#f8fafc',
            pointBorderWidth: 1,
            pointRadius: 3,
            pointHoverRadius: 5,
            borderWidth: 2,
            tension: 0.25
          }
        ]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: {
          legend: { display: true, position: 'top' },
          tooltip: {
            callbacks: {
              label(context) {
                const value = context.parsed.y;
                if (context.dataset.yAxisID === 'yMiles') {
                  return ` Miles: ${value.toLocaleString(undefined, { maximumFractionDigits: 1 })} mi`;
                }
                return ` Journeys: ${value.toLocaleString()}`;
              }
            }
          }
        },
        scales: {
          x: { grid: { display: false }, ticks: { maxRotation: 45, font: { size: 10 } } },
          yJourneys: {
            type: 'linear',
            position: 'left',
            beginAtZero: true,
            grid: { color: '#334155' },
            title: { display: true, text: 'Journeys', color: '#38bdf8' },
            ticks: { precision: 0, color: '#38bdf8' }
          },
          yMiles: {
            type: 'linear',
            position: 'right',
            beginAtZero: true,
            grid: { drawOnChartArea: false },
            title: { display: true, text: 'Miles travelled', color: '#22c55e' },
            ticks: { color: '#22c55e' }
          }
        }
      }
    });
  }

  function renderJourneysTable() {
    const rows = state.data.recent_journeys;
    document.getElementById('ov-table-count').textContent = 'Most Recent 5 Trips';
    const tbody = document.getElementById('journeys-tbody');
    if (!rows.length) {
      tbody.innerHTML = '<tr><td colspan="7" class="py-8 text-center text-slate-400">No journeys to display.</td></tr>';
      return;
    }

    tbody.innerHTML = rows.map(journey => journeyRowMarkup(journey, true)).join('');
  }

  function matchesJourney(journey, query) {
    if (!query) return true;
    const values = [
      journey.date,
      journey.origin_name,
      journey.destination_name,
      journey.operator_name,
      journey.identity,
      ...(journey.rolling_stock || []).flatMap(unit => [unit.unit_num, unit.class_num])
    ];
    return values.some(value => String(value || '').toLowerCase().includes(query));
  }

  function journeyRowMarkup(journey, includeRollingStock = false) {
    let badge = '<span class="text-slate-500 text-xs">—</span>';
    if (journey.arr_delay_min !== null && journey.arr_delay_min !== undefined) {
      const delay = journey.arr_delay_min;
      if (delay < 0) {
        badge = `<span class="inline-flex px-2 py-0.5 rounded-full text-xs font-semibold bg-blue-500/15 text-blue-300 border border-blue-500/30">${delay} min</span>`;
      } else if (delay === 0) {
        badge = '<span class="inline-flex px-2 py-0.5 rounded-full text-xs font-semibold bg-[#22c55e]/15 text-[#22c55e] border border-[#22c55e]/30">On time</span>';
      } else if (delay < 5) {
        badge = `<span class="inline-flex px-2 py-0.5 rounded-full text-xs font-semibold bg-yellow-500/15 text-yellow-300 border border-yellow-500/30">+${delay} min</span>`;
      } else if (delay <= 15) {
        badge = `<span class="inline-flex px-2 py-0.5 rounded-full text-xs font-semibold bg-orange-500/15 text-orange-300 border border-orange-500/30">+${delay} min</span>`;
      } else {
        badge = `<span class="inline-flex px-2 py-0.5 rounded-full text-xs font-semibold bg-rose-500/15 text-rose-300 border border-rose-500/30">+${delay} min</span>`;
      }
    }
    const rollingStock = includeRollingStock
      ? `<td class="py-3 px-4 min-w-56"><div class="flex flex-wrap gap-1.5">${journey.rolling_stock.length
        ? journey.rolling_stock.map(unit => `<span class="inline-flex px-2 py-0.5 rounded bg-[#0f172a] border border-[#334155] text-xs text-slate-200 whitespace-nowrap">${escapeHtml(unit.unit_num)}</span>`).join('')
        : '<span class="text-slate-500">—</span>'}</div></td>`
      : '';

    return `
      <tr class="hover:bg-[#334155]/30 transition">
        <td class="py-3 px-4 tabular-nums whitespace-nowrap text-slate-300">
          <span>${escapeHtml(journey.date || '—')}</span>
          <span class="block text-xs text-slate-500">${escapeHtml(journey.departure_time ? journey.departure_time.slice(0, 5) : '—')}</span>
        </td>
        <td class="py-3 px-4 font-medium text-[#f8fafc]">${escapeHtml(journey.origin_name)} <span class="text-slate-500 mx-1">→</span> ${escapeHtml(journey.destination_name)}</td>
        <td class="py-3 px-4 text-slate-300 whitespace-nowrap">${escapeHtml(journey.operator_name)}</td>
        <td class="py-3 px-4"><span class="px-2 py-0.5 rounded bg-[#0f172a] border border-[#334155] text-[#38bdf8] font-mono text-xs">${escapeHtml(journey.identity || '—')}</span></td>
        <td class="py-3 px-4 text-right tabular-nums whitespace-nowrap text-slate-200">${formatMilesChains(journey.distance_miles)}</td>
        <td class="py-3 px-4 text-right whitespace-nowrap">${badge}</td>
        ${rollingStock}
      </tr>
    `;
  }

  function renderAllJourneys() {
    const query = document.getElementById('all-journeys-search').value.trim().toLowerCase();
    const operatorSelect = document.getElementById('all-journeys-operator');
    const selectedOperator = operatorSelect.value;
    const operatorCodes = new Map();
    state.data.journeys.forEach(journey => {
      if (!journey.operator_name || !journey.operator_code) return;
      if (!operatorCodes.has(journey.operator_name)) operatorCodes.set(journey.operator_name, new Set());
      operatorCodes.get(journey.operator_name).add(journey.operator_code);
    });
    const operators = Array.from(new Set(state.data.journeys.map(journey => journey.operator_name)))
      .filter(Boolean)
      .sort((a, b) => a.localeCompare(b));
    operatorSelect.innerHTML = '<option value="">All operators</option>' +
      operators.map(operator => {
        const codes = operatorCodes.get(operator);
        const code = codes?.size === 1 ? ` (${Array.from(codes)[0]})` : '';
        return `<option value="${escapeHtml(operator)}">${escapeHtml(`${operator}${code}`)}</option>`;
      }).join('');
    operatorSelect.value = operators.includes(selectedOperator) ? selectedOperator : '';

    const dateFrom = document.getElementById('all-journeys-date-from').value;
    const dateTo = document.getElementById('all-journeys-date-to').value;
    const hasDateRange = Boolean(dateFrom || dateTo);
    const filtered = state.data.journeys
      .filter(journey =>
        matchesJourney(journey, query) &&
        (!operatorSelect.value || journey.operator_name === operatorSelect.value) &&
        (!hasDateRange || (journey.date &&
          (!dateFrom || journey.date >= dateFrom) &&
          (!dateTo || journey.date <= dateTo)))
      )
      .sort((a, b) => {
        if (!a.date || !b.date) {
          if (!a.date && b.date) return 1;
          if (a.date && !b.date) return -1;
        }
        const dateOrder = (a.date || '').localeCompare(b.date || '');
        if (dateOrder) return state.journeySortDir === 'asc' ? dateOrder : -dateOrder;

        if (!a.departure_time || !b.departure_time) {
          if (!a.departure_time && b.departure_time) return 1;
          if (a.departure_time && !b.departure_time) return -1;
        }
        const timeOrder = (a.departure_time || '').localeCompare(b.departure_time || '');
        return state.journeySortDir === 'asc' ? timeOrder : -timeOrder;
      });
    const pageSize = 50;
    const pageCount = Math.max(1, Math.ceil(filtered.length / pageSize));
    state.journeyPage = Math.min(state.journeyPage, pageCount - 1);

    const sortButton = document.getElementById('all-journeys-date-sort');
    const sortArrow = state.journeySortDir === 'desc' ? '↓' : '↑';
    sortButton.textContent = `Date / Time ${sortArrow}`;
    sortButton.setAttribute(
      'aria-label',
      state.journeySortDir === 'desc' ? 'Sort oldest to newest' : 'Sort newest to oldest'
    );
    document.getElementById('all-journeys-date-header').setAttribute(
      'aria-sort',
      state.journeySortDir === 'desc' ? 'descending' : 'ascending'
    );

    const start = state.journeyPage * pageSize;
    const pageRows = filtered.slice(start, start + pageSize);
    const countText = filtered.length
      ? `Showing ${start + 1}–${Math.min(start + pageSize, filtered.length)} of ${filtered.length} journeys`
      : 'No journeys match these filters';
    document.getElementById('all-journeys-count').textContent = countText;
    document.getElementById('all-journeys-page').textContent = `Page ${state.journeyPage + 1} of ${pageCount}`;
    document.getElementById('all-journeys-prev').disabled = state.journeyPage === 0;
    document.getElementById('all-journeys-next').disabled = state.journeyPage >= pageCount - 1;

    const tbody = document.getElementById('all-journeys-tbody');
    tbody.innerHTML = pageRows.length
      ? pageRows.map(journey => journeyRowMarkup(journey, true)).join('')
      : '<tr><td colspan="7" class="py-8 text-center text-slate-400">No journeys match these filters.</td></tr>';
  }

  // =====================================================================
  // PAGE 2: ROLLING STOCK
  // =====================================================================
  function renderRollingStock() {
    const d = state.data;
    const top15 = d.classes.slice(0, 15);

    destroyChart('classes');
    state.charts.classes = new Chart(document.getElementById('chart-classes'), {
      type: 'bar',
      data: {
        labels: top15.map(c => `Class ${c.class_num}`),
        datasets: [{
          label: 'Sightings',
          data: top15.map(c => c.sightings),
          backgroundColor: '#38bdf8',
          hoverBackgroundColor: '#7dd3fc',
          borderRadius: 5
        }]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: { legend: { display: false } },
        scales: {
          x: { grid: { display: false }, ticks: { maxRotation: 45, font: { size: 11 } } },
          y: { beginAtZero: true, grid: { color: '#334155' } }
        }
      }
    });

    const select = document.getElementById('rs-class-filter');
    const prev = select.value;
    const classNums = d.classes.map(c => c.class_num).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
    select.innerHTML = '<option value="">All Classes</option>' + classNums.map(c => `<option value="${escapeHtml(c)}">Class ${escapeHtml(c)}</option>`).join('');
    if (classNums.includes(prev)) select.value = prev;

    renderRollingStockTables();
  }

  function renderRollingStockTables() {
    const clsFilter = document.getElementById('rs-class-filter').value;
    const q = document.getElementById('rs-unit-search').value.trim().toLowerCase();

    // Classes table
    const filteredClasses = state.data.classes.filter(c => {
      if (clsFilter && c.class_num !== clsFilter) return false;
      if (!q) return true;
      return c.class_num.toLowerCase().includes(q) || c.operators.toLowerCase().includes(q);
    });
    document.getElementById('rs-classes-count').textContent = `${filteredClasses.length} classes`;
    const cBody = document.getElementById('rs-classes-tbody');
    cBody.innerHTML = filteredClasses.length
      ? filteredClasses.map(c => `
        <tr class="hover:bg-[#334155]/30 transition">
          <td class="py-3 px-4 font-bold text-[#f8fafc]">Class ${escapeHtml(c.class_num)}</td>
          <td class="py-3 px-4 text-right tabular-nums text-[#38bdf8] font-semibold">${c.sightings.toLocaleString()}</td>
          <td class="py-3 px-4 text-right tabular-nums text-[#22c55e] font-semibold">${c.unique_units.toLocaleString()}</td>
          <td class="py-3 px-4 text-right tabular-nums whitespace-nowrap text-slate-200">${formatMilesChains(c.miles)}</td>
          <td class="py-3 px-4 text-xs text-slate-400">${escapeHtml(c.operators)}</td>
        </tr>
      `).join('')
      : '<tr><td colspan="5" class="py-6 text-center text-slate-400">No matching classes.</td></tr>';

    // Individual units table
    const { key, dir } = state.rsSort;
    const mult = dir === 'asc' ? 1 : -1;
    const filteredUnits = state.data.units.filter(u => {
      if (clsFilter && u.class_num !== clsFilter) return false;
      if (!q) return true;
      return u.unit_num.toLowerCase().includes(q) || u.class_num.toLowerCase().includes(q) || u.operators.toLowerCase().includes(q);
    }).sort((a, b) => {
      if (typeof a[key] === 'number') return (a[key] - b[key]) * mult;
      return String(a[key]).localeCompare(String(b[key]), undefined, { numeric: true }) * mult;
    });

    document.getElementById('rs-units-count').textContent = `Showing ${filteredUnits.length} of ${state.data.units.length} units`;
    const uBody = document.getElementById('rs-units-tbody');
    uBody.innerHTML = filteredUnits.length
      ? filteredUnits.map(u => `
        <tr class="hover:bg-[#334155]/30 transition">
          <td class="py-3 px-4 font-mono font-bold text-[#f8fafc]">${escapeHtml(u.unit_num)}</td>
          <td class="py-3 px-4"><span class="px-2 py-0.5 rounded bg-[#0f172a] border border-[#334155] text-slate-200 text-xs font-semibold">Class ${escapeHtml(u.class_num)}</span></td>
          <td class="py-3 px-4 text-right tabular-nums text-[#38bdf8] font-semibold">${u.sightings}</td>
          <td class="py-3 px-4 text-right tabular-nums whitespace-nowrap text-slate-200">${formatMilesChains(u.miles)}</td>
          <td class="py-3 px-4 text-xs text-slate-400">${escapeHtml(u.operators)}</td>
          <td class="py-3 px-4 text-right tabular-nums text-xs text-slate-400 whitespace-nowrap">${escapeHtml(u.last_seen)}</td>
        </tr>
      `).join('')
      : '<tr><td colspan="6" class="py-8 text-center text-slate-400">No matching rolling stock units.</td></tr>';
  }

  // =====================================================================
  // PAGE 3: VISITED STATIONS
  // =====================================================================
  function renderStations() {
    const top15 = state.data.stations.slice(0, 15);
    destroyChart('stations');
    state.charts.stations = new Chart(document.getElementById('chart-stations'), {
      type: 'bar',
      data: {
        labels: top15.map(s => s.station),
        datasets: [
          { label: 'Visits', data: top15.map(s => s.total), backgroundColor: '#22c55e', borderRadius: 3 }
        ]
      },
      options: {
        indexAxis: 'y',
        responsive: true,
        maintainAspectRatio: false,
        plugins: { legend: { position: 'top' } },
        scales: {
          x: { beginAtZero: true, grid: { color: '#334155' } },
          y: { grid: { display: false }, ticks: { font: { size: 11 } } }
        }
      }
    });

    renderStationMap();
  }

  function parseStationCsv(text) {
    const rows = [];
    let row = [];
    let field = '';
    let quoted = false;
    const source = text.replace(/^\uFEFF/, '');

    for (let index = 0; index < source.length; index += 1) {
      const character = source[index];
      if (quoted) {
        if (character === '"' && source[index + 1] === '"') {
          field += '"';
          index += 1;
        } else if (character === '"') {
          quoted = false;
        } else {
          field += character;
        }
      } else if (character === '"' && field === '') {
        quoted = true;
      } else if (character === ',') {
        row.push(field);
        field = '';
      } else if (character === '\n' || character === '\r') {
        if (character === '\r' && source[index + 1] === '\n') index += 1;
        row.push(field);
        if (row.some(value => value.trim() !== '')) rows.push(row);
        row = [];
        field = '';
      } else {
        field += character;
      }
    }
    if (quoted) throw new Error('The station CSV contains an unclosed quoted field.');
    if (field !== '' || row.length) {
      row.push(field);
      if (row.some(value => value.trim() !== '')) rows.push(row);
    }

    if (rows.length < 2) throw new Error('The station CSV has no station rows.');
    const headers = rows[0].map(value => value.trim().toLowerCase());
    const columns = ['name', 'code', 'latitude', 'longitude', 'region'].map(header => headers.indexOf(header));
    if (columns.some(column => column < 0)) {
      throw new Error('The station CSV must have name, code, latitude, longitude, and region columns.');
    }

    const seenCodes = new Set();
    return rows.slice(1).map((values, index) => {
      const name = (values[columns[0]] || '').trim();
      const code = (values[columns[1]] || '').trim().toUpperCase();
      const latitudeValue = (values[columns[2]] || '').trim();
      const longitudeValue = (values[columns[3]] || '').trim();
      const region = (values[columns[4]] || '').trim();
      if (!name || !code) throw new Error(`Station CSV row ${index + 2} is missing a name or code.`);
      if (seenCodes.has(code)) throw new Error(`Station CSV contains duplicate code ${code}.`);
      seenCodes.add(code);
      if (!STATION_REGIONS.includes(region)) {
        throw new Error(`Station CSV row ${index + 2} has a missing or invalid region.`);
      }

      const hasLatitude = latitudeValue !== '';
      const hasLongitude = longitudeValue !== '';
      if (hasLatitude !== hasLongitude) {
        throw new Error(`Station CSV row ${index + 2} must provide both coordinates or leave both blank.`);
      }
      const lat = hasLatitude ? Number(latitudeValue) : null;
      const lon = hasLongitude ? Number(longitudeValue) : null;
      if (hasLatitude && (!Number.isFinite(lat) || lat < -90 || lat > 90 ||
        !Number.isFinite(lon) || lon < -180 || lon > 180)) {
        throw new Error(`Station CSV row ${index + 2} has invalid coordinates.`);
      }
      return { id: code, code, name, lat, lon, region };
    });
  }

  function loadStationReference() {
    if (!state.stationReferencePromise) {
      const stationCsvUrl = new URL('./data/national-rail-stations.csv', window.location.href);
      stationCsvUrl.searchParams.set('updated', Date.now().toString());
      state.stationReferencePromise = fetch(stationCsvUrl, { cache: 'no-store' })
        .then(response => {
          if (!response.ok) throw new Error(`Station reference request failed (HTTP ${response.status})`);
          return response.text();
        })
        .then(parseStationCsv)
        .then(stations => {
          state.stationReference = stations;
          return stations;
        })
        .catch(error => {
          state.stationReferencePromise = null;
          throw error;
        });
    }
    return state.stationReferencePromise;
  }

  function renderStationProgress(stations, visitsByName) {
    const visited = station => visitsByName.has(stationMatchKey(station.name));
    const visitedCount = stations.filter(visited).length;
    const nationalPercent = stations.length ? (visitedCount / stations.length) * 100 : 0;
    document.getElementById('st-national-count').textContent =
      `${visitedCount.toLocaleString()} of ${stations.length.toLocaleString()} stations`;
    document.getElementById('st-national-percent').textContent = `${nationalPercent.toFixed(1)}%`;
    const nationalBar = document.getElementById('st-national-bar');
    nationalBar.style.width = `${nationalPercent}%`;
    nationalBar.parentElement.setAttribute('aria-valuenow', String(Math.round(nationalPercent)));

    const regionCounts = new Map(STATION_REGIONS.map(region => [region, { total: 0, visited: 0 }]));
    for (const station of stations) {
      const counts = regionCounts.get(station.region);
      if (!counts) throw new Error(`Station ${station.code} has an invalid region.`);
      counts.total += 1;
      if (visited(station)) counts.visited += 1;
    }

    const regionContainer = document.getElementById('st-region-progress');
    const cardTemplate = document.getElementById('st-region-progress-template');
    const regionCards = document.createDocumentFragment();
    for (const region of STATION_REGIONS) {
      const { total, visited: regionVisited } = regionCounts.get(region);
      const percent = total ? (regionVisited / total) * 100 : 0;
      const card = cardTemplate.content.firstElementChild.cloneNode(true);
      card.querySelector('[data-region-name]').textContent = region;
      card.querySelector('[data-region-count]').textContent =
        `${regionVisited.toLocaleString()} of ${total.toLocaleString()} stations`;
      card.querySelector('[data-region-percent]').textContent = `${percent.toFixed(1)}%`;
      const track = card.querySelector('[data-region-track]');
      track.setAttribute('aria-label', `${region} stations visited`);
      track.setAttribute('aria-valuenow', percent.toFixed(1));
      track.setAttribute('aria-valuetext', `${regionVisited} of ${total} stations visited`);
      card.querySelector('[data-region-bar]').style.width = `${percent}%`;
      regionCards.append(card);
    }
    regionContainer.replaceChildren(regionCards);

    const stationByKey = new Map(stations.map(station => [stationMatchKey(station.name), station]));
    const firstVisits = new Map();
    const chronologicalJourneys = [...state.data.journeys].sort((a, b) => {
      if (a.date !== b.date) {
        if (!a.date) return 1;
        if (!b.date) return -1;
        return a.date.localeCompare(b.date);
      }
      return String(a.departure_time || '').localeCompare(String(b.departure_time || ''));
    });
    for (const journey of chronologicalJourneys) {
      for (const name of [journey.origin_name, journey.destination_name]) {
        const station = stationByKey.get(stationMatchKey(name));
        if (station && visited(station) && !firstVisits.has(station.code)) {
          firstVisits.set(station.code, { station, date: journey.date });
        }
      }
    }
    const visitedStations = Array.from(firstVisits.values());

    const ordinal = number => {
      const lastTwoDigits = number % 100;
      if (lastTwoDigits >= 11 && lastTwoDigits <= 13) return `${number}th`;
      return `${number}${{ 1: 'st', 2: 'nd', 3: 'rd' }[number % 10] || 'th'}`;
    };
    const milestoneContainer = document.getElementById('st-station-milestones');
    const milestoneTemplate = document.getElementById('st-station-milestone-template');
    const milestoneCards = document.createDocumentFragment();
    for (const milestone of STATION_MILESTONES) {
      const card = milestoneTemplate.content.firstElementChild.cloneNode(true);
      card.querySelector('[data-milestone-number]').textContent = `${ordinal(milestone)} station`;
      const firstVisit = visitedStations[milestone - 1];
      if (firstVisit) {
        card.querySelector('[data-milestone-station]').textContent =
          `${firstVisit.station.name} (${firstVisit.station.code})`;
        const parsedDate = firstVisit.date ? new Date(`${firstVisit.date}T00:00:00`) : null;
        const date = parsedDate && !Number.isNaN(parsedDate.getTime())
          ? new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' }).format(parsedDate)
          : firstVisit.date || 'Date not recorded';
        card.querySelector('[data-milestone-date]').textContent = `Visited ${date}`;
      } else {
        card.querySelector('[data-milestone-station]').textContent = 'Not reached yet';
        const remaining = Math.max(0, milestone - firstVisits.size);
        card.querySelector('[data-milestone-date]').textContent =
          `${remaining.toLocaleString()} more ${remaining === 1 ? 'station' : 'stations'} to go`;
      }
      milestoneCards.append(card);
    }
    milestoneContainer.replaceChildren(milestoneCards);
  }

  function updateStationMapVisibility() {
    for (const record of state.stationMarkerRecords) {
      const visible = record.visited
        ? state.stationMapVisibility.visited
        : state.stationMapVisibility.unvisited;
      const highlighted = record.station.code === state.highlightedStationCode;
      record.marker.setStyle({
        radius: highlighted ? 10 : 5.5,
        color: highlighted ? '#facc15' : '#0f172a',
        weight: highlighted ? 4 : 1.25,
        fillColor: highlighted ? '#facc15' : record.visited ? '#22c55e' : '#ef4444',
        fillOpacity: visible ? (highlighted ? 0.98 : 0.95) : 0,
        opacity: visible ? 1 : 0
      });
    }
    for (const category of ['visited', 'unvisited']) {
      const button = document.getElementById(`st-map-toggle-${category}`);
      const visible = state.stationMapVisibility[category];
      button.setAttribute('aria-pressed', String(visible));
      button.classList.toggle('opacity-40', !visible);
      button.classList.toggle('line-through', !visible);
    }
  }

  function stationSearchMatches(query) {
    const nameQuery = normalizeStationName(query);
    const codeQuery = query.trim().toUpperCase();
    return (state.stationReference || []).filter(station =>
      stationMatchKey(station.name).includes(nameQuery) || station.code.toUpperCase().includes(codeQuery)
    );
  }

  function renderStationSearchResults(query) {
    const results = document.getElementById('st-map-search-results');
    const feedback = document.getElementById('st-map-search-status');
    const trimmedQuery = query.trim();
    if (!state.stationReference) {
      feedback.textContent = 'Station list is still loading.';
      return [];
    }
    if (!trimmedQuery) {
      results.innerHTML = '';
      results.classList.add('hidden');
      feedback.textContent = '';
      state.highlightedStationCode = null;
      updateStationMapVisibility();
      return [];
    }

    const matches = stationSearchMatches(trimmedQuery);
    results.innerHTML = matches.slice(0, 8).map(station => {
      const visit = state.data.station_visits.find(item => item.key === stationMatchKey(station.name));
      const detail = station.lat === null ? 'Not mapped' : visit ? 'Visited' : 'Not visited';
      return `<button type="button" data-station-code="${escapeHtml(station.code)}" class="w-full px-3 py-2 text-left text-sm hover:bg-slate-700/70 focus-visible:outline-none focus-visible:bg-slate-700/70 border-b border-[#334155] last:border-b-0">
        <span class="font-semibold text-[#f8fafc]">${escapeHtml(station.name)}</span>
        <span class="ml-2 text-xs text-slate-400">${escapeHtml(station.code)} · ${detail}</span>
      </button>`;
    }).join('');
    results.classList.toggle('hidden', matches.length === 0);
    feedback.textContent = matches.length
      ? `${matches.length} ${matches.length === 1 ? 'station' : 'stations'} found${matches.length > 8 ? ' (showing the first 8)' : ''}. Select a result to zoom to it.`
      : 'No station matches that name or code.';
    return matches;
  }

  function resetStationMapView() {
    state.highlightedStationCode = null;
    document.getElementById('st-map-search').value = '';
    const resultPanel = document.getElementById('st-map-search-results');
    resultPanel.innerHTML = '';
    resultPanel.classList.add('hidden');
    document.getElementById('st-map-search-status').textContent = '';
    updateStationMapVisibility();

    const bounds = state.stationMarkerRecords.map(({ station }) => [station.lat, station.lon]);
    if (state.stationMap && bounds.length) {
      state.stationMap.fitBounds(bounds, { padding: [20, 20], maxZoom: 6 });
      state.stationMap.invalidateSize();
    }
  }

  function focusStationOnMap(station) {
    const feedback = document.getElementById('st-map-search-status');
    const resultPanel = document.getElementById('st-map-search-results');
    resultPanel.classList.add('hidden');
    if (station.lat === null) {
      state.highlightedStationCode = null;
      updateStationMapVisibility();
      feedback.textContent = `${station.name} (${station.code}) has no coordinates, so it is counted but cannot be shown on the map.`;
      return;
    }

    const record = state.stationMarkerRecords.find(item => item.station.code === station.code);
    if (!record) {
      feedback.textContent = `${station.name} could not be located on the map.`;
      return;
    }
    if (!state.stationMap) {
      feedback.textContent = 'The map is unavailable right now, so this station cannot be shown.';
      return;
    }
    const category = record.visited ? 'visited' : 'unvisited';
    if (!state.stationMapVisibility[category]) {
      state.stationMapVisibility[category] = true;
    }
    state.highlightedStationCode = station.code;
    updateStationMapVisibility();
    state.stationMap.flyTo([station.lat, station.lon], Math.max(state.stationMap.getZoom(), 12), { duration: 0.5 });
    record.marker.openPopup();
    feedback.textContent = `Showing ${station.name} (${station.code}) on the map.`;
  }

  function renderStationMap() {
    const status = document.getElementById('st-map-status');
    status.textContent = 'Loading station map…';
    loadStationReference().then(stations => {
      const visitsByName = new Map(state.data.station_visits.map(visit => [visit.key, visit]));
      renderStationProgress(stations, visitsByName);
      if (!window.L) throw new Error('The map library did not load. Check your connection and refresh the page.');
      const shouldFitBounds = !state.stationMap;
      if (!state.stationMap) {
        state.stationMap = L.map('stations-map', {
          scrollWheelZoom: false,
          zoomControl: true
        });
        L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
          maxZoom: 19,
          attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
        }).addTo(state.stationMap);
        state.stationMarkers = L.layerGroup().addTo(state.stationMap);
      }

      state.stationMarkers.clearLayers();
      state.stationMarkerRecords = [];
      state.highlightedStationCode = null;
      const bounds = [];
      const unlocatedCount = stations.filter(station => station.lat === null).length;
      for (const station of stations) {
        if (station.lat === null) continue;
        const visits = visitsByName.get(stationMatchKey(station.name));
        const marker = L.circleMarker([station.lat, station.lon], {
          radius: 5.5,
          color: '#0f172a',
          weight: 1.25,
          fillColor: visits ? '#22c55e' : '#ef4444',
          fillOpacity: 0.95
        });
        marker.bindPopup(`
          <div class="min-w-36">
            <strong class="text-sm">${escapeHtml(station.name)}</strong>
            <p class="mt-1 text-xs text-slate-400">${escapeHtml(station.code)}</p>
            <p class="mt-2 text-xs font-semibold ${visits ? 'text-emerald-400' : 'text-rose-400'}">${visits ? `${visits.total.toLocaleString()} ${visits.total === 1 ? 'visit' : 'visits'}` : 'Not yet visited'}</p>
          </div>
        `);
        marker.addTo(state.stationMarkers);
        state.stationMarkerRecords.push({ station, marker, visited: Boolean(visits) });
        bounds.push([station.lat, station.lon]);
      }

      updateStationMapVisibility();
      const matchedNames = new Set(stations.map(station => stationMatchKey(station.name)));
      const outOfScope = state.data.station_visits.filter(visit =>
        visit.names.some(name => NON_NATIONAL_RAIL_STOPS.has(normalizeStationName(name)))
      );
      const unmatched = state.data.station_visits.filter(visit =>
        !matchedNames.has(visit.key) &&
        !visit.names.every(name => NON_NATIONAL_RAIL_STOPS.has(normalizeStationName(name)))
      );
      const unmatchedPanel = document.getElementById('st-unmatched-panel');
      unmatchedPanel.classList.toggle('hidden', unmatched.length === 0);
      document.getElementById('st-unmatched-summary').textContent =
        `Show ${unmatched.length} unmatched RailMiles station names`;
      document.getElementById('st-unmatched-names').innerHTML = unmatched
        .map(visit => `<li>${visit.names.map(escapeHtml).join(' / ')}</li>`)
        .join('');
      const outOfScopePanel = document.getElementById('st-out-of-scope-panel');
      outOfScopePanel.classList.toggle('hidden', outOfScope.length === 0);
      document.getElementById('st-out-of-scope-summary').textContent =
        `Show ${outOfScope.length} RailMiles stops outside the National Rail total`;
      document.getElementById('st-out-of-scope-names').innerHTML = outOfScope
        .flatMap(visit => visit.names)
        .filter(name => NON_NATIONAL_RAIL_STOPS.has(normalizeStationName(name)))
        .map(name => `<li>${escapeHtml(name)} (Sheffield Supertram)</li>`)
        .join('');
      status.textContent = `${stations.length.toLocaleString()} National Rail stations · ${unlocatedCount} without coordinates (not mapped) · ${unmatched.length ? `${unmatched.length} RailMiles station names not matched` : 'All National Rail station names matched'}`;
      if (shouldFitBounds && bounds.length && state.activePage === 'stations') {
        state.stationMap.fitBounds(bounds, { padding: [20, 20], maxZoom: 6 });
      }
      state.stationMap.invalidateSize();
    }).catch(error => {
      status.textContent = `Station map unavailable: ${error.message}`;
      console.error('Could not render the National Rail station map:', error);
    });
  }

  // =====================================================================
  // NAVIGATION & EVENTS
  // =====================================================================
  function renderActivePage() {
    if (state.activePage === 'overview') renderOverview();
    else if (state.activePage === 'journeys') renderAllJourneys();
    else if (state.activePage === 'rolling-stock') renderRollingStock();
    else if (state.activePage === 'stations') renderStations();
  }

  function switchPage(page) {
    state.activePage = page;
    document.querySelectorAll('.page-section').forEach(sec => {
      sec.classList.toggle('hidden', sec.id !== `page-${page}`);
    });
    document.querySelectorAll('.nav-tab').forEach(btn => {
      const active = btn.dataset.page === page;
      btn.className = active
        ? 'nav-tab flex-1 sm:flex-initial px-4 py-1.5 rounded-lg text-xs sm:text-sm font-semibold transition bg-[#38bdf8] text-[#0f172a] shadow-sm'
        : 'nav-tab flex-1 sm:flex-initial px-4 py-1.5 rounded-lg text-xs sm:text-sm font-semibold transition text-slate-300 hover:text-white hover:bg-[#334155]/60';
    });
    renderActivePage();
  }

  document.querySelectorAll('.nav-tab').forEach(btn => btn.addEventListener('click', () => switchPage(btn.dataset.page)));
  document.querySelectorAll('.kpi-link').forEach(btn => btn.addEventListener('click', () => switchPage(btn.dataset.kpiPage)));
  document.getElementById('refresh-data-btn').addEventListener('click', () => fetchLiveSheet(true));

  document.getElementById('all-journeys-search').addEventListener('input', () => {
    state.journeyPage = 0;
    renderAllJourneys();
  });
  document.getElementById('all-journeys-operator').addEventListener('change', () => {
    state.journeyPage = 0;
    renderAllJourneys();
  });
  document.getElementById('all-journeys-date-from').addEventListener('change', () => {
    state.journeyPage = 0;
    renderAllJourneys();
  });
  document.getElementById('all-journeys-date-to').addEventListener('change', () => {
    state.journeyPage = 0;
    renderAllJourneys();
  });
  document.getElementById('all-journeys-date-sort').addEventListener('click', () => {
    state.journeySortDir = state.journeySortDir === 'desc' ? 'asc' : 'desc';
    state.journeyPage = 0;
    renderAllJourneys();
  });
  document.getElementById('all-journeys-prev').addEventListener('click', () => {
    if (state.journeyPage > 0) {
      state.journeyPage -= 1;
      renderAllJourneys();
    }
  });
  document.getElementById('all-journeys-next').addEventListener('click', () => {
    if (!document.getElementById('all-journeys-next').disabled) {
      state.journeyPage += 1;
      renderAllJourneys();
    }
  });
  document.getElementById('rs-class-filter').addEventListener('change', renderRollingStockTables);
  document.getElementById('rs-unit-search').addEventListener('input', renderRollingStockTables);
  const stationMapSearch = document.getElementById('st-map-search');
  const stationMapSearchResults = document.getElementById('st-map-search-results');
  document.getElementById('st-map-search-form').addEventListener('submit', event => {
    event.preventDefault();
    const query = stationMapSearch.value.trim();
    const matches = renderStationSearchResults(query);
    if (!matches.length) return;
    const normalizedQuery = normalizeStationName(query);
    const exactMatches = matches.filter(station =>
      station.code.toUpperCase() === query.toUpperCase() ||
      stationMatchKey(station.name) === normalizedQuery
    );
    const station = exactMatches.length === 1 ? exactMatches[0] : matches.length === 1 ? matches[0] : null;
    if (station) {
      focusStationOnMap(station);
    } else {
      document.getElementById('st-map-search-status').textContent =
        `${matches.length} stations match. Select the station you want from the results.`;
      stationMapSearchResults.classList.remove('hidden');
    }
  });
  document.getElementById('st-map-reset-view').addEventListener('click', resetStationMapView);
  stationMapSearch.addEventListener('input', () => {
    state.highlightedStationCode = null;
    updateStationMapVisibility();
    renderStationSearchResults(stationMapSearch.value);
  });
  stationMapSearchResults.addEventListener('click', event => {
    const result = event.target.closest('[data-station-code]');
    if (!result) return;
    const station = state.stationReference.find(item => item.code === result.dataset.stationCode);
    if (station) focusStationOnMap(station);
  });
  document.getElementById('st-map-toggle-visited').addEventListener('click', () => {
    state.stationMapVisibility.visited = !state.stationMapVisibility.visited;
    updateStationMapVisibility();
  });
  document.getElementById('st-map-toggle-unvisited').addEventListener('click', () => {
    state.stationMapVisibility.unvisited = !state.stationMapVisibility.unvisited;
    updateStationMapVisibility();
  });

  document.querySelectorAll('.rs-sort-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      const key = btn.dataset.sort;
      state.rsSort.dir = (state.rsSort.key === key && state.rsSort.dir === 'desc') ? 'asc' : 'desc';
      state.rsSort.key = key;
      document.querySelectorAll('.rs-sort-btn').forEach(b => {
        b.className = 'rs-sort-btn hover:text-white';
        b.textContent = b.textContent.replace(/ [↑↓]$/, '');
      });
      btn.className = 'rs-sort-btn text-[#38bdf8]';
      btn.textContent = `${btn.textContent} ${state.rsSort.dir === 'desc' ? '↓' : '↑'}`;
      renderRollingStockTables();
    });
  });

  // Boot: fetch live Google Sheet immediately
  fetchLiveSheet(false);
});

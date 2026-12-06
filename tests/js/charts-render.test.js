/* global HTMLCanvasElement, HTMLAnchorElement */
/**
 * Behavioural tests for the render / fetch / capture paths of charts.mjs.
 * Chart.js is stubbed: we capture the config handed to `new Chart(...)` and
 * the plugins passed to `Chart.register`, then exercise them directly.
 */
let charts, appState;
const registered = [];

function setupDom(extra = '') {
  document.documentElement.removeAttribute('data-theme');
  document.body.innerHTML = `
    <main></main>
    <button id="showChartsBtn"></button><button id="closeChartsBtn"></button>
    <section id="chartsSection" hidden>
      <div class="chart-tabs">
        ${['height', 'weight', 'bmi', 'ofc'].map((t) =>
          `<button class="chart-tab" id="chartTab-${t}" data-chart="${t}">${t}</button>`).join('')}
      </div>
      <div id="ageRangeSelector"></div>
      <div id="chartLoading" hidden></div>
      <div id="chartDescription"></div>
      <div id="growthChartPanel"><div class="chart-container"><canvas id="growthChart"></canvas></div></div>
    </section>${extra}`;
}

const centileData = [
  { centile: 50, sds: 0, data: [{ x: 0, y: 50 }, { x: 1, y: 75 }, { x: 5, y: 110 }, { x: 19, y: 170 }] },
];
const okResponse = (centiles = centileData) => ({ ok: true, json: async () => ({ success: true, centiles }) });
const lastConfig = () => window.Chart.mock.calls[window.Chart.mock.calls.length - 1][1];
const datasetsByLabel = (label) => lastConfig().data.datasets.filter((d) => d.label === label);
const flush = async () => { for (let i = 0; i < 8; i++) await Promise.resolve(); };

beforeAll(async () => {
  charts = await import('../../static/charts.mjs');
  ({ appState } = await import('../../static/state.mjs'));
});

beforeEach(() => {
  setupDom();
  charts.__chartTestHooks.resetChartRequestStateForTest();
  appState.currentChart = null;
  appState.lastPayload = { sex: 'male', reference: 'uk-who' };
  appState.lastResults = { age_years: 5, height: { value: 110, centile: 50, sds: 0 } };
  window.Chart = jest.fn(() => ({ destroy: jest.fn() }));
  window.Chart.register = jest.fn((p) => registered.push(p));
  global.fetch = jest.fn().mockResolvedValue(okResponse());
  HTMLCanvasElement.prototype.getContext = jest.fn(() => ({
    scale: jest.fn(), drawImage: jest.fn(), save: jest.fn(), restore: jest.fn(),
    fillRect: jest.fn(), fillText: jest.fn(),
  }));
  HTMLCanvasElement.prototype.toDataURL = jest.fn(() => 'data:image/png;base64,AAA');
  jest.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  jest.restoreAllMocks();
  appState.lastResults = null;
  appState.lastPayload = null;
  delete window.Chart;
  delete global.fetch;
});

async function render(chartType = 'height') {
  charts.switchChartType(chartType);
  await flush();
}

describe('plugin registration', () => {
  test('both plugins register once Chart.js is present', async () => {
    await render();
    const all = registered.map((p) => p.id);
    expect(all).toEqual(expect.arrayContaining(['centileLabels', 'customCanvasBackground']));
  });

  test('centile label plugin labels only labelled datasets, and only 0.4/50/99.6 on narrow charts', async () => {
    await render();
    const plugin = registered.find((p) => p.id === 'centileLabels');
    const fillText = jest.fn();
    const ctx = { save: jest.fn(), restore: jest.fn(), fillText };
    const mk = (width) => ({
      width, ctx,
      data: { datasets: [
        { centileLabel: '50' }, { centileLabel: '25' }, { type: 'scatter', centileLabel: '9' }, {},
      ] },
      getDatasetMeta: () => ({ visible: true, data: [{ x: 10, y: 20 }] }),
    });
    plugin.afterDatasetsDraw(mk(800));
    expect(fillText.mock.calls.map((c) => c[0])).toEqual(['50', '25']);
    fillText.mockClear();
    plugin.afterDatasetsDraw(mk(400));
    expect(fillText.mock.calls.map((c) => c[0])).toEqual(['50']);
  });

  test('background plugin paints only when a colour is configured', async () => {
    await render();
    const plugin = registered.find((p) => p.id === 'customCanvasBackground');
    const ctx = { save: jest.fn(), restore: jest.fn(), fillRect: jest.fn() };
    plugin.beforeDraw({ ctx, width: 10, height: 5, config: { options: { plugins: { customCanvasBackground: { color: '#fff' } } } } });
    expect(ctx.fillRect).toHaveBeenCalledWith(0, 0, 10, 5);
    ctx.fillRect.mockClear();
    plugin.beforeDraw({ ctx, width: 10, height: 5, config: { options: { plugins: {} } } });
    expect(ctx.fillRect).not.toHaveBeenCalled();
  });
});

describe('fetch, cache and error paths', () => {
  test('POSTs reference, method and sex, then serves the second request from cache', async () => {
    await render('height');
    expect(global.fetch).toHaveBeenCalledTimes(1);
    const [url, opts] = global.fetch.mock.calls[0];
    expect(url).toBe('/chart-data');
    expect(JSON.parse(opts.body)).toEqual({ reference: 'uk-who', measurement_method: 'height', sex: 'male' });
    await render('height');
    expect(global.fetch).toHaveBeenCalledTimes(1);
    expect(document.getElementById('chartLoading').hidden).toBe(true);
    await render('weight');
    expect(global.fetch).toHaveBeenCalledTimes(2);
  });

  test('server error shows "Chart not available" and clears the old chart', async () => {
    await render('height');
    const destroy = appState.currentChart.destroy;
    global.fetch.mockResolvedValue({ ok: false, json: async () => ({ error: 'nope' }) });
    await render('weight');
    const msg = document.getElementById('chartUnavailable');
    expect(msg.hidden).toBe(false);
    expect(msg.textContent).toMatch(/Chart not available/);
    expect(document.querySelector('.chart-container').hidden).toBe(true);
    expect(destroy).toHaveBeenCalled();
    expect(appState.currentChart).toBeNull();
    expect(document.getElementById('chartLoading').hidden).toBe(true);
  });

  test('error body without message and malformed success payload both fail cleanly', async () => {
    global.fetch.mockResolvedValue({ ok: false, json: async () => ({}) });
    await render('height');
    expect(console.error).toHaveBeenCalledWith('Chart render failed:', expect.objectContaining({ message: 'Failed to fetch chart data.' }));
    charts.__chartTestHooks.resetChartRequestStateForTest();
    global.fetch.mockResolvedValue({ ok: true, json: async () => ({ success: true }) });
    await render('height');
    expect(console.error).toHaveBeenCalledWith('Chart render failed:', expect.objectContaining({ message: 'Unexpected response from /chart-data.' }));
  });

  test('the message is hidden again after a later successful render', async () => {
    global.fetch.mockRejectedValueOnce(new Error('offline'));
    await render('height');
    expect(document.getElementById('chartUnavailable').hidden).toBe(false);
    await render('weight');
    expect(document.getElementById('chartUnavailable').hidden).toBe(true);
    expect(document.querySelector('.chart-container').hidden).toBe(false);
  });

  test('missing Chart.js is reported as unavailable rather than thrown', async () => {
    delete window.Chart;
    await render('height');
    expect(document.getElementById('chartUnavailable').hidden).toBe(false);
  });

  test('a stale failure from a superseded request is ignored', async () => {
    let rejectFirst;
    global.fetch = jest.fn()
      .mockReturnValueOnce(new Promise((_, rej) => { rejectFirst = rej; }))
      .mockResolvedValueOnce(okResponse());
    const first = charts.loadAndRenderChart();
    await render('weight');
    rejectFirst(new Error('late'));
    await first;
    expect(document.getElementById('chartUnavailable')).toBeNull();
    expect(appState.currentChart).not.toBeNull();
  });
});

describe('what gets plotted', () => {
  test('term child: one filled current-measurement dot, no correction arrow', async () => {
    await render('height');
    const cur = datasetsByLabel('Current measurement');
    expect(cur).toHaveLength(1);
    expect(cur[0].data).toEqual([{ x: 5, y: 110 }]);
    expect(datasetsByLabel('Gestation correction')).toHaveLength(0);
  });

  test('preterm child: plotted at chronological age with an arrow to corrected age', async () => {
    appState.lastResults = {
      age_years: 1.0, corrected_age_years: 0.75, gestation_correction_applied: true,
      height: { value: 75, centile: 9, sds: -1.3 },
    };
    await render('height');
    const arrow = datasetsByLabel('Gestation correction')[0];
    expect(arrow.data).toEqual([{ x: 1.0, y: 75 }, { x: 0.75, y: 75 }]);
    expect(datasetsByLabel('Current measurement')[0].data).toEqual([{ x: 1.0, y: 75 }]);
  });

  test('correction flag without a corrected age falls back to the plain dot', async () => {
    appState.lastResults = { age_years: 1, gestation_correction_applied: true, height: { value: 75 } };
    await render('height');
    expect(datasetsByLabel('Gestation correction')).toHaveLength(0);
  });

  test('negative corrected age widens the x axis so it is not clipped', async () => {
    appState.lastResults = {
      age_years: 0.02, corrected_age_years: -0.123, gestation_correction_applied: true,
      height: { value: 40, centile: 50, sds: 0 },
    };
    await render('height');
    expect(lastConfig().options.scales.x.min).toBe(-0.15);
  });

  test('no measurement for this chart type: no current point and no description', async () => {
    await render('weight');
    expect(datasetsByLabel('Current measurement')).toHaveLength(0);
    expect(document.getElementById('chartDescription').textContent).toBe('');
  });

  test('missing age_years suppresses the point instead of plotting x=undefined', async () => {
    appState.lastResults = { height: { value: 110 } };
    await render('height');
    expect(datasetsByLabel('Current measurement')).toHaveLength(0);
  });

  test('previous measurements: uncorrected as one dot series, corrected each with arrow and open circle', async () => {
    appState.lastResults = {
      age_years: 5, height: { value: 110, centile: 50, sds: 0 },
      previous_measurements: [
        { age: 3, height: { value: 95, centile: 25, sds: -0.67 } },
        { age: 2, corrected_age: 1.8, height: { value: 85, centile: 10, sds: -1.28 } },
        { age: 4, weight: { value: 16 } },
      ],
    };
    await render('height');
    const prev = datasetsByLabel('Previous measurements');
    expect(prev).toHaveLength(2);
    expect(prev[0].data).toEqual([expect.objectContaining({ x: 3, y: 95 })]);
    expect(prev[1].data).toEqual([{ x: 2, y: 85 }]);
    const arrow = datasetsByLabel('Gestation correction (previous)')[0];
    expect(arrow.data).toEqual([{ x: 2, y: 85 }, { x: 1.8, y: 85 }]);
    expect(arrow.prevCentile).toBe(10);
    expect(arrow.prevSds).toBe(-1.28);
  });

  test('bone age is plotted only on the height chart and only inside the window', async () => {
    appState.lastResults = {
      age_years: 5, height: { value: 110 }, weight: { value: 18 },
      bone_age_height: { within_window: true, bone_age: 6, height: 110, centile: 60, sds: 0.25 },
    };
    await render('height');
    expect(datasetsByLabel('Bone age')[0].data).toEqual([{ x: 6, y: 110 }]);
    await render('weight');
    expect(datasetsByLabel('Bone age')).toHaveLength(0);

    appState.lastResults.bone_age_height.within_window = false;
    await render('height');
    expect(datasetsByLabel('Bone age')).toHaveLength(0);
  });

  test('centile data is clipped to the selected age range', async () => {
    await render('height');
    const xs = lastConfig().data.datasets[0].data.map((p) => p.x);
    expect(Math.max(...xs)).toBeLessThanOrEqual(18);
    expect(xs).not.toContain(19);
  });

  test('screen-reader description reports value, age, centile and signed SDS', async () => {
    appState.lastResults = { age_years: 5, height: { value: 110, centile: 36.04, sds: -0.36 } };
    await render('height');
    expect(document.getElementById('chartDescription').textContent)
      .toBe('Height chart. Current measurement: 110 cm at age 5.00 years. Centile: 36.0%, SDS: -0.36');
    appState.lastResults = { age_years: 5, height: { value: 110, centile: null, sds: 1.2 } };
    await render('height');
    expect(document.getElementById('chartDescription').textContent).toMatch(/Centile: N\/A, SDS: \+1\.20/);
  });

  test('selecting an age range radio re-renders with that range', async () => {
    await render('height');
    const before = window.Chart.mock.calls.length;
    const radios = document.querySelectorAll('#ageRangeSelector input[type="radio"]');
    radios[0].checked = true;
    radios[0].dispatchEvent(new Event('change'));
    await flush();
    expect(window.Chart.mock.calls.length).toBe(before + 1);
    expect(lastConfig().options.scales.x.max).toBe(2);
  });
});

describe('MPH annotations', () => {
  const mph = { mid_parental_height: 178.5, target_range_lower: 170, target_range_upper: 187 };
  const withMph = () => {
    appState.lastResults = { age_years: 5, height: { value: 110 }, mid_parental_height: mph };
  };
  const annotations = () => (lastConfig().options.plugins.annotation || {}).annotations;

  test('height chart to adulthood draws MPH line, label and target range at the right edge', async () => {
    withMph();
    await render('height');
    const a = annotations();
    expect(a.mphLine.yMin).toBe(178.5);
    expect(a.mphLine.label.content).toBe('MPH: 178.5 cm');
    expect(a.mphRange.yMin).toBe(170);
    expect(a.mphRange.yMax).toBe(187);
    expect(a.mphLine.xMax).toBe(lastConfig().options.scales.x.max);
    expect(a.mphLine.xMin).toBeLessThan(a.mphLine.xMax);
  });

  test('dark theme uses the lighter MPH label colour', async () => {
    withMph();
    document.documentElement.setAttribute('data-theme', 'dark');
    await render('height');
    expect(annotations().mphLine.label.color).toBe('#c9bce6');
  });

  test('not drawn for other charts, short ranges, or without MPH', async () => {
    withMph();
    await render('weight');
    expect(annotations()).toBeUndefined();
    await render('height');
    document.querySelectorAll('#ageRangeSelector input')[0].dispatchEvent(new Event('change'));
    await flush();
    expect(annotations()).toBeUndefined(); // 0-2 years: max < 18
    appState.lastResults = { age_years: 5, height: { value: 110 } };
    await render('height');
    expect(annotations()).toBeUndefined();
  });
});

describe('tooltips', () => {
  async function callbacks(chartType = 'height') {
    await render(chartType);
    return lastConfig().options.plugins.tooltip;
  }

  test('filter admits scatter points and correction arrow tips only', async () => {
    const { filter } = await callbacks();
    expect(filter({ dataset: { type: 'scatter' }, dataIndex: 0 })).toBe(true);
    expect(filter({ dataset: { type: 'line', label: 'Gestation correction' }, dataIndex: 1 })).toBe(true);
    expect(filter({ dataset: { type: 'line', label: 'Gestation correction' }, dataIndex: 0 })).toBe(false);
    expect(filter({ dataset: { label: 'Centile 50' }, dataIndex: 1 })).toBe(false);
    expect(filter({ dataset: {}, dataIndex: 0 })).toBe(false);
  });

  test('current measurement tooltip formats age, centile and SDS', async () => {
    appState.lastResults = { age_years: 5, height: { value: 110, centile: 36.04, sds: -0.36 } };
    const t = await callbacks();
    expect(t.callbacks.title()).toBe('');
    const lines = t.callbacks.label({ raw: { x: 5, y: 110 }, dataset: { label: 'Current measurement' } });
    expect(lines[0]).toBe('Age: 5.00 years');
    expect(lines[1]).toBe('Height: 110 cm');
    expect(lines[2]).toMatch(/^Centile: /);
    expect(lines[3]).toMatch(/^SDS: /);
    expect(lines[3]).toContain('0.36');
  });

  test('correction arrow tip shows corrected and chronological age with corrected centile', async () => {
    appState.lastResults = {
      age_years: 1, corrected_age_years: 0.75, gestation_correction_applied: true,
      height: { value: 75, centile: 9, sds: -1.34 },
    };
    const t = await callbacks();
    const ds = { label: 'Gestation correction', data: [{ x: 1, y: 75 }, { x: 0.75, y: 75 }] };
    const lines = t.callbacks.label({ raw: ds.data[1], dataset: ds });
    expect(lines.slice(0, 3)).toEqual(['Corrected age: 0.75 years', 'Chronological age: 1.00 years', 'Height: 75 cm']);
    expect(lines.some((l) => l.startsWith('Centile (corrected)'))).toBe(true);
    expect(lines.some((l) => l.startsWith('SDS (corrected)'))).toBe(true);
  });

  test('previous correction arrow uses its own centile/SDS, and omits them when absent', async () => {
    appState.lastResults = { age_years: 5, height: { value: 110, centile: 50, sds: 0 } };
    const t = await callbacks();
    const ds = {
      label: 'Gestation correction (previous)', prevCentile: 10, prevSds: -1.28,
      data: [{ x: 2, y: 85 }, { x: 1.8, y: 85 }],
    };
    const lines = t.callbacks.label({ raw: ds.data[1], dataset: ds });
    expect(lines.find((l) => l.startsWith('SDS'))).toContain('1.28');
    const bare = t.callbacks.label({ raw: ds.data[1], dataset: { ...ds, prevCentile: null, prevSds: undefined } });
    expect(bare).toHaveLength(3);
  });

  test('bone age tooltip, with and without bone age data', async () => {
    appState.lastResults = {
      age_years: 5, height: { value: 110 },
      bone_age_height: { within_window: true, bone_age: 6, height: 110, centile: 60, sds: 0.25 },
    };
    const t = await callbacks();
    const ctx = { raw: { x: 6, y: 110 }, dataset: { label: 'Bone age' } };
    const lines = t.callbacks.label(ctx);
    expect(lines[0]).toBe('Bone Age: 6.0 years');
    expect(lines[1]).toBe('Height: 110 cm');
    delete appState.lastResults.bone_age_height;
    expect(t.callbacks.label(ctx).slice(2)).toEqual(['Centile: N/A', 'SDS: N/A']);
  });

  test('previous measurement tooltip shows age and value only', async () => {
    const t = await callbacks();
    expect(t.callbacks.label({ raw: { x: 3, y: 95 }, dataset: { label: 'Previous measurements' } }))
      .toEqual(['Age: 3.00 years', 'Height: 95 cm']);
  });

  test('tooltip is blank when results were cleared mid-hover', async () => {
    const t = await callbacks();
    appState.lastResults = null;
    expect(t.callbacks.label({ raw: { x: 1, y: 1 }, dataset: { label: 'Current measurement' } })).toBe('');
  });
});

describe('chart image capture for the PDF', () => {
  test('captures all four chart types as PNG data URLs in light mode and restores the theme', async () => {
    document.documentElement.setAttribute('data-theme', 'dark');
    const themes = [];
    window.Chart.mockImplementation(() => {
      themes.push(document.documentElement.getAttribute('data-theme'));
      return { destroy: jest.fn() };
    });
    const images = await charts.captureChartImages();
    expect(Object.keys(images).sort()).toEqual(['bmi', 'height', 'ofc', 'weight']);
    expect(images.height).toMatch(/^data:image\/png/);
    expect(themes.slice(0, 4).every((t) => t === 'light')).toBe(true);
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
    expect(global.fetch.mock.calls.slice(0, 4).map((c) => JSON.parse(c[1].body).measurement_method))
      .toEqual(['height', 'weight', 'bmi', 'ofc']);
  });

  test('a chart that fails to fetch is skipped, not fatal', async () => {
    global.fetch.mockImplementation((url, opts) =>
      JSON.parse(opts.body).measurement_method === 'bmi'
        ? Promise.resolve({ ok: false, json: async () => ({ error: 'x' }) })
        : Promise.resolve(okResponse()));
    const images = await charts.captureChartImages();
    expect(Object.keys(images).sort()).toEqual(['height', 'ofc', 'weight']);
  });

  test('hidden charts section is shown during capture then re-hidden afterwards', async () => {
    const section = document.getElementById('chartsSection');
    expect(section.hidden).toBe(true);
    let hiddenDuring;
    HTMLCanvasElement.prototype.toDataURL = jest.fn(() => { hiddenDuring = section.hidden; return 'data:image/png;base64,A'; });
    await charts.captureChartImages();
    expect(hiddenDuring).toBe(false);
    expect(section.hidden).toBe(true);
  });

  test('no chart is built on the re-hidden section after capture', async () => {
    HTMLCanvasElement.prototype.toDataURL = jest.fn(() => 'data:image/png;base64,A');
    await charts.captureChartImages();
    const built = window.Chart.mock.calls.length;
    await flush();
    expect(window.Chart.mock.calls.length).toBe(built);
    expect(appState.currentChart).toBeNull();
  });

  test("the user's chart tab and age range are restored after capture", async () => {
    document.getElementById('chartsSection').hidden = false;
    await render('weight');
    const radios = document.querySelectorAll('#ageRangeSelector input[type="radio"]');
    radios[0].checked = true;
    radios[0].dispatchEvent(new Event('change'));
    await flush();
    await charts.captureChartImages();
    await flush();
    expect(document.getElementById('chartTab-weight').classList.contains('active')).toBe(true);
    expect(document.querySelector('#ageRangeSelector input:checked').value).toBe('0');
  });
});

describe('downloadChart', () => {
  test('does nothing without a rendered chart', () => {
    const click = jest.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    charts.downloadChart();
    expect(click).not.toHaveBeenCalled();
  });

  test("exports a dated PNG in light mode and restores the user's theme even on failure", async () => {
    document.getElementById('chartsSection').hidden = false;
    await render('height');
    document.documentElement.setAttribute('data-theme', 'dark');
    const click = jest.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    let link;
    const orig = document.createElement.bind(document);
    jest.spyOn(document, 'createElement').mockImplementation((tag) => {
      const el = orig(tag);
      if (tag === 'a') link = el;
      return el;
    });
    charts.downloadChart();
    expect(click).toHaveBeenCalledTimes(1);
    expect(link.download).toMatch(/^growth-chart-height-\d{4}-\d{2}-\d{2}\.png$/);
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark');

    HTMLCanvasElement.prototype.toDataURL = jest.fn(() => { throw new Error('tainted'); });
    expect(() => charts.downloadChart()).toThrow('tainted');
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
  });

  test('removes the theme attribute again when none was set', async () => {
    await render('height');
    jest.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    charts.downloadChart();
    expect(document.documentElement.hasAttribute('data-theme')).toBe(false);
  });
});

describe('show / close charts and init wiring', () => {
  test('showCharts reveals the section and renders; closeCharts hides and destroys', async () => {
    document.getElementById('chartsSection').scrollIntoView = jest.fn();
    charts.initCharts();
    document.getElementById('showChartsBtn').click();
    await flush();
    expect(document.getElementById('chartsSection').hidden).toBe(false);
    expect(document.getElementById('showChartsBtn').hidden).toBe(true);
    expect(appState.currentChart).not.toBeNull();
    document.getElementById('closeChartsBtn').click();
    expect(document.getElementById('chartsSection').hidden).toBe(true);
    expect(document.getElementById('showChartsBtn').hidden).toBe(false);
    expect(appState.currentChart).toBeNull();
  });

  test('clicking a tab switches chart type; End/ArrowLeft/Home keys move between tabs', async () => {
    charts.initCharts();
    document.getElementById('chartTab-bmi').click();
    await flush();
    expect(document.getElementById('chartTab-bmi').getAttribute('aria-selected')).toBe('true');
    const key = (id, k) => document.getElementById(id).dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true }));
    key('chartTab-bmi', 'End');
    expect(document.getElementById('chartTab-ofc').getAttribute('aria-selected')).toBe('true');
    key('chartTab-ofc', 'ArrowLeft');
    expect(document.getElementById('chartTab-bmi').getAttribute('aria-selected')).toBe('true');
    key('chartTab-bmi', 'Home');
    expect(document.getElementById('chartTab-height').getAttribute('aria-selected')).toBe('true');
    await flush();
  });
});

describe('default age range choice', () => {
  const checkedLabel = (type, age, extra = {}) => {
    appState.lastResults = { age_years: age, ...extra };
    charts.__chartTestHooks.renderAgeRangeSelectorForTest(type);
    return document.querySelector('#ageRangeSelector input:checked').getAttribute('aria-label');
  };
  test.each([
    ['height', 1, {}, '0-2 years'],
    ['height', 3, {}, '0-4 years'],
    ['height', 8, {}, '0-18 years'],
    ['height', 8, { mid_parental_height: { mid_parental_height: 170 } }, '2-18 years'],
    ['weight', 1, {}, '0-2 years'],
    ['weight', 3, {}, '0-4 years'],
    ['weight', 9, {}, '0-18 years'],
    ['bmi', 3, {}, '0-4 years'],
    ['bmi', 7, {}, '2-18 years'],
    ['bmi', 12, {}, '0-18 years'],
    ['ofc', 1, {}, '0-2 years'],
    ['ofc', 5, {}, '0-18 years'],
  ])('%s at %s years', (type, age, extra, expected) => {
    setupDom();
    expect(checkedLabel(type, age, extra)).toBe(expected);
  });
});

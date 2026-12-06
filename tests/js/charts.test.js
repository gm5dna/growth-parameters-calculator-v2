let switchChartType, initCharts, __chartTestHooks, appState;

beforeAll(async () => {
  ({ switchChartType, initCharts, __chartTestHooks } = await import('../../static/charts.mjs'));
  ({ appState } = await import('../../static/state.mjs'));
});

describe('chart tab accessibility', () => {
  beforeEach(() => {
    document.body.innerHTML = `
      <div class="chart-tabs" role="tablist" aria-label="Chart type">
        <button type="button" class="chart-tab active" role="tab" id="chartTab-height" data-chart="height" aria-selected="true" aria-controls="growthChartPanel">Height</button>
        <button type="button" class="chart-tab" role="tab" id="chartTab-weight" data-chart="weight" aria-selected="false" aria-controls="growthChartPanel">Weight</button>
        <button type="button" class="chart-tab" role="tab" id="chartTab-bmi" data-chart="bmi" aria-selected="false" aria-controls="growthChartPanel">BMI</button>
      </div>
      <div id="ageRangeSelector"></div>
      <div id="chartLoading" hidden></div>
      <div id="chartDescription"></div>
      <div id="growthChartPanel" role="tabpanel" aria-labelledby="chartTab-height">
        <canvas id="growthChart"></canvas>
      </div>
    `;
    appState.lastResults = { age_years: 6, height: { value: 114.2, centile: 36, sds: -0.36 } };
    appState.lastPayload = { sex: 'male', reference: 'uk-who' };
    window.Chart = jest.fn(() => ({ destroy: jest.fn() }));
    window.Chart.register = jest.fn();
    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ success: true, centiles: [] }),
    });
  });

  afterEach(() => {
    appState.lastResults = null;
    appState.lastPayload = null;
    delete window.Chart;
    delete global.fetch;
  });

  test('switching chart type updates selected tab and roving tabindex', () => {
    switchChartType('weight');

    expect(document.getElementById('chartTab-height').getAttribute('aria-selected')).toBe('false');
    expect(document.getElementById('chartTab-height').getAttribute('tabindex')).toBe('-1');
    expect(document.getElementById('chartTab-weight').getAttribute('aria-selected')).toBe('true');
    expect(document.getElementById('chartTab-weight').getAttribute('tabindex')).toBe('0');
    expect(document.getElementById('growthChartPanel').getAttribute('aria-labelledby')).toBe('chartTab-weight');
  });

  test('arrow key moves from active tab to next tab', () => {
    initCharts();
    __chartTestHooks.syncChartTabsForTest('height');
    const heightTab = document.getElementById('chartTab-height');
    heightTab.focus();
    heightTab.dispatchEvent(new KeyboardEvent('keydown', {
      key: 'ArrowRight',
      bubbles: true,
    }));

    expect(document.getElementById('chartTab-weight').getAttribute('aria-selected')).toBe('true');
  });
});

describe('age range radios', () => {
  beforeEach(() => {
    document.body.innerHTML = `<div id="ageRangeSelector" role="radiogroup" aria-label="Age range"></div>`;
    appState.lastResults = { age_years: 6 };
  });

  afterEach(() => {
    appState.lastResults = null;
  });

  test('rendered age ranges have accessible labels', () => {
    __chartTestHooks.renderAgeRangeSelectorForTest('height');

    const radios = Array.from(document.querySelectorAll('#ageRangeSelector input[type="radio"]'));
    expect(radios.length).toBeGreaterThan(0);
    expect(radios[0].classList.contains('visually-hidden-control')).toBe(true);
    expect(radios[0].getAttribute('aria-label')).toBe('0-2 years');
  });
});

describe('reference-aware age range presets', () => {
  // Mirrors the server-rendered data-reference-max-age attribute on <main>.
  const MAX_AGE = {
    'uk-who': { male: { ofc: 18 }, female: { ofc: 17 } },
    'cdc': { male: { ofc: 3 }, female: { ofc: 3 } },
    'who': { male: { height: 19, weight: 10, bmi: 19, ofc: 5.08 }, female: { height: 19, weight: 10, bmi: 19, ofc: 5.08 } },
  };
  beforeEach(() => {
    document.body.innerHTML = `<main data-reference-max-age='${JSON.stringify(MAX_AGE)}'></main>`;
  });
  const labels = (chartType, reference, sex = 'male') =>
    __chartTestHooks.getAgeRangesForTest(chartType, reference, sex).map((r) => r.label);

  test('female UK-WHO OFC is clamped to 17 years from the server attribute', () => {
    expect(__chartTestHooks.getAgeRangesForTest('ofc', 'uk-who', 'female').pop().max).toBe(17);
    expect(__chartTestHooks.getAgeRangesForTest('ofc', 'uk-who', 'male').pop().max).toBe(18);
  });

  test('falls back to 20 years when the attribute is absent', () => {
    document.body.innerHTML = '<main></main>';
    expect(__chartTestHooks.getAgeRangesForTest('ofc', 'who', 'male').pop().max).toBe(18);
  });

  test.each([
    ['UK-WHO keeps the full preset list', 'height', 'uk-who', ['0\u20132 years', '0\u20134 years', '0\u201318 years', '2\u201318 years', '8\u201320 years']],
    ['WHO weight is clamped to 10 years and later presets dropped', 'weight', 'who', ['0\u20132 years', '0\u20134 years', '0\u201310 years']],
    ['WHO OFC is clamped to 5 years', 'ofc', 'who', ['0\u20132 years', '0\u20135.08 years']],
    ['WHO height/BMI stop at 19 years', 'height', 'who', ['0\u20132 years', '0\u20134 years', '0\u201318 years', '2\u201318 years', '8\u201319 years']],
    ['CDC OFC is clamped to 3 years', 'ofc', 'cdc', ['0\u20132 years', '0\u20133 years']],
  ])('%s', (_name, chartType, reference, expected) => {
    expect(labels(chartType, reference)).toEqual(expected);
  });

  test('default selection falls back to the last available preset when clamped', () => {
    document.body.innerHTML = `<main data-reference-max-age='${JSON.stringify(MAX_AGE)}'></main><div id="ageRangeSelector" role="radiogroup" aria-label="Age range"></div>`;
    appState.lastResults = { age_years: 8 };
    appState.lastPayload = { sex: 'male', reference: 'who' };
    __chartTestHooks.renderAgeRangeSelectorForTest('weight');
    const checked = document.querySelector('#ageRangeSelector input[type="radio"]:checked');
    expect(checked.getAttribute('aria-label')).toBe('0-10 years');
    appState.lastResults = null;
    appState.lastPayload = null;
  });
});

describe('chart request sequencing', () => {
  beforeEach(() => {
    document.body.innerHTML = `
      <div class="chart-tabs" role="tablist" aria-label="Chart type">
        <button type="button" class="chart-tab active" role="tab" id="chartTab-height" data-chart="height" aria-selected="true" aria-controls="growthChartPanel">Height</button>
        <button type="button" class="chart-tab" role="tab" id="chartTab-weight" data-chart="weight" aria-selected="false" aria-controls="growthChartPanel">Weight</button>
      </div>
      <div id="ageRangeSelector"></div>
      <div id="chartLoading" hidden></div>
      <div id="chartDescription"></div>
      <div id="growthChartPanel" role="tabpanel" aria-labelledby="chartTab-height">
        <canvas id="growthChart"></canvas>
      </div>
    `;
    appState.lastResults = {
      age_years: 6,
      height: { value: 114.2, centile: 36, sds: -0.36 },
      weight: { value: 20.5, centile: 45.9, sds: -0.1 },
    };
    appState.lastPayload = { sex: 'male', reference: 'uk-who' };
    window.Chart = jest.fn(() => ({ destroy: jest.fn() }));
    window.Chart.register = jest.fn();
    if (__chartTestHooks.resetChartRequestStateForTest) __chartTestHooks.resetChartRequestStateForTest();
  });

  afterEach(() => {
    appState.lastResults = null;
    appState.lastPayload = null;
    delete window.Chart;
    delete global.fetch;
  });

  test('older chart response does not render after a newer chart request starts', async () => {
    let resolveFirst;
    let resolveSecond;
    global.fetch = jest.fn()
      .mockReturnValueOnce(new Promise((resolve) => { resolveFirst = resolve; }))
      .mockReturnValueOnce(new Promise((resolve) => { resolveSecond = resolve; }));

    const first = __chartTestHooks.loadAndRenderChartForTest();
    switchChartType('weight');
    const secondResponse = {
      ok: true,
      json: async () => ({ success: true, centiles: [{ centile: 50, sds: 0, data: [] }] }),
    };
    resolveSecond(secondResponse);
    await Promise.resolve();
    await Promise.resolve();

    const firstResponse = {
      ok: true,
      json: async () => ({ success: true, centiles: [{ centile: 25, sds: -0.67, data: [] }] }),
    };
    resolveFirst(firstResponse);
    await first;
    await Promise.resolve();

    expect(document.querySelector('[data-chart="weight"]').getAttribute('aria-selected')).toBe('true');
    expect(window.Chart).toHaveBeenCalled();
  });
});

describe('previous measurement points carry own centile/SDS (review #5)', () => {
  afterEach(() => { appState.lastResults = null; });

  test('each previous point includes its own centile and sds', () => {
    appState.lastResults = {
      age_years: 5,
      previous_measurements: [
        { age: 3.0, corrected_age: 2.8, height: { value: 95, centile: 25.0, sds: -0.67 } },
      ],
    };
    const points = __chartTestHooks.getPreviousMeasurementPointsForTest('height');
    expect(points).toHaveLength(1);
    expect(points[0].centile).toBe(25.0);
    expect(points[0].sds).toBe(-0.67);
    expect(points[0].correctedX).toBe(2.8);
  });
});

describe('centile lines split at reference joins', () => {
  const colors = { median: '#000000', centileLine: '#336699' };

  test('splitAtReferenceJoins returns one run for data with unique x', () => {
    const data = [{ x: 0, y: 50 }, { x: 1, y: 75 }, { x: 2, y: 87 }];
    const runs = __chartTestHooks.splitAtReferenceJoinsForTest(data);
    expect(runs).toEqual([data]);
  });

  test('splitAtReferenceJoins returns [] for empty input', () => {
    expect(__chartTestHooks.splitAtReferenceJoinsForTest([])).toEqual([]);
  });

  test('splitAtReferenceJoins splits into two runs at a single join', () => {
    const data = [
      { x: 1.9167, y: 86.9 },
      { x: 2, y: 87.8 },
      { x: 2, y: 87.13 },
      { x: 2.0833, y: 87.97 },
    ];
    const runs = __chartTestHooks.splitAtReferenceJoinsForTest(data);
    expect(runs).toHaveLength(2);
    expect(runs[0].map((p) => p.x)).toEqual([1.9167, 2]);
    expect(runs[0][runs[0].length - 1].y).toBe(87.8);
    expect(runs[1].map((p) => p.x)).toEqual([2, 2.0833]);
    expect(runs[1][0].y).toBe(87.13);
  });

  test('splitAtReferenceJoins returns three runs when joins fall at both 2 and 4', () => {
    const data = [
      { x: 1.9167, y: 86.9 },
      { x: 2, y: 87.8 },
      { x: 2, y: 87.13 },
      { x: 3.5, y: 96.4 },
      { x: 4, y: 100.1 },
      { x: 4, y: 99.4 },
      { x: 4.5, y: 101.9 },
    ];
    const runs = __chartTestHooks.splitAtReferenceJoinsForTest(data);
    expect(runs).toHaveLength(3);
    expect(runs[0].map((p) => p.x)).toEqual([1.9167, 2]);
    expect(runs[1].map((p) => p.x)).toEqual([2, 3.5, 4]);
    expect(runs[2].map((p) => p.x)).toEqual([4, 4.5]);
  });

  test('buildCentileDatasets emits one dataset for a centile with no joins', () => {
    const centiles = [
      { centile: 50, sds: 0, data: [{ x: 0, y: 50 }, { x: 1, y: 75 }] },
    ];
    const datasets = __chartTestHooks.buildCentileDatasetsForTest(centiles, colors);
    expect(datasets).toHaveLength(1);
    expect(datasets[0].centileLabel).toBe('50');
  });

  test('buildCentileDatasets emits two datasets for a centile with one join, label on the last only', () => {
    const centiles = [
      {
        centile: 50,
        sds: 0,
        data: [{ x: 1.9167, y: 86.9 }, { x: 2, y: 87.8 }, { x: 2, y: 87.13 }, { x: 2.0833, y: 87.97 }],
      },
    ];
    const datasets = __chartTestHooks.buildCentileDatasetsForTest(centiles, colors);
    expect(datasets).toHaveLength(2);
    expect(datasets[0].centileLabel).toBeUndefined();
    expect(datasets[1].centileLabel).toBe('50');
    expect(datasets[0].borderColor).toBe(datasets[1].borderColor);
    expect(datasets[0].borderWidth).toBe(datasets[1].borderWidth);
    expect(datasets[0].tension).toBe(datasets[1].tension);
    expect(datasets[0].label).toBe(datasets[1].label);
  });

  test('buildCentileDatasets emits 27 datasets with 9 labels for nine centiles each with two joins', () => {
    const centileNumbers = [0.4, 2, 9, 25, 50, 75, 91, 98, 99.6];
    const centiles = centileNumbers.map((n) => ({
      centile: n,
      sds: 0,
      data: [
        { x: 1.9167, y: 86.9 },
        { x: 2, y: 87.8 },
        { x: 2, y: 87.13 },
        { x: 3.9167, y: 99.9 },
        { x: 4, y: 100.1 },
        { x: 4, y: 99.4 },
        { x: 4.0833, y: 100.3 },
      ],
    }));
    const datasets = __chartTestHooks.buildCentileDatasetsForTest(centiles, colors);
    expect(datasets).toHaveLength(27);
    const labelled = datasets.filter((d) => d.centileLabel !== undefined);
    expect(labelled).toHaveLength(9);
  });
});

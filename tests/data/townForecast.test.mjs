import { describe, expect, it } from 'vitest';
import { buildTownForecastSource, COUNTY_DATASET, townDays } from '../../scripts/data/sources/townForecast.mjs';
import { validateFileShape } from '../../scripts/data/validate.mjs';

const KEY = 'CWA-TEST-KEY-0000';
const TOWNS = Object.keys(COUNTY_DATASET).map((c) => ({ code: `${c}010` }));

/** 12-hour periods from `start` (the shape F-D0047-0xx returns); rain probability is blank after three days. */
function location(code, start, { max = 30, text = '多雲' } = {}) {
  const t0 = Date.parse(`${start}+08:00`);
  const iso = (ms) => `${new Date(ms + 8 * 3600_000).toISOString().slice(0, 19)}+08:00`;
  const el = (name, val) => ({ ElementName: name, Time: Array.from({ length: 15 }, (_, i) => {
    const night = new Date(t0 + i * 12 * 3600_000 + 8 * 3600_000).getUTCHours() >= 18;
    return { StartTime: iso(t0 + i * 12 * 3600_000), EndTime: iso(t0 + (i + 1) * 12 * 3600_000), ElementValue: [val(night, i)] };
  }) });
  return { LocationName: 'x', Geocode: code, WeatherElement: [
    el('最高溫度', (n) => ({ MaxTemperature: String(n ? max - 5 : max) })),
    el('最低溫度', (n) => ({ MinTemperature: String(n ? max - 9 : max - 6) })),
    el('12小時降雨機率', (n, i) => ({ ProbabilityOfPrecipitation: i > 5 ? ' ' : n ? '60' : '20' })),
    el('天氣現象', (n) => ({ Weather: n ? '陰短暫雨' : text, WeatherCode: '04' })),
  ] };
}

function mockFetch(calls, { start = '2026-12-29T18:00:00', down = [], opts } = {}) {
  return async (url, init) => {
    calls.push({ url: String(url), auth: init?.headers?.Authorization ?? null });
    const ds = /F-D0047-(\d{3})/.exec(url)[1];
    const county = Object.entries(COUNTY_DATASET).find(([, v]) => v === ds)[0];
    if (down.includes(county)) return new Response('{}', { status: 503 });
    const Location = [location(`${county}010`, start, opts), location(`${county}999`, start)];
    return new Response(JSON.stringify({ success: 'true', records: { Locations: [{ Location }] } }), { status: 200 });
  };
}
const build = (over = {}, ctx = {}) => {
  const calls = [], logs = [];
  return buildTownForecastSource({ todayIso: '2026-12-29', log: (m) => logs.push(m), geo: { towns: TOWNS }, ...ctx },
    { key: KEY, committed: null, now: new Date('2026-12-29T10:00:00Z'), fetchImpl: mockFetch(calls), backoffMs: 0, ...over })
    .then((out) => ({ ...out, calls, logs, text: out.files['town-forecast.json'], json: JSON.parse(out.files['town-forecast.json']) }));
};

describe('township forecast source', () => {
  it('maps every county to its own dataset', () => {
    expect(new Set(Object.values(COUNTY_DATASET)).size).toBe(22);
  });

  it('groups 12-hour periods into days: day + night, daytime weather text', () => {
    const d = townDays(location('64000110', '2026-12-29T06:00:00'));
    expect(d.get('2026-12-29')).toEqual({ text: '多雲', max: 30, min: 21, pop: 60 });
    expect(d.get('2027-01-01')).toEqual({ text: '多雲', max: 30, min: 21, pop: null }); // blank, not 0 %
  });

  it('an evening run starts with tomorrow, a noon run still has today', async () => {
    expect((await build()).json.days).toEqual(['2026-12-30', '2026-12-31', '2027-01-01', '2027-01-02']);
    expect(townDays(location('64000110', '2026-12-29T12:00:00')).has('2026-12-29')).toBe(true);
  });

  it('writes a valid file; the key is only sent as a header', async () => {
    const { text, json, calls, logs, meta } = await build();
    expect(() => validateFileShape('town-forecast.json', text)).not.toThrow();
    expect(calls).toHaveLength(22);
    expect(calls.every((c) => c.auth === KEY && c.url.startsWith('https://opendata.cwa.gov.tw/') && !c.url.includes(KEY))).toBe(true);
    expect(text + logs.join()).not.toContain(KEY);
    expect(json.towns['64000010'][0]).toEqual([0, 30, 21, 60]);
    expect(json.towns['64000999']).toBeUndefined(); // not on the map
    expect(meta).toMatchObject({ records: 22, failed: [], missing: 0 });
  });

  it('an unchanged forecast keeps the committed file byte for byte', async () => {
    const first = await build();
    const again = await build({ committed: first.json, now: new Date('2026-12-29T11:00:00Z') });
    expect(again.text).toBe(first.text);
    const changed = await build({ committed: first.json, now: new Date('2026-12-29T11:00:00Z'), fetchImpl: mockFetch([], { opts: { max: 28 } }) });
    expect(changed.json.updated).toBe('2026-12-29T11:00:00Z');
  });

  it('a failed county keeps its previous forecast, matched by date', async () => {
    const first = await build();
    const next = await build({ committed: first.json, fetchImpl: mockFetch([], { start: '2026-12-31T06:00:00', down: ['64000'], opts: { max: 25, text: '晴天' } }) }, { todayIso: '2026-12-31' });
    expect(next.meta.failed).toEqual(['64000']);
    expect(next.json.days[0]).toBe('2026-12-31');
    const [d0, , , d3] = next.json.towns['64000010'];
    expect([next.json.wx[d0[0]], d0[1]]).toEqual(['多雲', 30]);
    expect(d3).toBeNull(); // 2027-01-03 was not in the old file
    expect(next.json.towns['67000010'][0][1]).toBe(25);
    expect(() => validateFileShape('town-forecast.json', next.text)).not.toThrow();
  });

  it('fails (keeping the old file) without a key or when CWA is down', async () => {
    await expect(build({ key: '' })).rejects.toThrow(/CWA key/);
    await expect(build({ fetchImpl: mockFetch([], { down: Object.keys(COUNTY_DATASET) }) })).rejects.toThrow(/no township forecast/);
  });
});

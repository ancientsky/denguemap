import { describe, expect, it } from 'vitest';
import { forecastDays, validateTownForecast, wxClass, wxTextEn, wxValue } from '../../src/lib/townForecast';

const days = ['2026-12-29', '2026-12-30', '2026-12-31', '2027-01-01'];

describe('township forecast', () => {
  it('shows three days from today, from tomorrow after 18:00 Taiwan time, never past ones', () => {
    expect(forecastDays(days, new Date('2026-12-29T09:59:00Z'))).toEqual([0, 1, 2]); // 17:59
    expect(forecastDays(days, new Date('2026-12-29T10:00:00Z'))).toEqual([1, 2, 3]); // 18:00
    expect(forecastDays(days, new Date('2026-12-29T16:30:00Z'))).toEqual([1, 2, 3]); // 00:30 the next day
    expect(forecastDays(days, new Date('2027-01-01T01:00:00Z'))).toEqual([3]);
    expect(forecastDays(days, new Date('2027-01-05T01:00:00Z'))).toEqual([]);
  });
  it('validates, dropping malformed entries', () => {
    const f = validateTownForecast({ updated: '2026-12-29T10:00:00Z', days, wx: ['多雲'], towns: { '64000110': [[0, 24, 18, 20], [9, 24, 18, null], ['x'], null], bad: [] } });
    expect([...f.towns.keys()]).toEqual(['64000110']);
    expect(f.towns.get('64000110')).toEqual([{ text: '多雲', max: 24, min: 18, pop: 20 }, { text: '', max: 24, min: 18, pop: null }, null, null]);
    expect(() => validateTownForecast({ days: ['x'], towns: {} })).toThrow();
    expect(() => validateTownForecast({ days, towns: {} })).toThrow();
  });
  it('classes and missing values', () => {
    expect([0, 10, 20, 50, 80, 100].map((v) => wxClass(v, 'rain'))).toEqual([0, 0, 1, 2, 4, 4]);
    expect([19, 24, 31, 32].map((v) => wxClass(v, 'temp'))).toEqual([0, 2, 3, 4]);
    expect(wxValue({ text: '', max: 20, min: 10, pop: null }, 'rain')).toBeNull();
  });
  it('translates CWA weather texts', () => {
    const cases: [string, string][] = [['晴天', 'Sunny'], ['晴時多雲', 'Mostly sunny'], ['多雲時晴', 'Partly cloudy'], ['多雲', 'Cloudy'], ['多雲時陰', 'Mostly cloudy'], ['陰天', 'Overcast'],
      ['陰短暫雨', 'Showers'], ['陰有雨', 'Rain'], ['多雲午後短暫雷陣雨', 'Thundershowers'], ['多雲有霧', 'Fog']];
    for (const [z, e] of cases) expect(wxTextEn(z), z).toBe(e);
  });
});

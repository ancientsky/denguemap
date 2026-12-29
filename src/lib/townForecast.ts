// Township weather forecast (town-forecast.json, from the CWA open data): validation, the days to show, colour classes.
import { isISODate, todayTaipei } from './dates';
import type { TownDay, TownForecast } from './types';
import { ValidationError } from './validate';

export type WxMetric = 'rain' | 'temp';
/** Lower bounds of the colour classes 1–4; class 0 is everything below the first one. */
export const WX_BREAKS: Record<WxMetric, readonly [number, number, number, number]> = {
  rain: [20, 40, 60, 80], // % (CWA gives steps of 10)
  temp: [20, 24, 28, 32], // °C, daily maximum
};
export const WX_DAYS = 3;

const F = 'town-forecast.json';
const int = (v: unknown, lo: number, hi: number): v is number => Number.isInteger(v) && (v as number) >= lo && (v as number) <= hi;

export function validateTownForecast(v: unknown): TownForecast {
  const o = v as { updated?: unknown; days?: unknown; wx?: unknown; towns?: unknown } | null;
  if (!o || typeof o !== 'object' || !Array.isArray(o.days) || !o.days.length || !o.days.every(isISODate)) throw new ValidationError(F, 'days');
  if (!o.towns || typeof o.towns !== 'object') throw new ValidationError(F, 'towns');
  const wx = Array.isArray(o.wx) ? o.wx.map((s) => (typeof s === 'string' ? s.slice(0, 30) : '')) : [];
  const towns = new Map<string, (TownDay | null)[]>();
  for (const [code, list] of Object.entries(o.towns)) {
    if (!/^\d{8}$/.test(code) || !Array.isArray(list)) continue;
    towns.set(code, o.days.map((_, i) => {
      const e = list[i] as unknown;
      if (!Array.isArray(e) || !int(e[1], -20, 45) || !int(e[2], -20, 45)) return null;
      return { text: int(e[0], 0, wx.length - 1) ? wx[e[0]]! : '', max: e[1], min: e[2], pop: int(e[3], 0, 100) ? e[3] : null };
    }));
  }
  if (!towns.size) throw new ValidationError(F, 'no towns');
  return { updated: typeof o.updated === 'string' && !Number.isNaN(Date.parse(o.updated)) ? o.updated : null, days: o.days, towns };
}

/**
 * Indices of the days to offer: up to three, from today (Taiwan); from tomorrow once the daytime forecast of today is
 * over (18:00). Fewer, or none, when the file is old: past days are never shown as a forecast.
 */
export function forecastDays(days: readonly string[], now: Date = new Date()): number[] {
  const today = todayTaipei(now);
  const evening = (now.getUTCHours() + 8) % 24 >= 18;
  return days.map((d, i) => [d, i] as const).filter(([d]) => (evening ? d > today : d >= today)).slice(0, WX_DAYS).map(([, i]) => i);
}

export const wxValue = (d: TownDay | null | undefined, m: WxMetric): number | null => (d ? (m === 'rain' ? d.pop : d.max) : null);
export const wxClass = (v: number, m: WxMetric): number => WX_BREAKS[m].filter((b) => v >= b).length;

/** Short English for a CWA weather text (Chinese only in the open data), e.g. 多雲短暫陣雨 → Showers. */
export function wxTextEn(zh: string): string {
  if (!zh) return '';
  if (zh.includes('雪')) return 'Snow';
  if (zh.includes('雷')) return 'Thundershowers';
  if (zh.includes('雨')) return /短暫|局部|陣雨/.test(zh) ? 'Showers' : 'Rain';
  if (zh.includes('霧')) return 'Fog';
  if (zh.startsWith('陰')) return zh.includes('多雲') ? 'Mostly cloudy' : 'Overcast';
  if (zh.startsWith('多雲')) return zh.includes('晴') ? 'Partly cloudy' : zh.includes('陰') ? 'Mostly cloudy' : 'Cloudy';
  if (zh.startsWith('晴')) return zh.includes('雲') ? 'Mostly sunny' : 'Sunny';
  return zh;
}

// Three-day township forecast on the case map (loaded only when the layer is switched on): controls, map colours,
// legend and popup. Its strings live here, out of the entry-chunk dictionaries.
import type { ExpressionSpecification } from '@maplibre/maplibre-gl-style-spec';
import { fmtDate, fmtDateTime, getLang, locale } from '../i18n';
import { loadData } from '../lib/data';
import { addDays, parseISO, todayTaipei } from '../lib/dates';
import { h } from '../lib/dom';
import { forecastDays, validateTownForecast, WX_BREAKS, wxClass, wxTextEn, wxValue, type WxMetric } from '../lib/townForecast';
import type { TownForecast } from '../lib/types';
import { legendItem, segmented } from './ui';

const zh = {
  metric: '天氣預報著色',
  rain: '降雨機率',
  temp: '最高氣溫',
  day: '預報日期',
  today: '今天',
  tomorrow: '明天',
  note: '中央氣象署鄉鎮預報，{time} 更新。點地圖上的鄉鎮市區看三天預報。',
  noteTowns: '中央氣象署鄉鎮預報，{time} 更新。「鄉鎮面量」模式的底色是病例數，請點鄉鎮市區看三天預報。',
  expired: '預報資料已過期（{time} 更新），暫不顯示。',
  popTitle: '未來三天天氣預報',
  colDay: '日期',
  colWx: '天氣',
  colTemp: '氣溫',
  colRain: '降雨機率',
  noData: '無預報',
  below: '未滿 {b}{u}',
  above: '{b}{u} 以上',
};
const en: typeof zh = {
  metric: 'Colour forecast by',
  rain: 'Chance of rain',
  temp: 'Max temp.',
  day: 'Forecast day',
  today: 'Today',
  tomorrow: 'Tomorrow',
  note: 'Township forecast by the Central Weather Administration, updated {time}. Select a township for all three days.',
  noteTowns: 'Township forecast by the Central Weather Administration, updated {time}. In Townships mode the colours show cases; select a township for its forecast.',
  expired: 'The forecast is out of date (updated {time}) and is not shown.',
  popTitle: 'Three-day forecast',
  colDay: 'Date',
  colWx: 'Weather',
  colTemp: 'Temp.',
  colRain: 'Rain',
  noData: 'No forecast',
  below: 'Below {b}{u}',
  above: '{b}{u} or more',
};
const wt = (k: keyof typeof zh, vars: Record<string, string | number> = {}): string =>
  (getLang() === 'en' ? en : zh)[k].replace(/\{(\w+)\}/g, (m, v: string) => (v in vars ? String(vars[v]) : m));

export interface WxBundle {
  data: TownForecast;
  /** indices into data.days still ahead (at most three) */
  days: number[];
}
export async function loadWx(): Promise<WxBundle> {
  const data = await loadData('town-forecast.json', validateTownForecast);
  return { data, days: forecastDays(data.days) };
}

const weekday = (iso: string) => new Intl.DateTimeFormat(locale(), { weekday: 'short', timeZone: 'UTC' }).format(parseISO(iso));
function dayLabel(iso: string): string {
  const today = todayTaipei();
  const name = iso === today ? wt('today') : iso === addDays(today, 1) ? wt('tomorrow') : weekday(iso);
  return `${fmtDate(iso, 'short')} ${name}`;
}

export function wxControls(b: WxBundle, metric: WxMetric, day: number, onChange: (metric: WxMetric, day: number) => void): HTMLElement[] {
  if (!b.days.length) return [];
  let m = metric, d = Math.min(day, b.days.length - 1);
  return [
    segmented<WxMetric>(wt('metric'), [{ value: 'rain', label: wt('rain') }, { value: 'temp', label: wt('temp') }], m, (v) => onChange((m = v), d)),
    segmented(wt('day'), b.days.map((i, k) => ({ value: String(k), label: dayLabel(b.data.days[i]!) })), String(d), (v) => onChange(m, (d = Number(v)))),
  ];
}

export function wxNote(b: WxBundle, townsMode: boolean): string {
  return wt(!b.days.length ? 'expired' : townsMode ? 'noteTowns' : 'note', { time: fmtDateTime(b.data.updated) });
}

const colorVar = (m: WxMetric, c: number) => `--wx-${m}-${c}`;

/** Fill colour by town code for one day (null = nothing to draw). Reads the theme's colours: call it per style install. */
export function wxFill(b: WxBundle, m: WxMetric, day: number): ExpressionSpecification | null {
  const i = b.days[Math.min(day, b.days.length - 1)];
  if (i === undefined) return null;
  const groups: string[][] = [[], [], [], [], []];
  for (const [code, list] of b.data.towns) {
    const v = wxValue(list[i], m);
    if (v !== null) groups[wxClass(v, m)]!.push(code);
  }
  const css = getComputedStyle(document.documentElement);
  const arms = groups.flatMap((codes, c) => (codes.length ? [codes, css.getPropertyValue(colorVar(m, c)).trim()] : []));
  return arms.length ? (['match', ['get', 'code'], ...arms, 'rgba(0,0,0,0)'] as unknown as ExpressionSpecification) : null;
}

export function wxLegend(b: WxBundle, m: WxMetric, day: number): HTMLElement[] {
  const i = b.days[Math.min(day, b.days.length - 1)];
  if (i === undefined) return [];
  const u = m === 'rain' ? '%' : '°C';
  const br = WX_BREAKS[m];
  const label = (c: number) => (c === 0 ? wt('below', { b: br[0], u }) : c === 4 ? wt('above', { b: br[3], u }) : `${br[c - 1]}–${br[c]! - 1}${u}`);
  return [
    h('li', { class: 'legend-item legend-title' }, `${wt(m)}（${fmtDate(b.data.days[i]!, 'short')}）`),
    ...[0, 1, 2, 3, 4].map((c) => legendItem(`var(${colorVar(m, c)})`, label(c), 'square')),
  ];
}

/** The township's three days as a small table (also appended to the case popup of the Townships mode). */
export function wxTable(b: WxBundle, code: string): HTMLElement {
  const list = b.data.towns.get(code);
  const rows = b.days.map((i) => {
    const d = list?.[i];
    return h('tr', null, h('th', { scope: 'row' }, dayLabel(b.data.days[i]!)),
      ...(d ? [
        h('td', null, (getLang() === 'en' ? wxTextEn(d.text) : d.text) || '—'),
        h('td', { class: 'num' }, `${d.min}–${d.max}°C`),
        h('td', { class: 'num' }, d.pop === null ? '—' : `${d.pop}%`),
      ] : [h('td', { colspan: 3 }, wt('noData'))]));
  });
  return h('table', { class: 'wx-table' }, h('caption', null, wt('popTitle')),
    h('thead', null, h('tr', null, h('th', { scope: 'col' }, wt('colDay')), h('th', { scope: 'col' }, wt('colWx')), h('th', { scope: 'col', class: 'num' }, wt('colTemp')), h('th', { scope: 'col', class: 'num' }, wt('colRain')))),
    h('tbody', null, ...rows));
}

// @ts-check
/**
 * Township weather forecast for the map (town-forecast.json): the next days per township (鄉鎮市區).
 *
 * CWA open data F-D0047-003 … -087 (one dataset per county: 未來1週逐12小時天氣預報), key in env CWA_KEY, sent in the
 * Authorization header, never logged. The 12-hour set is used rather than the 3-day hourly one because it carries the
 * daily max / min temperature and 12-hour rain probability directly; CWA gives the latter for about three days.
 *
 * A day = the 12-hour periods that start on that Taiwan date (daytime 06–18, night 18–06). Only days that still have a
 * daytime period are kept, so an evening run starts with tomorrow. KEEP_DAYS is one more than the site shows, so a
 * file that is a few hours old after midnight still covers three days.
 */
import { cmp, isoUtc, jsonEqual, mapLimitSettled, toJson } from '../util.mjs';
import { CWA_BASE, getJson, num } from './weather.mjs';

export const KEEP_DAYS = 4;
const ELEMENTS = ['最高溫度', '最低溫度', '12小時降雨機率', '天氣現象'];

/** County → dataset number of its one-week township forecast (F-D0047-xxx). */
export const COUNTY_DATASET = /** @type {const} */ ({
  '10002': '003', // 宜蘭
  '68000': '007', // 桃園
  '10004': '011', // 新竹縣
  '10005': '015', // 苗栗
  '10007': '019', // 彰化
  '10008': '023', // 南投
  '10009': '027', // 雲林
  '10010': '031', // 嘉義縣
  '10013': '035', // 屏東
  '10014': '039', // 臺東
  '10015': '043', // 花蓮
  '10016': '047', // 澎湖
  '10017': '051', // 基隆
  '10018': '055', // 新竹市
  '10020': '059', // 嘉義市
  '63000': '063', // 臺北
  '64000': '067', // 高雄
  '65000': '071', // 新北
  '66000': '075', // 臺中
  '67000': '079', // 臺南
  '09007': '083', // 連江
  '09020': '087', // 金門
});

/**
 * One township's day: weather text of the daytime period, max / min temperature (°C), highest 12-hour rain
 * probability (%). null = not given.
 * @typedef {{text:string|null, max:number|null, min:number|null, pop:number|null}} Day
 */

/** @param {number|null} v @param {number} lo @param {number} hi */
const within = (v, lo, hi) => (v !== null && v >= lo && v <= hi ? Math.round(v) : null);

/**
 * @param {any} loc one `Location` of the dataset
 * @returns {Map<string, Day>} by ISO date, days with a daytime period only
 */
export function townDays(loc) {
  /** @type {Map<string, Day>} */
  const days = new Map();
  const daytime = new Set();
  for (const el of Array.isArray(loc?.WeatherElement) ? loc.WeatherElement : []) {
    for (const p of Array.isArray(el?.Time) ? el.Time : []) {
      const m = /^(\d{4}-\d{2}-\d{2})T(\d{2}):\d{2}:\d{2}\+08:00$/.exec(String(p?.StartTime ?? ''));
      const v = p?.ElementValue?.[0];
      if (!m || !v) continue;
      const isDay = +m[2] >= 6 && +m[2] < 18;
      if (isDay) daytime.add(m[1]);
      const d = days.get(m[1]) ?? { text: null, max: null, min: null, pop: null };
      days.set(m[1], d);
      if (el.ElementName === '最高溫度') {
        const t = within(num(v.MaxTemperature), -20, 45);
        if (t !== null) d.max = Math.max(d.max ?? t, t);
      } else if (el.ElementName === '最低溫度') {
        const t = within(num(v.MinTemperature), -20, 45);
        if (t !== null) d.min = Math.min(d.min ?? t, t);
      } else if (el.ElementName === '12小時降雨機率') {
        const r = within(num(v.ProbabilityOfPrecipitation), 0, 100);
        if (r !== null) d.pop = Math.max(d.pop ?? r, r);
      } else if (el.ElementName === '天氣現象' && isDay && typeof v.Weather === 'string') {
        d.text = v.Weather.trim().slice(0, 30) || null;
      }
    }
  }
  for (const [iso, d] of days) if (!daytime.has(iso) || d.max === null || d.min === null) days.delete(iso);
  return days;
}

/**
 * Days of a committed file, back in the working form.
 * @param {any} file @param {string} code
 * @returns {Map<string, Day>}
 */
function committedDays(file, code) {
  /** @type {Map<string, Day>} */
  const out = new Map();
  (file?.towns?.[code] ?? []).forEach((/** @type {any} */ e, /** @type {number} */ i) => {
    if (e) out.set(file.days[i], { text: file.wx[e[0]] ?? null, max: e[1], min: e[2], pop: e[3] });
  });
  return out;
}

/**
 * @param {{todayIso:string, log:(m:string)=>void, geo:{towns:Array<{code:string}>}}} ctx
 * @param {{key:string|undefined, committed:any, now:Date, fetchImpl?:typeof fetch, backoffMs?:number}} opts
 */
export async function buildTownForecastSource(ctx, opts) {
  const { log, todayIso } = ctx;
  const key = opts.key ?? '';
  if (!key) throw new Error('CWA key not configured (env CWA_KEY)');
  const committed = opts.committed && Array.isArray(opts.committed.days) && Array.isArray(opts.committed.wx) ? opts.committed : null;
  const known = new Set(ctx.geo.towns.map((t) => t.code));
  const query = `ElementName=${encodeURIComponent(ELEMENTS.join(','))}`;

  /** @type {Map<string, Map<string, Day>>} */
  const towns = new Map();
  const unknown = new Set();
  const counties = Object.entries(COUNTY_DATASET);
  // 22 requests: short timeout and one retry each, so an unreachable CWA cannot use up the job's time
  const res = await mapLimitSettled(counties, 6, async ([county, ds]) => {
    const id = `F-D0047-${ds}`;
    const j = await getJson(opts.fetchImpl ?? fetch, `${CWA_BASE}${id}?${query}`, { Authorization: key }, log, id, 2, opts.backoffMs ?? 3000, 20_000);
    let n = 0;
    for (const loc of j?.records?.Locations?.[0]?.Location ?? []) {
      const code = String(loc?.Geocode ?? '');
      if (!code.startsWith(county) || !known.has(code)) {
        unknown.add(code);
        continue;
      }
      const days = townDays(loc);
      if (!days.size) continue;
      towns.set(code, days);
      n++;
    }
    if (!n) throw new Error(`${id}: no usable township`);
  });
  const failed = counties.filter((_, i) => !res[i].ok).map(([c]) => c);
  if (failed.length === counties.length) throw new Error('no township forecast could be fetched');
  if (failed.length) {
    log(`[townForecast] kept the previous forecast of ${failed.join(', ')}`);
    for (const code of Object.keys(committed?.towns ?? {})) if (failed.includes(code.slice(0, 5))) towns.set(code, committedDays(committed, code));
  }
  if (unknown.size) log(`[townForecast] codes not on the map: ${[...unknown].slice(0, 10).join(', ')}`);

  const days = [...new Set([...towns.values()].flatMap((d) => [...d.keys()]))].filter((d) => d >= todayIso).sort(cmp).slice(0, KEEP_DAYS);
  if (!days.length) throw new Error('no forecast day from today on');
  const codes = [...towns.keys()].sort(cmp);
  const wx = [...new Set(codes.flatMap((c) => days.map((d) => towns.get(c)?.get(d)?.text)).filter((s) => typeof s === 'string'))].sort(cmp);
  const body = {
    days,
    wx,
    towns: Object.fromEntries(codes.map((c) => [c, days.map((d) => {
      const e = towns.get(c)?.get(d);
      return e ? [e.text === null ? null : wx.indexOf(e.text), e.max, e.min, e.pop] : null;
    })])),
  };
  // `updated` = when the forecast last changed, so an unchanged forecast makes no commit
  const same = committed && jsonEqual(body, { days: committed.days, wx: committed.wx, towns: committed.towns });
  const out = { updated: same ? committed.updated : isoUtc(opts.now), ...body };
  return {
    files: { 'town-forecast.json': toJson(out) },
    meta: { records: codes.length, days: days.length, failed, missing: known.size - codes.filter((c) => known.has(c)).length, changed: !same },
  };
}

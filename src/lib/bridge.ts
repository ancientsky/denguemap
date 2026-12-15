// postMessage bridge between the embedded map (`?embed=1`) and its host page (docs/embedding.md §3).
//
//   host → map   { type: 'denguemap:set', county: '64000' | null }        switch the current view's county
//   map → host   { type: 'denguemap:state', view, county, caseType }       after load, on every view/county change,
//                                                                          and in reply to an accepted set
//   map → host   { type: 'denguemap:height', px }                         content pages only (#/trends, #/about)
//
// Pure functions (unit-tested in tests/unit/bridge.test.ts) plus a small binding that src/app.ts loads (as its own
// chunk) only in embed mode inside a frame. Nothing is ever posted to '*'.
import { COUNTY_CODES } from './counties';
import { isEmbed } from './embed';
import { CASE_TYPES, oneOf, type CaseType } from './params';
import type { Params, Route } from './router';

/**
 * Host origins allowed to drive the map and to receive its messages. The ONE place to change.
 * Production replaces the prototype origin with the official CDC site origin (e.g. 'https://www.cdc.gov.tw'),
 * scheme + host (+ port) only, no path or trailing slash. Local dev origins are compiled in only by `vite` (dev
 * server), never by `vite build`.
 */
export const BRIDGE_ORIGINS: readonly string[] = Object.freeze([
  'https://ancientsky.github.io',
  ...(import.meta.env.DEV ? ['http://localhost:5173', 'http://127.0.0.1:5173'] : []),
]);

export const MSG_SET = 'denguemap:set';
export const MSG_STATE = 'denguemap:state';
export const MSG_HEIGHT = 'denguemap:height';

/** Views that have a county filter (a set is applied there; elsewhere it is acknowledged but changes nothing). */
export const COUNTY_ROUTES: ReadonlySet<Route> = new Set<Route>(['map', 'vector', 'trends', 'forecast']);
/** Views with a case-type filter (state.caseType is null elsewhere). */
const TYPE_ROUTES: ReadonlySet<Route> = new Set<Route>(['map', 'trends']);
/** Content-height pages: the host may size the iframe to them. Map-type pages fill whatever box they are given. */
export const HEIGHT_ROUTES: ReadonlySet<Route> = new Set<Route>(['trends', 'about']);

const KNOWN_COUNTIES: ReadonlySet<string> = new Set(COUNTY_CODES);
const COUNTY_RE = /^\d{5}$/;

/**
 * `{ type: 'denguemap:state', view, county, caseType }`. The issue sketched the case filter as a second `type`
 * key, which an object cannot hold next to the message type, so it travels as `caseType`.
 */
export interface StateMessage {
  type: typeof MSG_STATE;
  view: Route;
  county: string | null;
  caseType: CaseType | null;
}
export interface HeightMessage {
  type: typeof MSG_HEIGHT;
  px: number;
}

export const isAllowedOrigin = (origin: unknown, allowed: readonly string[] = BRIDGE_ORIGINS): origin is string =>
  typeof origin === 'string' && allowed.includes(origin);

/**
 * Validate a host message. Accepts exactly `{ type: 'denguemap:set', county }` with county a known 5-digit code
 * or null; any other shape (extra keys, wrong type, unknown code, prototype tricks) returns null.
 */
export function parseSetMessage(data: unknown, known: ReadonlySet<string> = KNOWN_COUNTIES): { county: string | null } | null {
  if (typeof data !== 'object' || data === null || Array.isArray(data)) return null;
  const proto = Object.getPrototypeOf(data);
  if (proto !== Object.prototype && proto !== null) return null;
  const keys = Object.keys(data);
  if (keys.length !== 2 || !keys.includes('type') || !keys.includes('county')) return null;
  const d = data as Record<string, unknown>;
  if (d.type !== MSG_SET) return null;
  if (d.county === null) return { county: null };
  if (typeof d.county === 'string' && COUNTY_RE.test(d.county) && known.has(d.county)) return { county: d.county };
  return null;
}

export interface IncomingCtx {
  embed: boolean;
  /** window.parent (the only window allowed to talk to us). */
  parent: unknown;
  /** window itself: a top-level page (parent === self) has no host. */
  self: unknown;
  allowed?: readonly string[];
  known?: ReadonlySet<string>;
}

/** The full gate for a MessageEvent: embed mode, from our direct parent, from an allowlisted origin, valid payload. */
export function acceptSet(ev: { origin: unknown; source: unknown; data: unknown }, ctx: IncomingCtx): { county: string | null } | null {
  if (!ctx.embed || ctx.parent === ctx.self || ev.source == null || ev.source !== ctx.parent) return null;
  if (!isAllowedOrigin(ev.origin, ctx.allowed)) return null;
  return parseSetMessage(ev.data, ctx.known);
}

/** The view's current state as reported to the host (from the router params the shell holds). */
export function stateOf(route: Route, params: Params, known: ReadonlySet<string> = KNOWN_COUNTIES): StateMessage {
  const c = params.county;
  return {
    type: MSG_STATE,
    view: route,
    county: COUNTY_ROUTES.has(route) && c && COUNTY_RE.test(c) && known.has(c) ? c : null,
    caseType: TYPE_ROUTES.has(route) ? oneOf(params.type, CASE_TYPES, 'local') : null,
  };
}

export const sameState = (a: StateMessage | null, b: StateMessage): boolean =>
  !!a && a.view === b.view && a.county === b.county && a.caseType === b.caseType;

export const heightMessage = (px: number): HeightMessage => ({ type: MSG_HEIGHT, px: Math.max(0, Math.ceil(px)) });

/** Router params with the county replaced (null removes it); other params are kept. */
export function withCounty(params: Params, county: string | null): Params {
  const out: Params = { ...params };
  if (county) out.county = county;
  else delete out.county;
  return out;
}

/**
 * Pick the host origin to post to: the parent's origin as the browser reports it (ancestorOrigins, then the
 * referrer's origin), or the origin of a message we already accepted, and only if it is allowlisted.
 * null → don't post (unknown or foreign host).
 */
export function resolveTargetOrigin(cands: readonly (string | null | undefined)[], allowed: readonly string[] = BRIDGE_ORIGINS): string | null {
  for (const c of cands) if (c && isAllowedOrigin(c, allowed)) return c;
  return null;
}

export function originOf(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    const o = new URL(url).origin;
    return o === 'null' ? null : o;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------- location-bound binding (src/app.ts)
export interface BridgeHooks {
  /** The shell's current route + (carry-free) params. */
  current(): { route: Route; params: Params };
  /** Apply view params (the current ones with the host's county) through the same path a URL change takes. */
  applyParams(params: Params): void;
  /** Element whose height is the page's content height (the <main> element). */
  contentEl: HTMLElement;
}

const STATE_DEBOUNCE_MS = 50;
const HEIGHT_DEBOUNCE_MS = 120;

export class EmbedBridge {
  private learned: string | null = null;
  private lastState: StateMessage | null = null;
  private stateTimer: ReturnType<typeof setTimeout> | undefined;
  private forceReply = false;
  private ro: ResizeObserver | null = null;
  private heightTimer: ReturnType<typeof setTimeout> | undefined;
  private lastPx = -1;

  constructor(private readonly hooks: BridgeHooks) {
    window.addEventListener('message', (ev) => this.onMessage(ev));
  }

  /** Where to post, or null: the parent's allowlisted origin as the browser reports it. */
  private target(): string | null {
    const ao = location.ancestorOrigins;
    // ancestorOrigins (Chromium, Safari) is authoritative when present; the referrer covers Firefox.
    const fromBrowser = ao && ao.length ? ao[0] : originOf(document.referrer);
    return resolveTargetOrigin([fromBrowser, this.learned]);
  }

  private post(msg: StateMessage | HeightMessage): void {
    const origin = this.target();
    if (!origin) return;
    try {
      window.parent.postMessage(msg, origin);
    } catch {
      /* the parent went away */
    }
  }

  private onMessage(ev: MessageEvent): void {
    const ok = acceptSet(ev, { embed: isEmbed(), parent: window.parent, self: window });
    if (!ok) return;
    this.learned = ev.origin;
    this.forceReply = true;
    const { route, params } = this.hooks.current();
    if (COUNTY_ROUTES.has(route) && (params.county ?? null) !== ok.county) this.hooks.applyParams(withCounty(params, ok.county));
    this.notify();
  }

  /** Report the state soon (coalesces the burst of updates one navigation causes); unchanged state is not re-sent. */
  notify(): void {
    clearTimeout(this.stateTimer);
    this.stateTimer = setTimeout(() => {
      const { route, params } = this.hooks.current();
      const s = stateOf(route, params);
      const force = this.forceReply;
      this.forceReply = false;
      if (!force && sameState(this.lastState, s)) return;
      this.lastState = s;
      this.post(s);
    }, STATE_DEBOUNCE_MS);
  }

  /** Called on every mounted route: observe the content height on content pages only. */
  routeChanged(route: Route): void {
    if (!HEIGHT_ROUTES.has(route)) {
      this.ro?.disconnect();
      this.ro = null;
      clearTimeout(this.heightTimer);
      this.lastPx = -1;
      return;
    }
    if (this.ro || typeof ResizeObserver === 'undefined') return;
    this.ro = new ResizeObserver(() => this.measure());
    this.ro.observe(this.hooks.contentEl);
    this.measure();
  }

  private measure(): void {
    clearTimeout(this.heightTimer);
    this.heightTimer = setTimeout(() => {
      if (!this.ro) return;
      const el = this.hooks.contentEl;
      // <body> pads the bottom for the fixed embed bar; <body> itself is at least the viewport tall, so measure <main>.
      const pad = parseFloat(getComputedStyle(document.body).paddingBottom) || 0;
      const msg = heightMessage(el.offsetTop + el.offsetHeight + pad);
      if (msg.px === this.lastPx) return;
      this.lastPx = msg.px;
      this.post(msg);
    }, HEIGHT_DEBOUNCE_MS);
  }
}

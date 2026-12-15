import { describe, expect, it } from 'vitest';
import {
  acceptSet, BRIDGE_ORIGINS, COUNTY_ROUTES, heightMessage, HEIGHT_ROUTES, isAllowedOrigin, originOf, parseSetMessage,
  resolveTargetOrigin, sameState, stateOf, withCounty,
} from '../../src/lib/bridge';
import { COUNTY_CODES } from '../../src/lib/counties';
import { ROUTES } from '../../src/lib/router';

const PROTO = 'https://ancientsky.github.io';
const parent = { name: 'parent' };
const self = { name: 'self' };
const ctx = { embed: true, parent, self };
const ev = (data: unknown, origin = PROTO, source: unknown = parent) => ({ data, origin, source });

describe('allowlist', () => {
  it('holds the prototype origin, and nothing with a path, a wildcard or a trailing slash', () => {
    expect(BRIDGE_ORIGINS).toContain(PROTO);
    for (const o of BRIDGE_ORIGINS) {
      expect(o).not.toBe('*');
      expect(new URL(o).origin).toBe(o);
    }
    expect(Object.isFrozen(BRIDGE_ORIGINS)).toBe(true);
  });
  it('compares origins exactly', () => {
    expect(isAllowedOrigin(PROTO)).toBe(true);
    for (const bad of ['https://ancientsky.github.io/', 'http://ancientsky.github.io', 'https://ancientsky.github.io:443x', 'https://evil.github.io',
      'https://ancientsky.github.io.evil.test', 'https://ANCIENTSKY.github.io', 'null', '', '*', null, undefined, 1]) {
      expect(isAllowedOrigin(bad), String(bad)).toBe(false);
    }
  });
});

describe('parseSetMessage', () => {
  it('accepts a known county code or null', () => {
    expect(parseSetMessage({ type: 'denguemap:set', county: '64000' })).toEqual({ county: '64000' });
    expect(parseSetMessage({ type: 'denguemap:set', county: '09007' })).toEqual({ county: '09007' });
    expect(parseSetMessage({ type: 'denguemap:set', county: null })).toEqual({ county: null });
    expect(parseSetMessage(Object.assign(Object.create(null), { type: 'denguemap:set', county: '63000' }))).toEqual({ county: '63000' });
  });
  it('knows all 22 counties', () => {
    expect(COUNTY_CODES).toHaveLength(22);
    for (const c of COUNTY_CODES) expect(parseSetMessage({ type: 'denguemap:set', county: c })).toEqual({ county: c });
  });
  it('rejects everything else', () => {
    const bad: unknown[] = [
      null, undefined, '', 'denguemap:set', 42, [], ['denguemap:set', '64000'],
      JSON.stringify({ type: 'denguemap:set', county: '64000' }),
      { type: 'denguemap:set' }, // county missing (not the same as null)
      { county: '64000' },
      { type: 'denguemap:SET', county: '64000' },
      { type: 'denguemap:set ', county: '64000' },
      { type: 'denguemap:state', county: '64000' },
      { type: 'denguemap:set', county: '99999' }, // well-formed but unknown
      { type: 'denguemap:set', county: '6400' },
      { type: 'denguemap:set', county: '640001' },
      { type: 'denguemap:set', county: ' 64000' },
      { type: 'denguemap:set', county: 64000 },
      { type: 'denguemap:set', county: '' },
      { type: 'denguemap:set', county: undefined },
      { type: 'denguemap:set', county: ['64000'] },
      { type: 'denguemap:set', county: { toString: () => '64000' } },
      { type: 'denguemap:set', county: '<img src=x>' },
      { type: 'denguemap:set', county: '64000', view: 'about' }, // extra keys
      { type: 'denguemap:set', county: '64000', __proto__: { x: 1 } },
      new (class { type = 'denguemap:set'; county = '64000'; })(),
      new Date(),
    ];
    for (const d of bad) expect(parseSetMessage(d), JSON.stringify(d) ?? String(d)).toBeNull();
  });
  it('validates against the given county list', () => {
    expect(parseSetMessage({ type: 'denguemap:set', county: '64000' }, new Set(['63000']))).toBeNull();
  });
});

describe('acceptSet', () => {
  const ok = { type: 'denguemap:set', county: '64000' };
  it('accepts a valid message from the parent on an allowlisted origin in embed mode', () => {
    expect(acceptSet(ev(ok), ctx)).toEqual({ county: '64000' });
  });
  it('ignores it outside embed mode or in a top-level page', () => {
    expect(acceptSet(ev(ok), { ...ctx, embed: false })).toBeNull();
    expect(acceptSet(ev(ok, PROTO, self), { embed: true, parent: self, self })).toBeNull();
  });
  it('ignores other windows (another frame, a popup, no source)', () => {
    expect(acceptSet(ev(ok, PROTO, {}), ctx)).toBeNull();
    expect(acceptSet(ev(ok, PROTO, self), ctx)).toBeNull();
    expect(acceptSet(ev(ok, PROTO, null), ctx)).toBeNull();
    expect(acceptSet(ev(ok, PROTO, null), { embed: true, parent: null, self })).toBeNull();
  });
  it('ignores origins outside the allowlist', () => {
    for (const o of ['https://evil.test', 'http://ancientsky.github.io', 'null', '']) expect(acceptSet(ev(ok, o), ctx), o).toBeNull();
    expect(acceptSet(ev(ok, 'https://cdc.example'), { ...ctx, allowed: ['https://cdc.example'] })).toEqual({ county: '64000' });
    expect(acceptSet(ev(ok), { ...ctx, allowed: ['https://cdc.example'] })).toBeNull();
  });
  it('ignores invalid payloads from an allowed parent', () => {
    expect(acceptSet(ev({ ...ok, county: '99999' }), ctx)).toBeNull();
  });
});

describe('stateOf', () => {
  it('reports view, county and case type', () => {
    expect(stateOf('map', { county: '64000', type: 'all', mode: 'heat' })).toEqual({ type: 'denguemap:state', view: 'map', county: '64000', caseType: 'all' });
    expect(stateOf('trends', {})).toEqual({ type: 'denguemap:state', view: 'trends', county: null, caseType: 'local' });
    expect(stateOf('vector', { county: '67000', type: 'all' })).toEqual({ type: 'denguemap:state', view: 'vector', county: '67000', caseType: null });
  });
  it('reports null where the view has no such filter, or the value is invalid', () => {
    for (const v of ['imported', 'clusters', 'about'] as const) expect(stateOf(v, { county: '64000', type: 'all' })).toMatchObject({ county: null, caseType: null });
    expect(stateOf('map', { county: '99999', type: 'x' })).toMatchObject({ county: null, caseType: 'local' });
  });
  it('compares states', () => {
    const a = stateOf('map', { county: '64000' });
    expect(sameState(null, a)).toBe(false);
    expect(sameState(a, stateOf('map', { county: '64000', mode: 'heat' }))).toBe(true);
    expect(sameState(a, stateOf('map', {}))).toBe(false);
    expect(sameState(a, stateOf('vector', { county: '64000' }))).toBe(false);
  });
  it('county views and height views do not overlap with the map-type pages wrongly', () => {
    for (const r of COUNTY_ROUTES) expect(ROUTES).toContain(r);
    expect([...HEIGHT_ROUTES].sort()).toEqual(['about', 'trends']);
  });
});

describe('helpers', () => {
  it('withCounty replaces or removes only the county', () => {
    expect(withCounty({ type: 'all', county: '63000' }, '64000')).toEqual({ type: 'all', county: '64000' });
    expect(withCounty({ type: 'all', county: '63000' }, null)).toEqual({ type: 'all' });
    const p = { county: '63000' };
    withCounty(p, null);
    expect(p).toEqual({ county: '63000' });
  });
  it('heightMessage sends whole, non-negative pixels', () => {
    expect(heightMessage(812.2)).toEqual({ type: 'denguemap:height', px: 813 });
    expect(heightMessage(-5)).toEqual({ type: 'denguemap:height', px: 0 });
  });
  it('resolveTargetOrigin only ever returns an allowlisted origin', () => {
    expect(resolveTargetOrigin([PROTO])).toBe(PROTO);
    expect(resolveTargetOrigin(['https://evil.test', null])).toBeNull();
    expect(resolveTargetOrigin([undefined, PROTO])).toBe(PROTO);
    expect(resolveTargetOrigin([])).toBeNull();
    expect(resolveTargetOrigin(['*'])).toBeNull();
  });
  it('originOf', () => {
    expect(originOf('https://ancientsky.github.io/new_cdc_prototype/dengue/?a=1')).toBe(PROTO);
    expect(originOf('')).toBeNull();
    expect(originOf('not a url')).toBeNull();
    expect(originOf('data:text/html,x')).toBeNull();
  });
});

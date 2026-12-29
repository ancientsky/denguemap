#!/usr/bin/env node
// Smoke test: serve dist/ with `vite preview`, visit every route in zh+en × light+dark at desktop and
// mobile sizes, fail on console errors / page errors / CSP violations (except unreachable basemap
// tiles at tiles.openfreemap.org — the app must fall back to its local style), save screenshots.
//
//   npm run build && npm run smoke
//   SMOKE_ROUTES=map,trends SMOKE_LANGS=zh SMOKE_THEMES=dark SMOKE_DEVICES=mobile npm run smoke
//   SMOKE_PASSES=embed npm run smoke      (matrix,interact,period,zoom,anim,perf,embed,bridge,cls,forecast,alerts,weather — default: all)
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'test-results', 'screens');
const PORT = 4173;
const BASE = `http://localhost:${PORT}/denguemap/`;
// CHROME_PATH, else the cloud sandbox's Chromium, else Playwright's own build (CI: `npx playwright-core install chromium`).
const SANDBOX_CHROME = '/opt/pw-browsers/chromium-1194/chrome-linux/chrome';
const EXE = process.env.CHROME_PATH || (existsSync(SANDBOX_CHROME) ? SANDBOX_CHROME : undefined);
const list = (env, def) => (process.env[env] ? process.env[env].split(',') : def);
const ROUTES = list('SMOKE_ROUTES', ['map', 'clusters', 'vector', 'trends', 'imported', 'about', 'forecast']);
const LANGS = list('SMOKE_LANGS', ['zh', 'en']);
const THEMES = list('SMOKE_THEMES', ['light', 'dark']);
const DEVICES = {
  desktop: { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1, isMobile: false, hasTouch: false },
  mobile: { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true },
};
const DEVICE_NAMES = list('SMOKE_DEVICES', Object.keys(DEVICES));
const PASSES = list('SMOKE_PASSES', ['matrix', 'interact', 'period', 'zoom', 'anim', 'perf', 'embed', 'bridge', 'cls', 'forecast', 'alerts', 'weather']);
const run = (name) => PASSES.includes(name);
const ALLOWED = /tiles\.openfreemap\.org/;
// The notices file is fetched after a view has mounted: leaving the page right away aborts it, which is harmless.
// A navigation cancels requests still in flight (ERR_ABORTED): the notices file and lazily loaded chunks of the
// view being left. A missing or broken file still fails through the HTTP status check below.
const benignAbort = (req) => /\/denguemap\/(data\/alerts\.json|assets\/[\w-]+\.js)(\?|$)/.test(req.url()) && /ERR_ABORTED/.test(req.failure()?.errorText ?? '');
// SMOKE_DATA=<dir>: serve /denguemap/data/* from another directory (e.g. .fixtures/data) without touching public/data.
const DATA_DIR = process.env.SMOKE_DATA ? join(process.cwd(), process.env.SMOKE_DATA) : null;
async function prepare(ctx) {
  if (!process.env.SMOKE_REAL_TILES) await ctx.route(/tiles\.openfreemap\.org/, (r) => r.abort('internetdisconnected'));
  if (DATA_DIR) {
    const { readFile } = await import('node:fs/promises');
    await ctx.route(/\/denguemap\/data\//, async (r) => {
      const rel = new URL(r.request().url()).pathname.replace(/^.*\/denguemap\/data\//, '');
      try {
        await r.fulfill({ status: 200, contentType: 'application/json', body: await readFile(join(DATA_DIR, rel)) });
      } catch {
        await r.fulfill({ status: 404, body: 'not found' });
      }
    });
  }
}

mkdirSync(OUT, { recursive: true });

function startPreview() {
  return new Promise((resolve, reject) => {
    const proc = spawn(process.execPath, [join(ROOT, 'node_modules', 'vite', 'bin', 'vite.js'), 'preview', '--port', String(PORT), '--strictPort'], { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] });
    let done = false;
    const onData = (b) => {
      const s = b.toString();
      if (!done && s.includes(String(PORT))) {
        done = true;
        resolve(proc);
      }
    };
    proc.stdout.on('data', onData);
    proc.stderr.on('data', (b) => process.stderr.write(b));
    proc.on('exit', (code) => !done && reject(new Error(`vite preview exited ${code}`)));
    setTimeout(() => !done && reject(new Error('vite preview did not start')), 20000);
  });
}

const preview = await startPreview();
const browser = await chromium.launch({
  // channel 'chromium' = the full browser in new headless mode, like the sandbox binary (not the headless shell)
  ...(EXE ? { executablePath: EXE } : { channel: 'chromium' }),
  args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--disable-dev-shm-usage'],
});

const failures = [];
let pages = 0;

// ---------------------------------------------------------------------------------------------
// Embed mode (docs/embedding.md): ?embed=1&theme=…&lang=… — chrome hidden, link to the full site, no
// persisted preferences, cooperative gestures, calm imported view; plus a real cross-origin iframe.
// ---------------------------------------------------------------------------------------------
const EMBED_ROUTES = ['map', 'vector', 'imported'];
const EMBED_DEVICES = {
  desktop: { viewport: { width: 800, height: 560 }, deviceScaleFactor: 1, isMobile: false, hasTouch: false },
  mobile: { viewport: { width: 390, height: 600 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true },
};
const CSP_LISTENER = () => document.addEventListener('securitypolicyviolation', (e) => console.error(`CSP violation: ${e.violatedDirective} blocked ${e.blockedURI} (${e.sourceFile}:${e.lineNumber})`));

/** Fresh context that does NOT pre-seed localStorage (embed must work, and write nothing, from a clean profile). */
async function embedContext(device, { theme, lang, motion = 'no-preference' }) {
  const ctx = await browser.newContext({
    ...(typeof device === 'string' ? EMBED_DEVICES[device] : device),
    // The OS/browser says the opposite of the URL: proves the URL parameters win.
    colorScheme: theme === 'dark' ? 'light' : 'dark',
    locale: lang === 'zh' ? 'en-US' : 'zh-TW',
    timezoneId: 'Asia/Taipei',
    reducedMotion: motion,
  });
  await ctx.addInitScript(CSP_LISTENER);
  await prepare(ctx);
  return ctx;
}

function watch(page, label) {
  page.on('console', (msg) => {
    if (msg.type() !== 'error') return;
    const text = msg.text();
    if (ALLOWED.test(text) || ALLOWED.test(msg.location()?.url ?? '')) return;
    failures.push(`[${label()}] console.error: ${text} ${msg.location()?.url ?? ''}`);
  });
  page.on('pageerror', (err) => failures.push(`[${label()}] pageerror: ${err.message}`));
  page.on('requestfailed', (req) => {
    if (!ALLOWED.test(req.url()) && !benignAbort(req)) failures.push(`[${label()}] requestfailed: ${req.url()} ${req.failure()?.errorText}`);
  });
  page.on('response', (res) => {
    if (res.status() >= 400 && !ALLOWED.test(res.url())) failures.push(`[${label()}] HTTP ${res.status()}: ${res.url()}`);
  });
}

/** Wait until the app (or the given frame) has mounted a map view and the map is idle. */
async function mapReady(frame, label) {
  await frame.waitForFunction(() => document.body.dataset.ready === '1', null, { timeout: 20000 }).catch(() => failures.push(`[${label}] app not ready`));
  await frame.waitForFunction(() => document.querySelector('.map canvas') && document.body.dataset.mapIdle === '1', null, { timeout: 25000 })
    .catch(() => failures.push(`[${label}] map did not become idle`));
}

/** Wait until the router has mounted `route`'s view. data-view-ready is cleared on every navigation (data-ready is not). */
function viewReady(frame, route) {
  return frame.waitForFunction((r) => document.body.dataset.viewReady === r, route, { timeout: 20000 });
}

/** Everything the embed UI promises, read from the page in one round-trip. */
function embedFacts() {
  const shown = (sel) => {
    const el = document.querySelector(sel);
    if (!el) return false;
    const cs = getComputedStyle(el), r = el.getBoundingClientRect();
    return cs.display !== 'none' && cs.visibility !== 'hidden' && r.width > 0 && r.height > 0;
  };
  const a = document.querySelector('.embed-bar a.embed-open');
  let url = null;
  if (a) {
    const u = new URL(a.href);
    url = { origin: u.origin, path: u.pathname, search: u.search, hash: u.hash, target: a.getAttribute('target'), rel: a.getAttribute('rel'), text: a.textContent.trim() };
  }
  const store = {};
  try { for (let i = 0; i < localStorage.length; i++) store[localStorage.key(i)] = localStorage.getItem(localStorage.key(i)); } catch { /* blocked */ }
  const bar = document.querySelector('.embed-bar')?.getBoundingClientRect();
  const panelBody = document.querySelector('.panel .panel-body');
  return {
    topbar: shown('.topbar'), nav: shown('.primary-nav'), brand: shown('.brand'), bar: shown('.embed-bar'),
    barBottomGap: bar ? Math.round(innerHeight - bar.bottom) : null,
    barText: document.querySelector('.embed-data')?.textContent ?? '',
    link: url,
    dataEmbed: document.documentElement.dataset.embed ?? null,
    theme: document.documentElement.dataset.theme, themePref: document.documentElement.dataset.themePref, htmlLang: document.documentElement.lang,
    storage: store,
    overflowX: document.documentElement.scrollWidth - innerWidth,
    panelBodyShown: panelBody ? getComputedStyle(panelBody).display !== 'none' : null,
    gestureClass: !!document.querySelector('.maplibregl-cooperative-gestures'),
    gestureDesktop: document.querySelector('.maplibregl-desktop-message')?.textContent ?? '',
    gestureTouch: document.querySelector('.maplibregl-mobile-message')?.textContent ?? '',
    // nothing may navigate the host page: every link is an in-frame hash link or opens a new tab
    escapingLinks: [...document.querySelectorAll('a[href]')].filter((l) => !(l.getAttribute('href').startsWith('#') || l.target === '_blank')).map((l) => l.getAttribute('href')),
    playPressed: document.querySelector('.anim-box .play-btn')?.getAttribute('aria-pressed') ?? null,
    counter: document.querySelector('.anim-counter')?.textContent ?? null,
  };
}

function checkEmbedFacts(f, { route, lang, theme, device, label, expectPanelOpen }) {
  const bad = (m) => failures.push(`[${label}] ${m}`);
  if (f.dataEmbed !== '1') bad('html[data-embed] not set');
  if (f.topbar || f.brand) bad('site header is visible');
  if (f.nav) bad('primary nav / mobile tab bar is visible');
  if (!f.bar) bad('embed bar not visible');
  if (f.barBottomGap !== 0) bad(`embed bar not at the bottom edge (gap ${f.barBottomGap})`);
  if (f.theme !== theme) bad(`data-theme=${f.theme}, expected ${theme}`);
  if (f.themePref !== theme) bad(`data-theme-pref=${f.themePref}, expected ${theme}`);
  if (!(lang === 'en' ? /^en/ : /^zh-Hant/).test(f.htmlLang)) bad(`html lang=${f.htmlLang}`);
  if (Object.keys(f.storage).length) bad(`localStorage was written: ${JSON.stringify(f.storage)}`);
  if (f.overflowX > 0) bad(`horizontal overflow ${f.overflowX}px`);
  if (f.escapingLinks.length) bad(`links that could navigate the host: ${f.escapingLinks.join(', ')}`);
  const want = lang === 'en' ? /^Data: Taiwan CDC · updated \d/ : /^資料：衛生福利部疾病管制署｜更新 \d/;
  if (!want.test(f.barText)) bad(`data line wrong: "${f.barText}"`);
  const l = f.link;
  if (!l) return bad('"open full map" link missing');
  if (l.target !== '_blank' || !/\bnoopener\b/.test(l.rel ?? '') || !/\bnoreferrer\b/.test(l.rel ?? '')) bad(`open link target/rel wrong: ${l.target} ${l.rel}`);
  if (l.path !== '/denguemap/' || l.search !== '') bad(`open link should be the plain site URL, got ${l.path}${l.search}`);
  if (!l.text.startsWith(lang === 'en' ? 'Dengue Map' : '登革熱地圖')) bad(`open link text "${l.text}"`);
  const q = new URLSearchParams(l.hash.includes('?') ? l.hash.slice(l.hash.indexOf('?') + 1) : '');
  if (!l.hash.startsWith(`#/${route}`)) bad(`open link points at ${l.hash}, expected #/${route}`);
  if (q.has('embed')) bad(`open link still has embed: ${l.hash}`);
  if (q.get('lang') !== lang) bad(`open link lang=${q.get('lang')}`);
  if (q.get('theme') !== theme) bad(`open link theme=${q.get('theme')}`);
  if (!f.gestureClass) bad('cooperative gestures not enabled');
  if (lang === 'en' ? !/zoom the map/.test(f.gestureDesktop) || !/two fingers/.test(f.gestureTouch) : !/縮放地圖/.test(f.gestureDesktop) || !/兩指/.test(f.gestureTouch)) {
    bad(`gesture help not localised: "${f.gestureDesktop}" / "${f.gestureTouch}"`);
  }
  if (expectPanelOpen !== undefined && f.panelBodyShown !== expectPanelOpen) bad(`panel body shown=${f.panelBodyShown}, expected ${expectPanelOpen} (${device})`);
  if (route === 'imported' && f.playPressed !== 'false' && f.playPressed !== null) bad(`imported animation autoplayed (aria-pressed=${f.playPressed})`);
}

async function embedPass() {
  // 1. Matrix: 3 views × zh/en × light/dark × desktop 800×560 / mobile 390×600, all via URL params only.
  for (const device of Object.keys(EMBED_DEVICES)) {
    for (const theme of ['light', 'dark']) {
      for (const lang of ['zh', 'en']) {
        const ctx = await embedContext(device, { theme, lang });
        const page = await ctx.newPage();
        let label = '';
        watch(page, () => label);
        for (const route of EMBED_ROUTES) {
          label = `embed-${route}-${lang}-${theme}-${device}`;
          await page.goto(`${BASE}?embed=1&theme=${theme}&lang=${lang}#/${route}`, { waitUntil: 'load' });
          await viewReady(page, route).catch(() => failures.push(`[${label}] view did not mount`)); // hash-only goto: same document
          await mapReady(page, label);
          await page.waitForFunction(() => document.querySelector('.embed-data')?.textContent, null, { timeout: 10000 }).catch(() => failures.push(`[${label}] data line empty`));
          await page.waitForTimeout(700);
          const errCards = await page.$$eval('.error-card', (els) => els.map((e) => e.textContent?.trim()));
          if (errCards.length) failures.push(`[${label}] error state shown: ${errCards.join(' | ')}`);
          const facts = await page.evaluate(embedFacts);
          // phones start with the panel collapsed to its title row; 800×560 keeps it open
          checkEmbedFacts(facts, { route, lang, theme, device, label, expectPanelOpen: device !== 'mobile' });
          if (route === 'imported') {
            await page.waitForTimeout(1200);
            const again = await page.evaluate(embedFacts);
            if (again.counter !== facts.counter) failures.push(`[${label}] imported counter moved on its own: "${facts.counter}" -> "${again.counter}"`);
          }
          // the offline-basemap toast is an artifact of this network-less run: keep it out of the screenshots
          await page.evaluate(() => document.querySelectorAll('.toast').forEach((e) => e.remove()));
          await page.screenshot({ path: join(OUT, `${label}.png`) });
          pages++;
        }
        await ctx.close();
      }
    }
  }

  // 2. Interactions inside the embed.
  {
    const theme = 'dark', lang = 'en';
    let label = 'embed-interact';
    // 2a. Params only in the hash query; shareable state keeps them; in-frame navigation re-adds them.
    const ctx = await embedContext('desktop', { theme, lang });
    const page = await ctx.newPage();
    watch(page, () => label);
    try {
      label = 'embed-hash-params';
      await page.goto(`${BASE}#/map?embed=1&theme=dark&lang=en`, { waitUntil: 'load' });
      await viewReady(page, 'map').catch(() => failures.push(`[${label}] map view did not mount`));
      await mapReady(page, label);
      const f0 = await page.evaluate(embedFacts);
      checkEmbedFacts(f0, { route: 'map', lang, theme, device: 'desktop', label, expectPanelOpen: true });
      await page.check('input.seg-input[value="all"]');
      await page.waitForFunction(() => /[?&]type=all(&|$)/.test(location.hash), null, { timeout: 10000 }).catch(() => {}); // asserted below
      const h1 = new URLSearchParams(await page.evaluate(() => location.hash.slice(location.hash.indexOf('?') + 1)));
      for (const [k, v] of [['embed', '1'], ['theme', 'dark'], ['lang', 'en'], ['type', 'all']]) if (h1.get(k) !== v) failures.push(`[${label}] hash lost ${k}=${v} after a control change: ${page.url()}`);
      const href1 = await page.getAttribute('.embed-open', 'href');
      if (!/type=all/.test(href1) || /embed/.test(href1)) failures.push(`[${label}] open link does not follow the state: ${href1}`);
      await page.evaluate(() => { delete document.body.dataset.mapIdle; location.hash = '#/vector'; }); // what an in-frame link click does
      await page.waitForFunction(() => document.body.dataset.viewReady === 'vector' && /embed=1/.test(location.hash), null, { timeout: 20000 })
        .catch(() => failures.push(`[${label}] embed params not restored after in-frame navigation: ${page.url()}`));
      await mapReady(page, label);
      const hash2 = await page.evaluate(() => location.hash);
      if (!/theme=dark/.test(hash2) || !/lang=en/.test(hash2)) failures.push(`[${label}] theme/lang dropped from hash: ${hash2}`);
      if (!/#\/vector/.test(await page.getAttribute('.embed-open', 'href'))) failures.push(`[${label}] open link did not follow the view`);
      // a hostile hash is not reflected anywhere. Start from a fresh, fully mounted document on another route:
      // a view still mounting from the steps above rewrites the hash on mount and can clobber the navigation.
      await page.goto(`${BASE}#/vector?embed=1&theme=dark&lang=en`, { waitUntil: 'load' });
      await page.reload({ waitUntil: 'load' });
      await viewReady(page, 'vector').catch(() => failures.push(`[${label}] vector view did not mount after reload`));
      await mapReady(page, label);
      await page.evaluate(() => { delete document.body.dataset.mapIdle; location.hash = '#/map?embed=1&theme=%3Cimg%20src%3Dx%3E&lang=%22%3E%3Cb%3E&year=%3Cb%3E'; });
      await page.waitForFunction(() => document.body.dataset.route === 'map' && document.body.dataset.viewReady === 'map', null, { timeout: 20000 })
        .catch(async () => failures.push(`[${label}] hostile hash did not route to map: ${JSON.stringify(await page.evaluate(() => [document.body.dataset.route, document.body.dataset.viewReady, location.hash]))}`));
      await mapReady(page, label);
      const hostile = await page.evaluate(() => ({ hash: location.hash, html: document.documentElement.outerHTML.includes('<img src=x') }));
      if (/img|%3C|%22/i.test(hostile.hash) || hostile.html) failures.push(`[${label}] hostile param reflected: ${hostile.hash}`);
      pages++;
    } catch (e) {
      failures.push(`[${label}] ${e.message}`);
    }
    await ctx.close();
  }
  {
    // 2b. Search params + view params in the hash (the documented iframe form).
    const label = 'embed-search-params';
    const ctx = await embedContext('desktop', { theme: 'dark', lang: 'en' });
    const page = await ctx.newPage();
    watch(page, () => label);
    try {
      await page.goto(`${BASE}?embed=1&theme=dark&lang=en#/vector?county=64000`, { waitUntil: 'load' });
      await mapReady(page, label);
      const f = await page.evaluate(embedFacts);
      checkEmbedFacts(f, { route: 'vector', lang: 'en', theme: 'dark', device: 'desktop', label, expectPanelOpen: true });
      if (!/county=64000/.test(f.link?.hash ?? '')) failures.push(`[${label}] open link lost the view state: ${f.link?.hash}`);
      if (!/embed=1/.test(page.url().split('#')[0])) failures.push(`[${label}] search params were removed from the URL: ${page.url()}`);
      pages++;
    } catch (e) {
      failures.push(`[${label}] ${e.message}`);
    }
    await ctx.close();
  }
  {
    // 2c. Compact panel in a short iframe (< 560 px): title row only, tap to open. Plus Play works on demand.
    const label = 'embed-compact';
    const ctx = await embedContext({ viewport: { width: 800, height: 480 }, deviceScaleFactor: 1, isMobile: false, hasTouch: false }, { theme: 'light', lang: 'zh' });
    const page = await ctx.newPage();
    watch(page, () => label);
    try {
      await page.goto(`${BASE}?embed=1&theme=light&lang=zh#/map`, { waitUntil: 'load' });
      await mapReady(page, label);
      if ((await page.evaluate(embedFacts)).panelBodyShown !== false) failures.push(`[${label}] panel should start collapsed in a short iframe`);
      await page.evaluate(() => document.querySelectorAll('.toast').forEach((e) => e.remove()));
      await page.screenshot({ path: join(OUT, 'embed-map-compact-zh-light-800x480.png') });
      await page.click('.sheet-handle');
      await page.waitForTimeout(300);
      if ((await page.evaluate(embedFacts)).panelBodyShown !== true) failures.push(`[${label}] panel did not open on tap`);
      await page.screenshot({ path: join(OUT, 'embed-map-compact-open-zh-light-800x480.png') });
      // imported: no autoplay, but the user's Play button works
      await page.goto(`${BASE}?embed=1&theme=light&lang=zh#/imported`, { waitUntil: 'load' });
      await mapReady(page, label);
      await page.click('.sheet-handle');
      if ((await page.getAttribute('.anim-box .play-btn', 'aria-pressed')) !== 'false') failures.push(`[${label}] imported autoplayed`);
      await page.click('.anim-box .play-btn');
      await page.waitForTimeout(600);
      if ((await page.getAttribute('.anim-box .play-btn', 'aria-pressed')) !== 'true') failures.push(`[${label}] Play did not start the animation`);
      await page.click('.anim-box .play-btn');
      pages++;
    } catch (e) {
      failures.push(`[${label}] ${e.message}`);
    }
    await ctx.close();
  }
  {
    // 2d. Not embed: invalid values are ignored; an explicit ?theme= applies once and is never saved.
    const label = 'embed-negative';
    const ctx = await browser.newContext({ ...DEVICES.desktop, colorScheme: 'light', reducedMotion: 'reduce' });
    await prepare(ctx);
    const page = await ctx.newPage();
    watch(page, () => label);
    try {
      await page.goto(`${BASE}?embed=yes&theme=blue&lang=fr#/map`, { waitUntil: 'load' });
      await page.waitForFunction(() => document.body.dataset.ready === '1');
      let f = await page.evaluate(() => ({ embed: document.documentElement.dataset.embed ?? null, theme: document.documentElement.dataset.theme, topbar: getComputedStyle(document.querySelector('.topbar')).display, bar: !!document.querySelector('.embed-bar'), coop: !!document.querySelector('.maplibregl-cooperative-gestures') }));
      if (f.embed || f.theme !== 'light' || f.topbar === 'none' || f.bar || f.coop) failures.push(`[${label}] invalid params changed behaviour: ${JSON.stringify(f)}`);
      await page.goto(`${BASE}?theme=dark#/about`, { waitUntil: 'load' });
      await page.waitForFunction(() => document.body.dataset.ready === '1');
      await page.reload();
      await page.waitForFunction(() => document.body.dataset.ready === '1');
      f = await page.evaluate(() => ({ theme: document.documentElement.dataset.theme, topbar: getComputedStyle(document.querySelector('.topbar')).display, store: Object.keys(localStorage).filter((k) => k.startsWith('denguemap.')) }));
      if (f.theme !== 'dark' || f.topbar === 'none') failures.push(`[${label}] ?theme=dark outside embed: ${JSON.stringify(f)}`);
      if (f.store.length) failures.push(`[${label}] ?theme= was persisted outside embed: ${f.store.join(',')}`);
      pages++;
    } catch (e) {
      failures.push(`[${label}] ${e.message}`);
    }
    await ctx.close();
  }

  // 3. A real cross-origin iframe on a fake host page: loads, and plain wheel scrolling is not hijacked.
  {
    const label = 'embed-iframe';
    const ctx = await embedContext({ viewport: { width: 1000, height: 700 }, deviceScaleFactor: 1, isMobile: false, hasTouch: false }, { theme: 'dark', lang: 'zh' });
    // Two distinct fake origins (host.test embeds app.test); app.test is proxied to the local preview server.
    // (The proxy also sidesteps Chromium's private-network checks for a public page framing localhost.)
    const APP = 'http://app.test/denguemap/';
    await ctx.route('http://app.test/**', async (r) => {
      const u = new URL(r.request().url());
      await r.fulfill({ response: await r.fetch({ url: `http://localhost:${PORT}${u.pathname}${u.search}` }) });
    });
    const src = `${APP}?embed=1&theme=dark&lang=zh#/map`;
    const hostHtml = `<!doctype html><html lang="en"><meta charset="utf-8"><title>Host</title><body style="margin:0;font:16px system-ui;background:#fff;color:#111">
<h1 style="margin:0;padding:24px">Taiwan CDC prototype (fake host)</h1><p style="height:240px;padding:0 24px">Intro text above the map.</p>
<iframe id="dm" src="${src}" title="登革熱病例地圖" loading="lazy" referrerpolicy="strict-origin-when-cross-origin" allow="fullscreen" style="display:block;width:800px;height:560px;border:0;margin:0 24px"></iframe>
<p style="height:1400px;padding:0 24px">Text below the map.</p></body></html>`;
    await ctx.route('http://host.test/**', (r) => r.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: hostHtml }));
    const page = await ctx.newPage();
    watch(page, () => label);
    try {
      await page.goto('http://host.test/', { waitUntil: 'load' });
      await page.evaluate(() => document.getElementById('dm').scrollIntoView({ block: 'start' }));
      // loading="lazy": the iframe starts navigating once it is near the viewport, so poll for its frame
      let frame;
      for (let i = 0; i < 200 && !frame; i++) {
        frame = page.frames().find((f) => f.url().startsWith(APP));
        if (!frame) await page.waitForTimeout(100);
      }
      if (!frame) throw new Error('iframe did not navigate to the map');
      await mapReady(frame, label);
      const f = await frame.evaluate(embedFacts);
      checkEmbedFacts(f, { route: 'map', lang: 'zh', theme: 'dark', device: 'desktop', label, expectPanelOpen: true });
      await frame.evaluate(() => document.querySelectorAll('.toast').forEach((e) => e.remove()));
      await page.screenshot({ path: join(OUT, 'embed-iframe-host-dark.png') });
      const zoom = async () => Number(await frame.evaluate(() => document.body.dataset.mapZoom));
      const box = await (await page.$('#dm')).boundingBox();
      // aim at the map area to the right of the panel
      await page.mouse.move(box.x + box.width - 120, box.y + box.height / 2);
      const z0 = await zoom();
      const y0 = await page.evaluate(() => scrollY);
      await page.mouse.wheel(0, -300); // scroll "up": the map must not zoom, the host page scrolls instead
      await page.waitForTimeout(1500);
      const z1 = await zoom();
      const y1 = await page.evaluate(() => scrollY);
      if (Math.abs(z1 - z0) > 0.01) failures.push(`[${label}] plain wheel zoomed the map (${z0} -> ${z1})`);
      if (!(y1 < y0)) failures.push(`[${label}] plain wheel did not scroll the host page (scrollY ${y0} -> ${y1})`);
      // positive control: Ctrl + wheel does zoom
      await page.evaluate(() => document.getElementById('dm').scrollIntoView({ block: 'start' }));
      await page.mouse.move(box.x + box.width - 120, (await (await page.$('#dm')).boundingBox()).y + box.height / 2);
      await page.keyboard.down('Control');
      await page.mouse.wheel(0, -400);
      await page.keyboard.up('Control');
      await frame.waitForFunction((z) => Math.abs(Number(document.body.dataset.mapZoom) - z) > 0.2, z1, { timeout: 8000 })
        .catch(() => failures.push(`[${label}] Ctrl + wheel did not zoom the map (zoom stayed ${z1})`));
      pages++;
    } catch (e) {
      failures.push(`[${label}] ${e.message}`);
    }
    await ctx.close();
  }
  console.log('embed pass done');
}

// ---------------------------------------------------------------------------------------------
// postMessage bridge (docs/embedding.md §3, src/lib/bridge.ts). The production allowlist holds the real
// prototype origin, so the host page is served AT https://ancientsky.github.io/new_cdc_prototype/ by route
// interception (a genuine allowlisted origin; nothing test-only ships). The map runs on a second origin
// (https://app.test, proxied to the preview server), and https://evil.test plays a foreign host.
// ---------------------------------------------------------------------------------------------
async function bridgePass() {
  const HOST = 'https://ancientsky.github.io/new_cdc_prototype/dengue/';
  const EVIL = 'https://evil.test/dengue/';
  const APP = 'https://app.test/denguemap/';
  const src = `${APP}?embed=1&theme=light&lang=zh#/map`;
  // The host page as the prototype would write it: listen only to our iframe, record every message.
  const hostHtml = `<!doctype html><html lang="zh-Hant"><meta charset="utf-8"><title>Host</title><body style="margin:0">
<h1 style="margin:0;padding:16px">CDC prototype (bridge test host)</h1>
<iframe id="dm" src="${src}" title="登革熱病例地圖" style="display:block;width:900px;height:600px;border:0"></iframe>
<script>
  window.__msgs = [];
  window.__other = [];
  const frame = document.getElementById('dm');
  window.addEventListener('message', (e) => {
    if (e.source !== frame.contentWindow) return;
    if (e.origin === 'https://app.test' && e.data && typeof e.data.type === 'string' && e.data.type.startsWith('denguemap:')) window.__msgs.push(e.data);
    else window.__other.push({ origin: e.origin, data: e.data });
  });
  window.__send = (msg) => frame.contentWindow.postMessage(msg, 'https://app.test');
</script></body></html>`;
  const ctx = await embedContext({ viewport: { width: 1000, height: 700 }, deviceScaleFactor: 1, isMobile: false, hasTouch: false }, { theme: 'light', lang: 'zh' });
  await ctx.route('https://app.test/**', async (r) => {
    const u = new URL(r.request().url());
    await r.fulfill({ response: await r.fetch({ url: `http://localhost:${PORT}${u.pathname}${u.search}` }) });
  });
  await ctx.route('https://ancientsky.github.io/new_cdc_prototype/**', (r) => r.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: hostHtml }));
  await ctx.route('https://evil.test/**', (r) => r.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: hostHtml }));
  const states = (page) => page.evaluate(() => window.__msgs.filter((m) => m.type === 'denguemap:state'));
  const heights = (page) => page.evaluate(() => window.__msgs.filter((m) => m.type === 'denguemap:height'));
  const lastState = async (page) => (await states(page)).at(-1) ?? null;
  const waitState = (page, pred, label, what) => page.waitForFunction(new Function('m', `return window.__msgs.some((m) => m.type === 'denguemap:state' && (${pred}))`), null, { timeout: 15000 })
    .then(() => true, () => (failures.push(`[${label}] host never received ${what}`), false));
  async function open(url, label) {
    const page = await ctx.newPage();
    watch(page, () => label);
    await page.goto(url, { waitUntil: 'load' });
    let frame;
    for (let i = 0; i < 200 && !frame; i++) {
      frame = page.frames().find((f) => f.url().startsWith(APP));
      if (!frame) await page.waitForTimeout(100);
    }
    if (!frame) throw new Error('iframe did not navigate to the map');
    await mapReady(frame, label);
    return { page, frame };
  }

  // a. allowlisted host: initial state, set → county changes without reload, reply; invalid sets ignored.
  {
    const label = 'bridge-allowed';
    try {
      const { page, frame } = await open(HOST, label);
      await waitState(page, "m.view === 'map' && m.county === null && m.caseType === 'local'", label, 'the initial state');
      if ((await states(page)).length !== 1) failures.push(`[${label}] initial state sent ${(await states(page)).length} times`);
      await frame.evaluate(() => { window.__noReload = 1; });
      const n0 = (await states(page)).length;
      await page.evaluate(() => window.__send({ type: 'denguemap:set', county: '64000' }));
      if (await waitState(page, "m.county === '64000' && m.view === 'map'", label, 'state after set')) {
        await viewReady(frame, 'map').catch(() => failures.push(`[${label}] map view did not remount after set`));
        const f = await frame.evaluate(() => ({
          kept: window.__noReload === 1, hash: location.hash, search: location.search,
          link: document.querySelector('.embed-open')?.getAttribute('href') ?? '',
          sel: document.querySelector('select:has(option[value="64000"])')?.value ?? null,
        }));
        if (!f.kept) failures.push(`[${label}] the iframe reloaded on set`);
        if (!/county=64000/.test(f.hash) || !/embed=1/.test(f.search + f.hash)) failures.push(`[${label}] hash did not follow the set: ${f.search}${f.hash}`);
        if (!/county=64000/.test(f.link) || /embed=1/.test(f.link)) failures.push(`[${label}] open link did not follow the set: ${f.link}`);
        if (f.sel !== '64000') failures.push(`[${label}] county control shows ${f.sel}`);
      }
      // Re-sending the same county still gets a reply (the host learns the state), but changes nothing.
      const n1 = (await states(page)).length;
      if (n1 - n0 !== 1) failures.push(`[${label}] expected one state reply for one set, got ${n1 - n0}`);
      await page.evaluate(() => window.__send({ type: 'denguemap:set', county: '64000' }));
      await page.waitForFunction((n) => window.__msgs.filter((m) => m.type === 'denguemap:state').length > n, n1, { timeout: 5000 })
        .catch(() => failures.push(`[${label}] no reply to a repeated set`));
      // Invalid payloads from the allowlisted parent: silently ignored, no reply.
      const n2 = (await states(page)).length;
      for (const bad of [{ type: 'denguemap:set', county: '99999' }, { type: 'denguemap:set', county: '6400' }, { type: 'denguemap:set' }, { type: 'denguemap:set', county: '63000', extra: 1 },
        { type: 'denguemap:SET', county: '63000' }, 'denguemap:set', JSON.stringify({ type: 'denguemap:set', county: '63000' })]) {
        await page.evaluate((m) => window.__send(m), bad);
      }
      await page.waitForTimeout(800);
      if ((await states(page)).length !== n2) failures.push(`[${label}] invalid set got a reply`);
      if (!/county=64000/.test(await frame.evaluate(() => location.hash))) failures.push(`[${label}] invalid set changed the county: ${await frame.evaluate(() => location.hash)}`);
      // null = national
      await page.evaluate(() => window.__send({ type: 'denguemap:set', county: null }));
      await page.waitForFunction(() => window.__msgs.at(-1)?.type === 'denguemap:state' && window.__msgs.at(-1).county === null, null, { timeout: 15000 })
        .catch(() => failures.push(`[${label}] set county=null did not clear the county`));
      await viewReady(frame, 'map').catch(() => {});
      if (/county=/.test(await frame.evaluate(() => location.hash))) failures.push(`[${label}] county still in hash after null`);

      // c. the user changes county inside the iframe → the host hears about it; no height on map pages.
      await mapReady(frame, label);
      await frame.selectOption('select:has(option[value="67000"])', '67000');
      await waitState(page, "m.county === '67000' && m.view === 'map'", label, 'state after the in-frame county change');
      await frame.check('input.seg-input[value="all"]');
      await waitState(page, "m.county === '67000' && m.caseType === 'all'", label, 'state after the in-frame type change');
      if ((await heights(page)).length) failures.push(`[${label}] height sent on a map page`);

      // Content page: view change reported, height sent (integer px), set applies to its county filter.
      await frame.evaluate(() => { location.hash = '#/trends?embed=1&theme=light&lang=zh'; });
      await viewReady(frame, 'trends').catch(() => failures.push(`[${label}] trends did not mount`));
      await waitState(page, "m.view === 'trends'", label, 'state for #/trends');
      await page.waitForFunction(() => window.__msgs.some((m) => m.type === 'denguemap:height'), null, { timeout: 8000 })
        .catch(() => failures.push(`[${label}] no height message on #/trends`));
      const hs = await heights(page);
      if (hs.some((m) => !Number.isInteger(m.px) || m.px < 200)) failures.push(`[${label}] bad height messages: ${JSON.stringify(hs)}`);
      await page.evaluate(() => window.__send({ type: 'denguemap:set', county: '64000' }));
      await waitState(page, "m.view === 'trends' && m.county === '64000'", label, 'state after set on #/trends');
      if (!(await frame.evaluate(() => window.__noReload === 1))) failures.push(`[${label}] the iframe reloaded`);
      // A view without a county (imported): the set is acknowledged but ignored.
      await frame.evaluate(() => { location.hash = '#/about?embed=1&theme=light&lang=zh'; });
      await viewReady(frame, 'about').catch(() => {});
      await waitState(page, "m.view === 'about'", label, 'state for #/about');
      const nA = (await states(page)).length;
      await page.evaluate(() => window.__send({ type: 'denguemap:set', county: '63000' }));
      await page.waitForFunction((n) => window.__msgs.filter((m) => m.type === 'denguemap:state').length > n, nA, { timeout: 5000 }).catch(() => {});
      const la = await lastState(page);
      if (la?.view !== 'about' || la.county !== null || /county=/.test(await frame.evaluate(() => location.hash))) failures.push(`[${label}] set on #/about changed something: ${JSON.stringify(la)}`);
      const other = await page.evaluate(() => window.__other);
      if (other.length) failures.push(`[${label}] unexpected messages: ${JSON.stringify(other).slice(0, 200)}`);
      await page.screenshot({ path: join(OUT, 'bridge-host.png') });
      pages++;
      await page.close();
    } catch (e) {
      failures.push(`[${label}] ${e.message}`);
    }
  }

  // b. foreign host: its messages change nothing, and the map tells it nothing.
  {
    const label = 'bridge-foreign';
    try {
      const { page, frame } = await open(EVIL, label);
      await page.evaluate(() => window.__send({ type: 'denguemap:set', county: '64000' }));
      await page.waitForTimeout(1500);
      const hash = await frame.evaluate(() => location.hash);
      if (/county=/.test(hash)) failures.push(`[${label}] a foreign origin changed the county: ${hash}`);
      await frame.selectOption('select:has(option[value="67000"])', '67000');
      await page.waitForTimeout(800);
      const got = await page.evaluate(() => [...window.__msgs, ...window.__other]);
      if (got.length) failures.push(`[${label}] the map posted to a foreign host: ${JSON.stringify(got).slice(0, 200)}`);
      pages++;
      await page.close();
    } catch (e) {
      failures.push(`[${label}] ${e.message}`);
    }
  }
  await ctx.close();
  console.log('bridge pass done');
}

// ---------------------------------------------------------------------------------------------
// Period selector, cross-year periods, day-by-day playback, old links, year rollover (map view).
// ---------------------------------------------------------------------------------------------
const DATA_ROOT = DATA_DIR ?? join(ROOT, 'public', 'data');
const epochDayOf = (iso) => Math.round(Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10)) / 86400000);
/** Independent re-computation of the recency buckets the map should draw (type=all, all counties). */
async function expectedRecency(fromIso, toIso, refIso) {
  const { readFile } = await import('node:fs/promises');
  const last = new Map();
  for (let y = +fromIso.slice(0, 4); y <= +toIso.slice(0, 4); y++) {
    let f;
    try { f = JSON.parse(await readFile(join(DATA_ROOT, 'cases', `${y}.json`), 'utf8')); } catch { continue; }
    const base = epochDayOf(`${y}-01-01`) - 1;
    for (const [d, p, , n] of f.c) {
      const day = base + d;
      if (n <= 0 || day < epochDayOf(fromIso) || day > epochDayOf(toIso)) continue;
      const key = `${f.pts[p][0]},${f.pts[p][1]}`;
      last.set(key, Math.max(last.get(key) ?? -Infinity, day));
    }
  }
  const rec = [0, 0, 0, 0];
  const ref = epochDayOf(refIso);
  for (const d of last.values()) {
    const a = Math.max(0, ref - d);
    rec[a <= 7 ? 0 : a <= 14 ? 1 : a <= 30 ? 2 : 3]++;
  }
  return rec.join(',');
}

async function periodPass() {
  const fmtBadge = (iso) => iso.replaceAll('-', '/');
  const hashParams = (page) => page.evaluate(() => Object.fromEntries(new URLSearchParams(location.hash.slice(location.hash.indexOf('?') + 1))));
  const facts = (page) => page.evaluate(() => {
    const rl = document.querySelector('.result-line');
    return {
      preset: document.querySelector('.period-field select')?.value, hint: document.querySelector('.period-hint')?.textContent ?? '',
      range: document.querySelector('.range-vals')?.textContent ?? '', result: rl?.textContent ?? '', n: Number(rl?.dataset.n ?? -1), rec: rl?.dataset.rec ?? '', ref: rl?.dataset.ref ?? '',
      badge: document.querySelector('.date-badge-date')?.textContent ?? '', badgeShown: !document.querySelector('.date-badge')?.hidden,
      playing: document.querySelector('.play-btn')?.getAttribute('aria-pressed'), errors: document.querySelectorAll('.error-card').length,
      overflowX: document.documentElement.scrollWidth - innerWidth,
    };
  });
  const settle = async (page, label) => {
    await page.waitForFunction(() => document.body.dataset.mapIdle === '1' && !document.querySelector('.inline-status.busy') && document.querySelector('.result-line')?.dataset.rec, null, { timeout: 20000 })
      .catch(() => failures.push(`[${label}] map not settled`));
    await page.waitForTimeout(250);
  };
  const ctx = await browser.newContext({ ...DEVICES.desktop, colorScheme: 'light', locale: 'en-US', timezoneId: 'Asia/Taipei', reducedMotion: 'reduce' });
  await ctx.addInitScript(() => { try { localStorage.setItem('denguemap.lang', 'zh'); localStorage.setItem('denguemap.theme', 'light'); } catch {} });
  await prepare(ctx);
  const page = await ctx.newPage();
  let label = 'period';
  watch(page, () => label);
  try {
    // 1. presets
    label = 'period-presets';
    await page.goto(`${BASE}#/map?type=all`, { waitUntil: 'load' });
    await settle(page, label);
    const def = await facts(page);
    if (!['ytd', 'py'].includes(def.preset)) failures.push(`[${label}] default period is ${def.preset}`);
    if (def.playing !== 'false') failures.push(`[${label}] playback started on its own (reduced motion)`);
    for (const preset of ['90d', '12m', 'py', 'year', 'custom', 'ytd']) {
      await page.selectOption('.period-field select', preset);
      await settle(page, label);
      const f = await facts(page);
      const q = await hashParams(page);
      const want = preset === def.preset ? undefined : preset;
      if (q.p !== want) failures.push(`[${label}] ${preset}: URL p=${q.p}`);
      if (!/（\d+ 天）/.test(f.hint)) failures.push(`[${label}] ${preset}: period hint "${f.hint}"`);
      if (f.errors || f.n < 0 || !f.result) failures.push(`[${label}] ${preset}: ${JSON.stringify(f)}`);
      if (preset === '90d' && !/（90 天）/.test(f.hint)) failures.push(`[${label}] 90d spans "${f.hint}"`);
      if (preset === 'year') {
        if (!(await page.isVisible('.year-field select'))) failures.push(`[${label}] year select hidden`);
        await page.selectOption('.year-field select', '2015');
        await settle(page, label);
        const y = await hashParams(page);
        if (y.p !== 'year' || y.year !== '2015' || !/2015年1月1日 – 2015年12月31日/.test((await facts(page)).hint)) failures.push(`[${label}] year 2015: ${JSON.stringify(y)}`);
      }
    }
    // 2. custom cross-year period through the date inputs
    label = 'period-custom';
    await page.selectOption('.period-field select', 'custom');
    await settle(page, label);
    await page.fill('.date-input >> nth=0', '2025-12-01');
    await settle(page, label);
    await page.fill('.date-input >> nth=1', '2026-01-31');
    await settle(page, label);
    let q = await hashParams(page);
    let f = await facts(page);
    if (q.p !== 'custom' || q.start !== '2025-12-01' || q.end !== '2026-01-31') failures.push(`[${label}] URL ${JSON.stringify(q)}`);
    if (!/2025年12月1日.*2026年1月31日/.test(f.range) || !/（62 天）/.test(f.hint)) failures.push(`[${label}] range "${f.range}" / hint "${f.hint}"`);
    if (f.n <= 0 || !/全部病例共 [\d,]+ 例/.test(f.result)) failures.push(`[${label}] no cases across the year boundary: ${f.result}`);
    if (f.rec !== await expectedRecency('2025-12-01', '2026-01-31', f.ref)) failures.push(`[${label}] recency buckets ${f.rec} != expected (ref ${f.ref})`);
    // an end date beyond the data and a > 3-year span are corrected
    await page.fill('.date-input >> nth=0', '2010-01-01');
    await settle(page, label);
    f = await facts(page);
    if (!/最長 3 年/.test(f.hint)) failures.push(`[${label}] 3-year cap not explained: "${f.hint}"`);
    await page.fill('.date-input >> nth=0', '2025-12-01');
    await settle(page, label);
    await page.screenshot({ path: join(OUT, 'period-custom-zh-light.png') });

    // 3. playback: start fixed at Dec 1, the current date advances one day per tick, colours follow it
    label = 'period-play';
    await page.selectOption('.play-row select', '1');
    await page.click('.play-btn');
    const seen = [];
    for (let i = 0; i < 14; i++) {
      await page.waitForTimeout(140);
      seen.push((await facts(page)).badge);
    }
    await page.click('.play-btn'); // pause
    await page.waitForTimeout(300);
    f = await facts(page);
    q = await hashParams(page);
    const days = seen.map((b) => epochDayOf(b.replaceAll('/', '-')));
    const steps = days.slice(1).map((d, i) => d - days[i]);
    if (steps.some((s) => s < 0) || Math.max(...steps) > 4 || days.at(-1) - days[0] < 6) failures.push(`[${label}] badge did not advance day by day: ${seen.join(' ')}`);
    if (!seen.every((b) => b >= '2025/12/01' && b <= '2026/01/31')) failures.push(`[${label}] badge outside the period: ${seen.join(' ')}`);
    if (q.from || !q.to || q.p !== 'custom') failures.push(`[${label}] paused URL should keep the start and carry the current date: ${JSON.stringify(q)}`);
    if (f.badge !== fmtBadge(q.to ?? '') || f.ref !== q.to) failures.push(`[${label}] badge ${f.badge} / ref ${f.ref} != play date ${q.to}`);
    if (!/^2025年12月1日/.test(f.range)) failures.push(`[${label}] window start moved: ${f.range}`);
    if (f.rec !== await expectedRecency('2025-12-01', q.to, q.to)) failures.push(`[${label}] colours do not follow the play date ${q.to}: ${f.rec}`);
    await page.screenshot({ path: join(OUT, 'period-play-zh-light.png') });
    // resume: continues from the paused date
    await page.click('.play-btn');
    await page.waitForTimeout(900);
    await page.click('.play-btn');
    await page.waitForTimeout(300);
    const q2 = await hashParams(page);
    const f2 = await facts(page);
    if (!(q2.to > q.to)) failures.push(`[${label}] resume did not continue: ${q.to} -> ${q2.to}`);
    if (f2.rec !== await expectedRecency('2025-12-01', q2.to, q2.to)) failures.push(`[${label}] colours after resume ${f2.rec}`);
    // stop restores the full period
    await page.click('button[aria-label^="停止"]');
    await settle(page, label);
    q = await hashParams(page);
    if (q.from || q.to || q.start !== '2025-12-01' || q.end !== '2026-01-31') failures.push(`[${label}] stop did not restore the period: ${JSON.stringify(q)}`);

    // 4. old links (year + day-of-year) are translated and rewritten
    label = 'period-old-link';
    await page.goto('about:blank');
    await page.goto(`${BASE}#/map?year=2015&from=150&to=300&type=all`, { waitUntil: 'load' });
    await settle(page, label);
    q = await hashParams(page);
    f = await facts(page);
    if (q.p !== 'year' || q.year !== '2015' || q.from !== '2015-05-30' || q.to !== '2015-10-27') failures.push(`[${label}] old link → ${JSON.stringify(q)}`);
    if (f.preset !== 'year' || !/5\/30.*10\/27/.test(f.range) || f.n <= 0) failures.push(`[${label}] ${JSON.stringify(f)}`);
    await page.goto('about:blank');
    await page.goto(`${BASE}#/map?from=10&to=20`, { waitUntil: 'load' });
    await settle(page, label);
    q = await hashParams(page);
    const latestYear = String(JSON.parse((await import('node:fs')).readFileSync(join(DATA_ROOT, 'manifest.json'), 'utf8')).years.at(-1));
    if (q.p !== 'year' || q.year !== latestYear || q.from !== `${latestYear}-01-10` || q.to !== `${latestYear}-01-20`) failures.push(`[${label}] old link without year → ${JSON.stringify(q)}`);
    pages++;
  } catch (e) {
    failures.push(`[${label}] ${e.message}`);
  }
  await ctx.close();

  // 5. mobile: the period control (select + date inputs) fits a 390 px phone, zh/en × light/dark
  for (const [lang, theme] of [['zh', 'light'], ['en', 'dark']]) {
    const label = `period-mobile-${lang}-${theme}`;
    const mctx = await browser.newContext({ ...DEVICES.mobile, colorScheme: theme, timezoneId: 'Asia/Taipei', reducedMotion: 'reduce' });
    await mctx.addInitScript(([th, lg]) => { try { localStorage.setItem('denguemap.theme', th); localStorage.setItem('denguemap.lang', lg); } catch {} }, [theme, lang]);
    await prepare(mctx);
    const mp = await mctx.newPage();
    watch(mp, () => label);
    try {
      await mp.goto(`${BASE}#/map?p=custom&start=2025-12-01&end=2026-01-31&type=all`, { waitUntil: 'load' });
      await settle(mp, label);
      await mp.click('.sheet-handle');
      await mp.waitForTimeout(400);
      await mp.evaluate(() => document.querySelector('.period-field')?.scrollIntoView({ block: 'start' }));
      const boxes = await mp.$$eval('.period-field select, .date-input', (els) => els.map((e) => { const r = e.getBoundingClientRect(); return [r.left, r.right, r.height]; }));
      if (boxes.length !== 3 || boxes.some(([l, r, h]) => l < 0 || r > 390 || h < 32)) failures.push(`[${label}] period controls do not fit: ${JSON.stringify(boxes)}`);
      if ((await facts(mp)).overflowX > 0) failures.push(`[${label}] horizontal overflow`);
      await mp.fill('.date-input >> nth=1', '2026-01-15');
      await settle(mp, label);
      if ((await hashParams(mp)).end !== '2026-01-15') failures.push(`[${label}] date input did not apply on mobile`);
      await mp.evaluate(() => document.querySelectorAll('.toast').forEach((e) => e.remove()));
      await mp.screenshot({ path: join(OUT, `period-mobile-${lang}-${theme}.png`) });
      pages++;
    } catch (e) {
      failures.push(`[${label}] ${e.message}`);
    }
    await mctx.close();
  }

  // 6. embed mode carries period params (hash and "open full map" link)
  {
    const label = 'period-embed';
    const ectx = await embedContext('desktop', { theme: 'dark', lang: 'en' });
    const ep = await ectx.newPage();
    watch(ep, () => label);
    try {
      await ep.goto(`${BASE}?embed=1&theme=dark&lang=en#/map?p=custom&start=2025-12-01&end=2026-01-31`, { waitUntil: 'load' });
      await mapReady(ep, label);
      await settle(ep, label);
      const fe = await ep.evaluate(embedFacts);
      checkEmbedFacts(fe, { route: 'map', lang: 'en', theme: 'dark', device: 'desktop', label, expectPanelOpen: true });
      if (!/p=custom&start=2025-12-01&end=2026-01-31/.test(fe.link?.hash ?? '')) failures.push(`[${label}] open link lost the period: ${fe.link?.hash}`);
      if ((await facts(ep)).preset !== 'custom') failures.push(`[${label}] period not applied in embed`);
      await ep.selectOption('.period-field select', '90d');
      await settle(ep, label);
      // embed/theme/lang stay in the ?query (never rewritten); the hash carries the new period
      if (!/\?embed=1&theme=dark&lang=en#\/map\?p=90d/.test(ep.url())) failures.push(`[${label}] URL after period change: ${ep.url()}`);
      await ep.goto(`${BASE}#/map?embed=1&lang=zh&year=2015&from=150`, { waitUntil: 'load' });
      await mapReady(ep, label);
      await settle(ep, label);
      const h = await ep.evaluate(() => location.hash);
      if (!/embed=1/.test(h) || !/p=year&year=2015/.test(h) || !/from=2015-05-30/.test(h)) failures.push(`[${label}] hash-embed old link: ${h}`);
      pages++;
    } catch (e) {
      failures.push(`[${label}] ${e.message}`);
    }
    await ectx.close();
  }

  // 7. year rollover: browser clock 2027-01-03 (Taipei), manifest lists 2027 with an empty cases/2027.json,
  //    the latest onset is still in 2026. Default = Jan 1 last year → today; "this year" is empty, not an error.
  {
    const label = 'period-rollover-2027';
    const rctx = await browser.newContext({ ...DEVICES.desktop, colorScheme: 'light', timezoneId: 'Asia/Taipei', reducedMotion: 'reduce' });
    await rctx.addInitScript(() => { try { localStorage.setItem('denguemap.lang', 'zh'); } catch {} });
    await prepare(rctx);
    await rctx.route(/\/denguemap\/data\/manifest\.json/, async (r) => {
      const res = await r.fetch();
      const m = await res.json();
      m.years = [...m.years.filter((y) => y < 2027), 2027];
      m.latestOnset = m.latestOnset > '2026-12-31' ? '2026-12-30' : m.latestOnset;
      await r.fulfill({ response: res, json: m });
    });
    await rctx.route(/\/denguemap\/data\/cases\/2027\.json/, (r) => r.fulfill({ status: 200, contentType: 'application/json', body: '{"year":2027,"pts":[],"c":[]}' }));
    const rp = await rctx.newPage();
    await rp.clock.setFixedTime(new Date('2027-01-03T04:00:00Z'));
    watch(rp, () => label);
    try {
      await rp.goto(`${BASE}#/map`, { waitUntil: 'load' });
      await settle(rp, label);
      let fr = await facts(rp);
      if (fr.preset !== 'py' || !/2026年1月1日 – 2027年1月3日/.test(fr.hint) || !/1 月預設/.test(fr.hint)) failures.push(`[${label}] January default: ${JSON.stringify(fr)}`);
      if (fr.badge !== '2027/01/03' || fr.errors) failures.push(`[${label}] badge/error: ${JSON.stringify(fr)}`);
      if ((await rp.evaluate(() => location.hash)) !== '#/map') failures.push(`[${label}] default state should keep a bare URL`);
      await rp.screenshot({ path: join(OUT, 'period-rollover-2027-default.png') });
      await rp.selectOption('.period-field select', 'ytd');
      await settle(rp, label);
      fr = await facts(rp);
      if (fr.n !== 0 || !/尚無病例資料/.test(fr.result) || fr.errors) failures.push(`[${label}] empty new year: ${JSON.stringify(fr)}`);
      await rp.screenshot({ path: join(OUT, 'period-rollover-2027-ytd.png') });
      for (const route of ['vector', 'trends', 'imported', 'clusters', 'about']) {
        await rp.goto(`${BASE}#/${route}`, { waitUntil: 'load' });
        await viewReady(rp, route); // hash-only goto: same document, so data-ready is still set from the previous view
        await rp.waitForTimeout(1200);
        const n = await rp.$$eval('.error-card', (els) => els.length);
        if (n) failures.push(`[${label}] ${route} shows an error state in 2027`);
      }
      pages++;
    } catch (e) {
      failures.push(`[${label}] ${e.message}`);
    }
    await rctx.close();
  }
  console.log('period pass done');
}
// ---------------------------------------------------------------------------------------------
// Layout stability (Lighthouse CLS): fresh loads of the map views with the data files held back for a moment,
// so the panel shell, the KPI skeleton and the map controls paint first and the data arrives afterwards.
// Sums layout-shift entries (without recent input) after the view has mounted and again once the data and
// the map have settled. Budget 0.05 (Lighthouse "good" is 0.1).
// ---------------------------------------------------------------------------------------------
const CLS_BUDGET = 0.05;
async function clsPass() {
  const cases = [
    ...['map', 'clusters', 'vector', 'imported'].map((route) => ({ route, device: 'mobile' })),
    { route: 'map', device: 'desktop' },
  ];
  for (const { route, device } of cases) {
    for (const theme of ['light', 'dark']) {
      const label = `cls-${route}-${device}-${theme}`;
      const ctx = await browser.newContext({ ...DEVICES[device], colorScheme: theme, locale: 'zh-TW', timezoneId: 'Asia/Taipei' });
      await ctx.addInitScript(() => {
        window.__cls = 0;
        window.__shifts = [];
        new PerformanceObserver((list) => {
          for (const e of list.getEntries()) {
            if (e.hadRecentInput) continue;
            window.__cls += e.value;
            window.__shifts.push(`${Math.round(e.startTime)}ms ${e.value.toFixed(4)} ${e.sources.map((x) => x.node?.className?.toString?.().slice(0, 40) ?? x.node?.nodeName ?? '?').join(',')}`);
          }
        }).observe({ type: 'layout-shift', buffered: true });
      });
      await prepare(ctx);
      // hold the data files back (after any SMOKE_DATA route, which this one falls back to)
      await ctx.route(/\/denguemap\/data\/(?!manifest)/, async (r) => {
        await new Promise((res) => setTimeout(res, 400));
        await r.fallback();
      });
      const page = await ctx.newPage();
      watch(page, () => label);
      try {
        await page.goto(`${BASE}#/${route}`, { waitUntil: 'load' });
        await viewReady(page, route);
        const atMount = await page.evaluate(() => window.__cls);
        await mapReady(page, label);
        if (route === 'map') await page.waitForFunction(() => document.querySelector('.result-line')?.dataset.n && !document.querySelector('.kpis-skeleton'), null, { timeout: 20000 });
        await page.waitForTimeout(1200);
        const r = await page.evaluate(() => ({ cls: window.__cls, shifts: window.__shifts }));
        console.log(`${label}: CLS ${atMount.toFixed(4)} after mount, ${r.cls.toFixed(4)} after data`);
        if (atMount >= CLS_BUDGET || r.cls >= CLS_BUDGET) failures.push(`[${label}] layout shift ${atMount.toFixed(4)} after mount, ${r.cls.toFixed(4)} after data (budget ${CLS_BUDGET}): ${r.shifts.join(' | ')}`);
        pages++;
      } catch (e) {
        failures.push(`[${label}] ${e.message}`);
      }
      await ctx.close();
    }
  }
  console.log('layout stability pass done');
}

try {
  if (run('matrix')) for (const device of DEVICE_NAMES) {
    for (const theme of THEMES) {
      for (const lang of LANGS) {
        const context = await browser.newContext({ ...DEVICES[device], colorScheme: theme, locale: lang === 'zh' ? 'zh-TW' : 'en-US', timezoneId: 'Asia/Taipei', reducedMotion: 'reduce' });
        await context.addInitScript(([th, lg]) => {
          try {
            localStorage.setItem('denguemap.theme', th);
            localStorage.setItem('denguemap.lang', lg);
          } catch {}
          document.addEventListener('securitypolicyviolation', (e) => {
            console.error(`CSP violation: ${e.violatedDirective} blocked ${e.blockedURI} (${e.sourceFile}:${e.lineNumber})`);
          });
        }, [theme, lang]);
        // Fail fast on the unreachable tile host so the fallback path is exercised deterministically.
        // (set SMOKE_REAL_TILES=1 to let requests through when the network allows it).
        await prepare(context);
        const page = await context.newPage();
        let current = '';
        page.on('console', (msg) => {
          if (msg.type() !== 'error') return;
          const text = msg.text();
          const url = msg.location()?.url ?? '';
          if (ALLOWED.test(text) || ALLOWED.test(url)) return;
          failures.push(`[${current}] console.error: ${text} ${url}`);
        });
        page.on('pageerror', (err) => failures.push(`[${current}] pageerror: ${err.message}`));
        page.on('requestfailed', (req) => {
          if (!ALLOWED.test(req.url()) && !benignAbort(req)) failures.push(`[${current}] requestfailed: ${req.url()} ${req.failure()?.errorText}`);
        });
        page.on('response', (res) => {
          if (res.status() >= 400 && !ALLOWED.test(res.url())) failures.push(`[${current}] HTTP ${res.status()}: ${res.url()}`);
        });
        for (const route of ROUTES) {
          current = `${route}-${lang}-${theme}-${device}`;
          await page.goto(`${BASE}#/${route}`, { waitUntil: 'load' });
          // hash-only goto: same document, so data-ready is still set from the previous view; wait for this one
          await viewReady(page, route).catch(() => failures.push(`[${current}] app not ready`));
          const isMap = ['map', 'clusters', 'vector', 'imported', 'forecast'].includes(route);
          if (isMap) {
            // the map must render via the local fallback style
            await page.waitForFunction(() => document.querySelector('.map canvas') && document.body.dataset.mapIdle === '1', null, { timeout: 25000 })
              .catch(() => failures.push(`[${current}] map did not become idle`));
          }
          if (route === 'forecast') {
            await page.waitForFunction(() => document.body.dataset.forecastReady && document.querySelectorAll('.chart canvas').length >= 2, null, { timeout: 20000 })
              .catch(() => failures.push(`[${current}] forecast not rendered`));
          } else if (route === 'trends') {
            await page.waitForFunction(() => document.querySelectorAll('.chart canvas').length >= 3, null, { timeout: 20000 })
              .catch(() => failures.push(`[${current}] charts not rendered`));
          }
          await page.waitForTimeout(isMap ? 700 : 300);
          // views must not end in an error state with valid data
          const errCards = await page.$$eval('.error-card', (els) => els.map((e) => e.textContent?.trim()));
          if (errCards.length) failures.push(`[${current}] error state shown: ${errCards.join(' | ')}`);
          // sanity: <html lang> and data-theme match
          const meta = await page.evaluate(() => ({ lang: document.documentElement.lang, theme: document.documentElement.dataset.theme, title: document.title }));
          if (meta.theme !== theme) failures.push(`[${current}] data-theme=${meta.theme}`);
          if (!(lang === 'en' ? /^en/ : /^zh-Hant/).test(meta.lang)) failures.push(`[${current}] html lang=${meta.lang}`);
          await page.screenshot({ path: join(OUT, `${current}.png`) });
          pages++;
        }
        await context.close();
      }
    }
  }
  // Interaction pass: runtime theme/language switching, controls, playback, CSV, keyboard.
  if (run('interact')) {
    const ctx = await browser.newContext({ ...DEVICES.desktop, colorScheme: 'light', reducedMotion: 'reduce', acceptDownloads: true });
    await ctx.addInitScript(() => {
      // only on first load: the pass switches theme/language itself and reloads to test persistence
      try { if (!localStorage.getItem('denguemap.lang')) { localStorage.setItem('denguemap.theme', 'light'); localStorage.setItem('denguemap.lang', 'zh'); } } catch {}
      document.addEventListener('securitypolicyviolation', (e) => console.error(`CSP violation: ${e.violatedDirective} ${e.blockedURI}`));
    });
    await prepare(ctx);
    const page = await ctx.newPage();
    let step = 'start';
    page.on('console', (msg) => {
      if (msg.type() === 'error' && !ALLOWED.test(msg.text()) && !ALLOWED.test(msg.location()?.url ?? '')) failures.push(`[interact:${step}] console.error: ${msg.text()}`);
    });
    page.on('pageerror', (err) => failures.push(`[interact:${step}] pageerror: ${err.message}`));
    const idle = async () => {
      await page.waitForFunction(() => document.body.dataset.mapIdle === '1', null, { timeout: 20000 }).catch(() => failures.push(`[interact:${step}] map not idle`));
    };
    const resetIdle = () => page.evaluate(() => { delete document.body.dataset.mapIdle; });
    try {
      step = 'load';
      await page.goto(`${BASE}#/map`);
      await idle();
      step = 'theme';
      await resetIdle();
      await page.click('.theme-btn'); // light → dark
      await page.waitForFunction(() => document.documentElement.dataset.theme === 'dark');
      await idle();
      if (!(await page.evaluate(() => document.querySelector('.theme-btn')?.getAttribute('aria-label')?.length))) failures.push('[interact] theme button lacks aria-label');
      step = 'lang';
      await page.click('.lang-btn');
      await page.waitForFunction(() => document.documentElement.lang === 'en' && document.querySelector('.panel-title')?.textContent === 'Dengue case map', null, { timeout: 10000 })
        .catch(() => failures.push('[interact] language switch did not re-render'));
      if (!/Dengue Map/.test(await page.title())) failures.push('[interact] document title not localised');
      step = 'controls';
      await page.check('input.seg-input[value="heat"]');
      await page.check('input.seg-input[value="towns"]');
      await page.check('input.seg-input[value="all"]');
      await page.getByRole('switch', { name: 'NS1 rapid-test clinics' }).check();
      await page.getByRole('switch', { name: 'Mosquito risk villages' }).check();
      await page.check('input.seg-input[value="type"]');
      await page.waitForTimeout(600);
      for (const k of ['type=all', 'mode=towns', 'ns1=1', 'mv=1', 'color=type']) if (!page.url().includes(k)) failures.push(`[interact] URL state missing ${k}: ${page.url()}`);
      await page.check('input.seg-input[value="recency"]');
      await page.check('input.seg-input[value="points"]');
      await page.waitForTimeout(300);
      if (!(await page.isVisible('.date-badge'))) failures.push('[interact] reference-date badge not shown in recency mode');
      if ((await page.$$('.legend .lg-ns1')).length !== 1) failures.push('[interact] NS1 legend entry missing');
      step = 'play';
      await page.click('.play-btn');
      await page.waitForTimeout(900);
      const playing = await page.evaluate(() => document.querySelector('.play-btn')?.getAttribute('aria-pressed'));
      if (playing !== 'true') failures.push('[interact] play did not start');
      await page.click('.play-btn');
      await page.click('button[aria-label^="Stop"]');
      step = 'keyboard';
      await page.focus('.r-from');
      await page.keyboard.press('ArrowRight');
      await page.keyboard.press('ArrowRight');
      await page.waitForTimeout(200);
      // the default period starts on Jan 1 (this year, or last year in January): two steps → Jan 3
      if (!/from=\d{4}-01-03/.test(page.url())) failures.push(`[interact] keyboard slider did not update URL: ${page.url()}`);
      step = 'reload-state';
      await resetIdle();
      await page.reload();
      await idle();
      const restored = await page.evaluate(() => (document.querySelector('input.seg-input[value="points"]'))?.checked && (document.querySelector('input[role="switch"]'))?.checked);
      if (!restored) failures.push('[interact] state not restored after reload');
      step = 'trends-theme';
      await page.click('a[data-route="trends"]');
      await page.waitForFunction(() => document.querySelectorAll('.chart canvas').length >= 3, null, { timeout: 20000 });
      await page.click('.theme-btn'); // dark → system
      await page.click('.theme-btn'); // system → light
      await page.waitForFunction(() => document.documentElement.dataset.theme === 'light' && document.querySelectorAll('.chart canvas').length >= 3);
      await page.check('.year-chips input[value="2014"]');
      await page.waitForTimeout(300);
      if (!/years=/.test(page.url())) failures.push('[interact] trends years not in URL');
      step = 'imported';
      await resetIdle();
      await page.click('a[data-route="imported"]');
      await idle();
      await page.click('.rank-countries .rank-btn >> nth=0');
      await page.waitForSelector('.country-card', { timeout: 5000 }).catch(() => failures.push('[interact] country panel not shown'));
      if (!/country=/.test(page.url())) failures.push('[interact] country not in URL');
      if (!(await page.$('.country-card a[href^="https://ancientsky.github.io/safetravel/"]'))) failures.push('[interact] SafeTravel link missing');
      // animation controls (reduced motion: static, but play/pause/scrub must work)
      await page.click('.anim-box .play-btn');
      await page.waitForTimeout(500);
      await page.click('.anim-box .play-btn');
      await page.$eval('.scrubber', (el) => { el.value = String(Number(el.min) + 30); el.dispatchEvent(new Event('input', { bubbles: true })); });
      if (!/\d/.test((await page.textContent('.anim-counter')) ?? '')) failures.push('[interact] scrubber did not update the counter');
      // advisory tab + layer switch
      await page.click('[role="tab"]:has-text("Advisories")');
      await page.check('input.seg-input[value="all"]');
      await page.waitForTimeout(300);
      if (!page.url().includes('adv=all') || !page.url().includes('tab=adv')) failures.push(`[interact] advisory state not in URL: ${page.url()}`);
      // news feed: filter chip, paging, country button
      await page.click('[role="tab"]:has-text("World news")');
      const before = await page.$$eval('.tabpanel:not([hidden]) .news-item', (e) => e.length);
      if (before < 1) failures.push('[interact] news feed empty');
      if (await page.$('.more-btn')) {
        await page.click('.more-btn');
        const after = await page.$$eval('.tabpanel:not([hidden]) .news-item', (e) => e.length);
        if (after <= before) failures.push('[interact] "more" did not load more news');
      }
      await page.click('.fchip[data-d="dengue"]');
      const ds = await page.$$eval('.tabpanel:not([hidden]) .news-item', (els) => els.every((e) => e.querySelector('.d-dengue')));
      if (!ds) failures.push('[interact] disease filter not applied');
      await page.click('.tabpanel:not([hidden]) .cc-btn >> nth=0');
      await page.waitForSelector('.country-card');
      const badLinks = await page.$$eval('a[target="_blank"]', (as) => as.filter((a) => !/noopener/.test(a.rel) || !/noreferrer/.test(a.rel)).length);
      if (badLinks) failures.push(`[interact] ${badLinks} external links without rel=noopener noreferrer`);
      step = 'vector-csv';
      await resetIdle();
      await page.click('a[data-route="vector"]');
      await page.waitForSelector('.panel-vector .btn');
      await idle();
      await page.getByRole('switch', { name: 'Show recent cases' }).check();
      await page.waitForSelector('.case-note .legend', { timeout: 10000 }).catch(() => failures.push('[interact] recent cases overlay not loaded'));
      if (!page.url().includes('cases=1')) failures.push('[interact] cases toggle not in URL');
      const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 10000 }), page.click('.panel-vector .btn:has-text("CSV")')]);
      const path = await dl.path();
      const { readFileSync } = await import('node:fs');
      const buf = readFileSync(path);
      if (!(buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf)) failures.push('[interact] CSV lacks UTF-8 BOM');
      step = 'skip-link';
      await page.goto(`${BASE}#/about`);
      await page.reload(); // a hash-only goto keeps focus; reload gives a fresh document
      await page.waitForFunction(() => document.body.dataset.ready === '1');
      await page.keyboard.press('Tab');
      const skip = await page.evaluate(() => document.activeElement?.classList.contains('skip-link'));
      if (!skip) failures.push('[interact] first Tab does not reach the skip link');
      await page.keyboard.press('Enter');
      if (!(await page.evaluate(() => document.activeElement?.id === 'main'))) failures.push('[interact] skip link does not focus main');
    } catch (e) {
      failures.push(`[interact:${step}] ${e.message}`);
    }
    await ctx.close();
    console.log('interaction pass done');
  }
  if (run('period')) await periodPass();
  // Regression (owner report): on phones, leaving the Imported globe left the map/vector views zoomed
  // out to Southeast Asia (MapLibre keeps camera padding from jumpTo; fitBounds added it again).
  if (run('zoom')) {
    const ctx = await browser.newContext({ ...DEVICES.mobile, reducedMotion: 'reduce' });
    await prepare(ctx);
    const page = await ctx.newPage();
    const zoomAfter = async (route) => {
      await page.evaluate(() => { delete document.body.dataset.mapZoom; });
      await page.click(`a[href="#/${route}"]`);
      await viewReady(page, route); // the view fits the map while mounting; idles before that report the old zoom
      await page.waitForTimeout(1500);
      await page.waitForFunction(() => document.body.dataset.mapZoom, null, { timeout: 20000 });
      return Number(await page.evaluate(() => document.body.dataset.mapZoom));
    };
    try {
      await page.goto(`${BASE}#/imported`);
      await page.waitForFunction(() => document.body.dataset.mapIdle === '1', null, { timeout: 25000 });
      for (const route of ['vector', 'map']) {
        const z = await zoomAfter(route);
        if (!(z >= 5.5)) failures.push(`[mobile-zoom] ${route} after imported: zoom ${z} (expected Taiwan, >= 5.5)`);
      }
    } catch (e) {
      failures.push(`[mobile-zoom] ${e.message}`);
    }
    await ctx.close();
    console.log('mobile zoom regression pass done');
    // Regression: a view writing its state in the same tick as a navigation (before hashchange is handled)
    // must not undo the navigation. The vector toggle persists its state synchronously, so clicking it right
    // after changing the hash reproduces the race deterministically; before the fix it bounced back to vector.
    {
      const label = 'nav-race';
      const rctx = await browser.newContext({ ...DEVICES.desktop, reducedMotion: 'reduce' });
      await prepare(rctx);
      const rp = await rctx.newPage();
      try {
        await rp.goto(`${BASE}#/vector`, { waitUntil: 'load' });
        await mapReady(rp, label);
        const clicked = await rp.evaluate(() => {
          const input = document.querySelector('.switch-input');
          location.hash = '#/map';
          input?.click(); // same tick: the vector view persists its state before hashchange runs
          return !!input;
        });
        if (!clicked) failures.push(`[${label}] vector view has no toggle to click`);
        await rp.waitForFunction(() => document.body.dataset.route === 'map' && location.hash.startsWith('#/map'), null, { timeout: 10000 })
          .catch(async () => failures.push(`[${label}] navigation undone by a late view write: ${JSON.stringify(await rp.evaluate(() => [document.body.dataset.route, location.hash]))}`));
        // A view superseded while still loading its data must not write its state into the next route when the
        // load finishes: hold the vector data, leave for #/about, release it. Before the fix: #/about?county=64000.
        let release;
        const held = new Promise((r) => (release = r));
        await rctx.route(/\/data\/(vector\.json|geo\/vector-villages)/, async (r) => { await held; await r.fallback(); });
        const rp2 = await rctx.newPage();
        await rp2.goto(`${BASE}#/map`, { waitUntil: 'load' });
        await viewReady(rp2, 'map');
        const requested = rp2.waitForRequest(/\/data\/vector\.json/);
        await rp2.evaluate(() => { location.hash = '#/vector?county=64000'; });
        await requested; // the vector view is now awaiting its data
        await rp2.evaluate(() => { location.hash = '#/about'; });
        await viewReady(rp2, 'about');
        const loaded = rp2.waitForResponse(/\/data\/vector\.json/);
        release();
        await loaded;
        // nothing to wait for when the fix works, so give the superseded view time to finish and (wrongly) write
        const leaked = await rp2.waitForFunction(() => location.hash !== '#/about', null, { timeout: 3000 }).then(() => true, () => false);
        if (leaked) failures.push(`[${label}] superseded view wrote into the next route: ${await rp2.evaluate(() => location.hash)}`);
      } catch (e) {
        failures.push(`[${label}] ${e.message}`);
      }
      await rctx.close();
      console.log('navigation race pass done');
    }
  }
  // Imported globe animation: capture mid-animation frames (motion allowed) in both themes.
  if (run('anim')) for (const theme of THEMES) {
    const ctx = await browser.newContext({ ...DEVICES.desktop, colorScheme: theme, reducedMotion: 'no-preference' });
    await ctx.addInitScript((th) => { try { localStorage.setItem('denguemap.theme', th); localStorage.setItem('denguemap.lang', 'zh'); } catch {} }, theme);
    await prepare(ctx);
    const page = await ctx.newPage();
    page.on('pageerror', (err) => failures.push(`[anim-${theme}] pageerror: ${err.message}`));
    page.on('console', (msg) => {
      if (msg.type() === 'error' && !ALLOWED.test(msg.text()) && !ALLOWED.test(msg.location()?.url ?? '')) failures.push(`[anim-${theme}] console.error: ${msg.text()}`);
    });
    await page.goto(`${BASE}#/imported`);
    await page.waitForFunction(() => document.body.dataset.mapIdle === '1', null, { timeout: 25000 }).catch(() => failures.push(`[anim-${theme}] map not idle`));
    const playing = await page.evaluate(() => document.querySelector('.anim-box .play-btn')?.getAttribute('aria-pressed'));
    if (playing !== 'true') failures.push(`[anim-${theme}] imported playback did not autoplay`);
    await page.click('.anim-box .seg-input[value="4"]', { force: true });
    for (const [i, ms] of [[1, 2500], [2, 2500], [3, 2500]]) {
      await page.waitForTimeout(ms);
      await page.screenshot({ path: join(OUT, `imported-anim-${i}-${theme}.png`) });
    }
    const counter = await page.textContent('.anim-counter');
    if (!/\d/.test(counter ?? '')) failures.push(`[anim-${theme}] counter not updating`);
    await ctx.close();
  }
  // Performance probe: the largest year (2015, ~43k local cases) with all case types.
  if (run('perf')) {
    const ctx = await browser.newContext({ ...DEVICES.desktop, reducedMotion: 'reduce' });
    await prepare(ctx);
    const page = await ctx.newPage();
    page.on('pageerror', (err) => failures.push(`[perf] pageerror: ${err.message}`));
    const t0 = Date.now();
    await page.goto(`${BASE}#/map?year=2015&type=all`, { waitUntil: 'load' });
    await page.waitForFunction(() => document.body.dataset.mapIdle === '1' && /2015/.test(document.querySelector('.result-line')?.textContent ?? ''), null, { timeout: 30000 })
      .catch(() => failures.push('[perf] 2015 map did not render'));
    const loadMs = Date.now() - t0;
    // Drag the end handle across the year: 40 input events, measure main-thread time per update.
    const perStep = await page.evaluate(async () => {
      const el = document.querySelector('.r-to');
      if (!(el instanceof HTMLInputElement)) return -1;
      const t = performance.now();
      for (let v = 365; v > 165; v -= 5) {
        el.value = String(v);
        el.dispatchEvent(new Event('input', { bubbles: true }));
        await new Promise((r) => requestAnimationFrame(() => r(null)));
      }
      return (performance.now() - t) / 40;
    });
    console.log(`perf: 2015 (all types) first render ${loadMs} ms; slider drag ≈ ${perStep.toFixed(1)} ms/frame (SwiftShader software GL — real GPUs are far faster)`);
    if (!process.env.SMOKE_NO_SCREENS) await page.screenshot({ path: join(OUT, 'perf-2015-desktop.png') });
    // Two-year custom period 2014–2015 (~59k cases, two files merged): load, drag, and playback throughput.
    const t1 = Date.now();
    await page.goto('about:blank');
    await page.goto(`${BASE}#/map?p=custom&start=2014-01-01&end=2015-12-31&type=all`, { waitUntil: 'load' });
    await page.waitForFunction(() => document.body.dataset.mapIdle === '1' && /2014.*2015/.test(document.querySelector('.result-line')?.textContent ?? ''), null, { timeout: 30000 })
      .catch(() => failures.push('[perf] 2014–2015 period did not render'));
    const load2 = Date.now() - t1;
    const drag2 = await page.evaluate(async () => {
      const el = document.querySelector('.r-to');
      if (!(el instanceof HTMLInputElement)) return -1;
      const t = performance.now();
      for (let v = 730; v > 330; v -= 10) {
        el.value = String(v);
        el.dispatchEvent(new Event('input', { bubbles: true }));
        await new Promise((r) => requestAnimationFrame(() => r(null)));
      }
      return (performance.now() - t) / 40;
    });
    await page.click('button[aria-label^="Stop"], button[aria-label^="停止"]').catch(() => {});
    // play the heavy autumn of 2015 at 4× (30 ms/tick): days advanced per second
    await page.goto('about:blank');
    await page.goto(`${BASE}#/map?p=custom&start=2014-01-01&end=2015-12-31&type=all&from=2015-08-01`, { waitUntil: 'load' });
    await page.waitForFunction(() => document.body.dataset.mapIdle === '1' && document.querySelector('.result-line')?.dataset.rec, null, { timeout: 30000 });
    await page.selectOption('.play-row select', '4');
    await page.click('.play-btn');
    await page.waitForTimeout(3000);
    const playedTo = await page.evaluate(() => document.querySelector('.result-line')?.dataset.ref ?? '');
    await page.click('.play-btn');
    const perDay = (Date.UTC(+playedTo.slice(0, 4), +playedTo.slice(5, 7) - 1, +playedTo.slice(8, 10)) - Date.UTC(2015, 7, 1)) / 86400000 / 3;
    console.log(`perf: 2014–2015 period (all types) first render ${load2} ms; slider drag ≈ ${drag2.toFixed(1)} ms/frame; playback at 4× ≈ ${perDay.toFixed(1)} days/s (Aug–Oct 2015)`);
    if (!(perDay > 3)) failures.push(`[perf] playback over 2015 advanced only ${perDay.toFixed(1)} days/s`);
    await ctx.close();
  }
  // Internal forecast page: hidden from the menu; replay of a past outbreak renders a forecast, foci and "actual".
  if (run('forecast')) {
    const ctx = await browser.newContext({ ...DEVICES.desktop, colorScheme: 'light', reducedMotion: 'reduce' });
    await ctx.addInitScript(() => { try { localStorage.setItem('denguemap.lang', 'zh'); } catch {} });
    await prepare(ctx);
    const page = await ctx.newPage();
    page.on('pageerror', (err) => failures.push(`[forecast] pageerror: ${err.message}`));
    page.on('console', (msg) => {
      if (msg.type() === 'error' && !ALLOWED.test(msg.text()) && !ALLOWED.test(msg.location()?.url ?? '')) failures.push(`[forecast] console.error: ${msg.text()}`);
    });
    const ready = (v) => page.waitForFunction((x) => document.body.dataset.forecastReady === x, v, { timeout: 20000 })
      .catch(async () => failures.push(`[forecast] expected ${v}, got ${await page.evaluate(() => document.body.dataset.forecastReady)}`));
    try {
      await page.goto(`${BASE}#/forecast?asof=2015-08-20&county=67000`);
      await ready('2015-08-20|67000|ok');
      if (await page.$('.primary-nav a[data-route="forecast"]')) failures.push('[forecast] page is linked from the menu');
      const s = await page.evaluate(() => ({ kpis: document.querySelectorAll('.kpi').length, foci: document.querySelectorAll('.list-cards .card-btn').length,
        actual: !!document.querySelector('.fc-legend .lg-actual'), canvases: document.querySelectorAll('.chart canvas').length }));
      if (s.kpis !== 4 || s.foci < 3 || !s.actual || s.canvases < 2) failures.push(`[forecast] replay incomplete: ${JSON.stringify(s)}`);
      // 14-day risk area: summary + toggle; switching it off is shareable state.
      if (!(await page.$('.fc-risk .switch-input'))) failures.push('[forecast] risk-area toggle missing');
      else {
        await page.locator('.fc-risk .switch-input').uncheck();
        await page.waitForFunction(() => location.hash.includes('risk=0'), null, { timeout: 5000 }).catch(() => failures.push(`[forecast] risk toggle not in URL: ${page.url()}`));
        await page.locator('.fc-risk .switch-input').check();
      }
      await page.getByRole('button', { name: '2014 高雄' }).click();
      await ready('2014-08-20|64000|ok');
      if (!page.url().includes('asof=2014-08-20') || !page.url().includes('county=64000')) failures.push(`[forecast] preset not in URL: ${page.url()}`);
      // Vector villages are current data only: hidden (with a note) while replaying.
      if (await page.$('.fc-vec .switch-input')) failures.push('[forecast] vector toggle shown in replay');
      await page.getByRole('button', { name: '最新資料' }).click();
      await page.waitForFunction(() => !location.hash.includes('asof=') && !document.body.dataset.forecastReady?.startsWith('2014-'), null, { timeout: 20000 })
        .catch(() => failures.push(`[forecast] latest kept asof: ${page.url()}`));
      if (await page.$('.fc-legend .lg-actual')) failures.push('[forecast] "actual" shown for live data');
      if (!(await page.$('.fc-vec .switch-input'))) failures.push('[forecast] vector toggle missing for live data');
      const wx = await page.evaluate(() => [...document.querySelectorAll('.psec')].find((s) => s.querySelector('.psec-title')?.textContent === '氣溫')?.textContent ?? '');
      if (!/°C/.test(wx)) failures.push(`[forecast] temperature section empty: ${wx.slice(0, 80)}`);
      await page.screenshot({ path: join(OUT, 'forecast-latest.png') });
    } catch (e) {
      failures.push(`[forecast] ${e.message}`);
    }
    await ctx.close();
    console.log('forecast pass done');
  }
  // 防疫公告: the built alerts.json with its dates moved around today (the real notice expires), so the chip, the
  // dialog, the on-device location check and the clusters section are always exercised.
  // Weather layer (town-forecast.json served from here: the real file may be missing or old): switch, metric, day and
  // popup; the case popup of the Townships mode; an expired and a missing file.
  if (run('weather')) {
    const codes = JSON.parse(readFileSync(join(process.cwd(), 'dist/data/geo/admin.topo.json'), 'utf8')).objects.towns.geometries.map((g) => g.properties.code);
    const day = (n) => new Date(Date.now() + 8 * 3600_000 + n * 86_400_000).toISOString().slice(0, 10);
    const file = (from) => ({ updated: new Date().toISOString(), days: [0, 1, 2, 3].map((n) => day(from + n)), wx: ['多雲', '陰短暫雨'],
      towns: Object.fromEntries(codes.map((c, i) => [c, [0, 1, 2, 3].map((d) => [(i + d) % 2, 18 + ((i + d) % 16), 15, d === 3 ? null : ((i + d) % 11) * 10])])) });
    for (const [lang, theme, device] of [['zh', 'light', 'desktop'], ['en', 'dark', 'desktop'], ['zh', 'light', 'mobile']]) {
      const label = `weather ${lang}-${theme}-${device}`;
      const ctx = await browser.newContext({ ...DEVICES[device], colorScheme: theme, reducedMotion: 'reduce' });
      await ctx.addInitScript(([l, th]) => { try { localStorage.setItem('denguemap.lang', l); localStorage.setItem('denguemap.theme', th); } catch {} }, [lang, theme]);
      await prepare(ctx);
      let served = file(1);
      await ctx.route(/\/data\/town-forecast\.json/, (r) => (served ? r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(served) }) : r.fulfill({ status: 404, body: 'not found' })));
      const page = await ctx.newPage();
      page.on('pageerror', (err) => failures.push(`[${label}] pageerror: ${err.message}`));
      page.on('console', (msg) => {
        if (msg.type() === 'error' && served && !ALLOWED.test(msg.text()) && !ALLOWED.test(msg.location()?.url ?? '')) failures.push(`[${label}] console.error: ${msg.text()}`);
      });
      const rows = () => page.waitForSelector('.dm-popup .wx-table tbody tr', { timeout: 5000 }).then(() => page.$$eval('.dm-popup .wx-table tbody tr', (r) => r.length), () => 0);
      const settle = async () => {
        await page.evaluate(() => { delete document.body.dataset.mapIdle; });
        await page.waitForFunction(() => document.body.dataset.mapIdle === '1', null, { timeout: 5000 }).catch(() => undefined);
      };
      try {
        await page.goto(`${BASE}#/map?county=10015`); // 花蓮: large townships, no recent local cases in the way
        await mapReady(page, label);
        if (device === 'mobile') await page.click('.sheet-handle');
        const sw = page.locator('.switch', { hasText: lang === 'zh' ? '未來三天天氣預報' : 'Three-day weather forecast' });
        await sw.click();
        await page.waitForSelector('.wx-controls .seg', { timeout: 10000 });
        const segs = page.locator('.wx-controls fieldset');
        if ((await segs.nth(1).locator('input').count()) !== 3) failures.push(`[${label}] expected three days`);
        await segs.nth(0).locator('input[value="temp"]').check();
        await segs.nth(1).locator('input[value="1"]').check();
        if (!/wx=temp/.test(page.url()) || !/wd=1/.test(page.url())) failures.push(`[${label}] not in the URL: ${page.url()}`);
        await segs.nth(0).locator('input[value="rain"]').check();
        if (device === 'mobile') {
          await page.screenshot({ path: join(OUT, 'weather-mobile-panel.png') });
          await page.click('.sheet-handle');
        }
        await settle();
        const box = await page.locator('.map canvas').boundingBox();
        // county view: the middle of the area the panel leaves free
        const at = device === 'mobile' ? [box.x + box.width / 2, box.y + box.height * 0.3] : [box.x + (box.width + 400) / 2, box.y + box.height / 2];
        await page.mouse.click(...at);
        if ((await rows()) !== 3) failures.push(`[${label}] township popup without a three-day table`);
        await page.screenshot({ path: join(OUT, `weather-${lang}-${theme}-${device}.png`) });
        if (device === 'desktop') {
          await page.keyboard.press('Escape');
          await page.locator('input.seg-input[value="towns"]').check();
          await settle();
          await page.mouse.click(...at);
          if ((await rows()) !== 3) failures.push(`[${label}] Townships popup without the forecast`);
          // the layer comes back from a shared link
          await page.goto(`${BASE}#/about`);
          await page.goto(`${BASE}#/map?wx=temp&wd=2`);
          await mapReady(page, label);
          await page.waitForSelector('.wx-controls input[value="temp"]:checked', { state: 'attached', timeout: 10000 }).catch(() => failures.push(`[${label}] shared link did not restore the layer`));
          await settle();
          await page.screenshot({ path: join(OUT, `weather-${lang}-${theme}-taiwan.png`) });
          served = file(-9);
          await page.reload();
          await page.waitForFunction(() => /已過期|out of date/.test(document.querySelector('.panel-body')?.textContent ?? ''), null, { timeout: 20000 }).catch(() => failures.push(`[${label}] old forecast not reported as expired`));
          if (await page.$('.wx-controls .seg')) failures.push(`[${label}] day choice shown for an expired forecast`);
          served = null;
          await page.reload();
          await page.waitForSelector('.panel-body .error-card', { timeout: 20000 }).catch(() => failures.push(`[${label}] missing forecast file gives no message`));
        }
      } catch (e) {
        failures.push(`[${label}] ${e.message}`);
      }
      await ctx.close();
    }
    console.log('weather pass done');
  }
  if (run('alerts')) {
    const label = 'alerts';
    const built = JSON.parse(readFileSync(join(process.cwd(), 'dist/data/alerts.json'), 'utf8'));
    // once every real notice has ended (alerts.json drops them 7 days later) take the newest one from the history
    if (!built.alerts.length) {
      const index = JSON.parse(readFileSync(join(process.cwd(), 'dist/data/alerts-index.json'), 'utf8'));
      if (index.alerts.length) built.alerts = [JSON.parse(readFileSync(join(process.cwd(), `dist/data/alerts/${index.alerts[0].id}.json`), 'utf8'))];
    }
    const day = (n) => new Date(Date.now() + 8 * 3600_000 + n * 86_400_000).toISOString().slice(0, 10);
    const fixture = { ...built, alerts: built.alerts.slice(0, 1).map((a) => ({ ...a, issuedAt: day(-1), validUntil: day(10),
      screeningStations: a.screeningStations.map((st) => ({ ...st, dates: [day(0), day(1)] })) })) };
    if (!fixture.alerts.length) failures.push('[alerts] dist/data/alerts.json has no notice to test with');
    else {
      // a point inside the first village polygon (grid search over its bounding box, ray casting)
      const g = fixture.alerts[0].area.features[0].geometry;
      const ring = (g.type === 'Polygon' ? g.coordinates : g.coordinates[0])[0];
      const inside = (x, y) => ring.reduce((acc, p, i) => {
        const q = ring[(i + ring.length - 1) % ring.length];
        return (p[1] > y) !== (q[1] > y) && x < ((q[0] - p[0]) * (y - p[1])) / (q[1] - p[1]) + p[0] ? !acc : acc;
      }, false);
      const xs = ring.map((p) => p[0]), ys = ring.map((p) => p[1]);
      let pt = null;
      for (let i = 1; i < 30 && !pt; i++) for (let j = 1; j < 30 && !pt; j++) {
        const x = Math.min(...xs) + ((Math.max(...xs) - Math.min(...xs)) * i) / 30, y = Math.min(...ys) + ((Math.max(...ys) - Math.min(...ys)) * j) / 30;
        if (inside(x, y)) pt = { longitude: x, latitude: y };
      }
      const ctx = await browser.newContext({ ...DEVICES.desktop, colorScheme: 'light', reducedMotion: 'reduce', geolocation: pt, permissions: ['geolocation'] });
      await ctx.addInitScript(() => { try { localStorage.setItem('denguemap.lang', 'zh'); } catch {} });
      await prepare(ctx);
      await ctx.route(/\/data\/alerts\.json/, (r) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(fixture) }));
      const page = await ctx.newPage();
      page.on('pageerror', (err) => failures.push(`[${label}] pageerror: ${err.message}`));
      page.on('console', (msg) => {
        if (msg.type() === 'error' && !ALLOWED.test(msg.text()) && !ALLOWED.test(msg.location()?.url ?? '')) failures.push(`[${label}] console.error: ${msg.text()}`);
      });
      try {
        await page.goto(`${BASE}#/map`);
        await page.waitForSelector('.al-chip', { timeout: 20000 });
        await page.click('.al-chip');
        await page.waitForSelector('dialog.al-dialog[open]', { timeout: 5000 });
        if (!(await page.isVisible('.al-station .al-today'))) failures.push('[alerts] station open today not marked');
        await page.click('.al-me .btn');
        await page.waitForFunction(() => /警戒範圍內/.test(document.querySelector('.al-me-result')?.textContent ?? ''), null, { timeout: 10000 })
          .catch(async () => failures.push(`[alerts] location check: ${await page.textContent('.al-me-result')}`));
        await page.screenshot({ path: join(OUT, 'alerts-dialog.png') });
        await page.keyboard.press('Escape');
        await page.waitForSelector('dialog.al-dialog', { state: 'detached', timeout: 5000 }).catch(() => failures.push('[alerts] dialog did not close'));
        // the layer switch in the panel: enabled once notices are in force, shareable as al=0
        const sw = page.locator('.switch', { hasText: '衛生局防疫公告' });
        if (await sw.locator('input').isDisabled()) failures.push('[alerts] notice layer switch disabled while a notice is in force');
        await sw.click();
        await page.waitForFunction(() => location.hash.includes('al=0'), null, { timeout: 5000 }).catch(() => failures.push(`[alerts] switch not in the URL: ${page.url()}`));
        await sw.click();
        await page.goto(`${BASE}#/clusters`);
        await viewReady(page, 'clusters');
        if (!(await page.isVisible('.al-section .al-card-btn'))) failures.push('[alerts] clusters page has no notice');
        await page.screenshot({ path: join(OUT, 'alerts-clusters.png') });
        // history: the list loads when opened; picking a notice shows it and puts it in the URL (shareable)
        await page.click('.al-hist summary');
        await page.waitForSelector('.al-hist-item', { timeout: 10000 });
        const id = await page.getAttribute('.al-hist-item', 'data-id');
        await page.click('.al-hist-item');
        await page.waitForSelector('dialog.al-dialog[open]', { timeout: 10000 }).catch(() => failures.push('[alerts] history pick did not open the notice'));
        if (!page.url().includes(`notice=${id}`)) failures.push(`[alerts] picked notice not in the URL: ${page.url()}`);
        await page.keyboard.press('Escape');
        // the shared link opens the notice by itself
        await page.goto(`${BASE}#/about`);
        await page.goto(`${BASE}#/clusters?notice=${id}`);
        await page.waitForSelector('dialog.al-dialog[open]', { timeout: 15000 }).catch(() => failures.push('[alerts] shared notice link did not open the notice'));
        await page.screenshot({ path: join(OUT, 'alerts-history.png') });
      } catch (e) {
        failures.push(`[alerts] ${e.message}`);
      }
      await ctx.close();
      console.log('alerts pass done');
    }
  }
  if (run('embed')) await embedPass();
  if (run('bridge')) await bridgePass();
  if (run('cls')) await clsPass();
  // Static check: built HTML must not contain inline scripts.
  const ctx = await browser.newContext();
  const p = await ctx.newPage();
  const res = await p.goto(BASE);
  const html = await res.text();
  const inline = [...html.matchAll(/<script(?![^>]*\bsrc=)[^>]*>/g)];
  if (inline.length) failures.push(`index.html contains ${inline.length} inline <script>`);
  await ctx.close();
} finally {
  await browser.close();
  preview.kill();
}

console.log(`Visited ${pages} page states; screenshots in ${OUT}`);
if (failures.length) {
  console.error(`\n${failures.length} problem(s):\n${[...new Set(failures)].join('\n')}`);
  process.exit(1);
}
console.log('Smoke test passed.');

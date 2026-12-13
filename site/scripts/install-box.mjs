// Serves dist and checks the landing install box at a 390px viewport.
// Every install command wraps at its slashes and is never clipped. The Copy
// button sits inside its box and does not cover the command.

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright-core';

const root = path.resolve('dist');
const chrome = process.env.CHROME_PATH || '/usr/bin/google-chrome';

function serve(dir) {
  return http.createServer((req, res) => {
    const url = decodeURIComponent((req.url || '/').split('?')[0]);
    let file = path.join(dir, url);
    if (url.endsWith('/')) file = path.join(file, 'index.html');
    else if (!path.extname(file)) {
      if (fs.existsSync(file + '.html')) file += '.html';
      else if (fs.existsSync(path.join(file, 'index.html'))) file = path.join(file, 'index.html');
    }
    fs.readFile(file, (err, data) => {
      if (err) {
        res.statusCode = 404;
        res.end('not found');
        return;
      }
      const types = {
        '.html': 'text/html; charset=utf-8',
        '.css': 'text/css',
        '.js': 'text/javascript',
        '.svg': 'image/svg+xml',
        '.woff2': 'font/woff2',
        '.xml': 'application/xml',
      };
      res.setHeader('content-type', types[path.extname(file)] || 'application/octet-stream');
      res.end(data);
    });
  });
}

if (!fs.existsSync(path.join(root, 'index.html'))) {
  console.error('dist/index.html is missing. Run npm run build first.');
  process.exit(1);
}

const server = serve(root);
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const base = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch({
  executablePath: chrome,
  args: ['--no-sandbox', '--disable-dev-shm-usage'],
});

let failed = false;
const lines = [];
function check(ok, label) {
  if (!ok) failed = true;
  lines.push(`${ok ? 'ok  ' : 'FAIL'} ${label}`);
}
const context = await browser.newContext({
  viewport: { width: 390, height: 844 },
  deviceScaleFactor: 1,
});
const page = await context.newPage();
await page.addInitScript(() => {
  window.cues = 0;
  const start = AudioBufferSourceNode.prototype.start;
  AudioBufferSourceNode.prototype.start = function (...args) {
    start.apply(this, args);
    window.cues++;
  };
});

async function checkCues(expected, label) {
  const actual = await page.evaluate(() => {
    const count = window.cues;
    window.cues = 0;
    return count;
  });
  check(actual === expected, label + ': expected ' + expected + ' starts, got ' + actual);
}

const start = Date.now();
await page.clock.install({ time: start });
await page.clock.pauseAt(start + 1000);
await page.goto(base + '/', { waitUntil: 'load' });
await page.evaluate(() => document.fonts.ready);

const boxes = await page.evaluate(() =>
  [...document.querySelectorAll('.cmd')].map((box) => {
    const text = box.querySelector('.t');
    const button = box.querySelector('.cp');
    if (!text || !button) return { missing: true };
    const b = box.getBoundingClientRect();
    const t = text.getBoundingClientRect();
    const c = button.getBoundingClientRect();
    return {
      missing: false,
      clipped: text.scrollWidth > text.clientWidth + 0.5,
      inside: c.left >= b.left - 0.5 && c.right <= b.right + 0.5 && t.right <= b.right + 0.5,
      overlap: t.right > c.left + 0.5 && t.bottom > c.top && t.top < c.bottom,
      lines: Math.round(t.height / parseFloat(getComputedStyle(text).lineHeight)),
    };
  }),
);
const docWidth = await page.evaluate(() => document.documentElement.scrollWidth);

const setup = await page.locator('#install').locator('..').innerText();
check(['Git', 'Bun', 'Node.js', 'npm'].every(tool => setup.includes(tool)), 'setup lists the source installer requirements');
check(setup.includes('Claude Code') && setup.includes('plugin') &&
  await page.getByRole('link', { name: 'Claude Code', exact: true }).count() === 1, 'Claude Code users see plugin setup before the command');
check(await page.getByRole('link', { name: 'Cursor', exact: true }).count() === 1, 'Cursor has setup instructions');
check(boxes.length > 0, 'install boxes found: ' + boxes.length);
boxes.forEach((box, i) => {
  if (box.missing) {
    check(false, `install box ${i + 1} elements missing`);
    return;
  }
  check(!box.clipped && box.inside && !box.overlap,
    `box ${i + 1}: ${box.lines} line(s), clipped ${box.clipped}, inside ${box.inside}, overlap ${box.overlap}`,
  );
});
check(docWidth <= 390, 'document scrollWidth ' + docWidth);

async function checkMatch(view, id, label) {
  const card = view.locator('.record[data-active]');
  const caption = view.locator('.match[aria-hidden="false"]');
  await caption.waitFor({ state: 'visible' });
  const raised = await card.evaluate(async el => {
    await Promise.all(el.getAnimations().map(animation => animation.finished));
    return el.getScreenCTM().f < el.parentElement.getScreenCTM().f;
  });
  check(raised && await card.isVisible() && await card.getAttribute('data-id') === id &&
    (await caption.innerText()).includes('#' + id), label);
}

const plain = await browser.newPage({ javaScriptEnabled: false });
await plain.goto(base);
await checkMatch(plain, '142', 'first result without JavaScript');
check(await plain.locator('.catalog button:visible').count() === 0, 'no inactive controls without JavaScript');

await page.locator('.catalog').scrollIntoViewIfNeeded();
await page.waitForFunction(() => new Promise(resolve => {
  const observer = new IntersectionObserver(entries => {
    if (entries.some(entry => entry.isIntersecting)) {
      observer.disconnect();
      resolve(true);
    }
  });
  observer.observe(document.querySelector('.catalog'));
}));
await page.clock.fastForward(6500);
await checkMatch(page, '87', 'automatic playback advances');
await page.getByRole('button', { name: 'Pause automatic playback' }).click();
await page.mouse.move(0, 0);
await page.locator('.tour').blur();
await page.clock.fastForward(6500);
await checkMatch(page, '87', 'pause holds the current result without focus or hover');
await checkCues(0, 'automatic rotation and pause before opt-in are silent');
const controls = ['.hero__cta .btn-primary', '.hero__cta .btn', '.next-record', '.tour', '.card-sound'];
await page.locator('.site-header .theme-toggle').focus();
await page.keyboard.press('Tab');
check(await page.locator('.site-header .btn-primary:focus').count() === 1, 'Tab reaches the header install link');
for (const selector of controls) {
  await page.keyboard.press('Tab');
  check(await page.locator('.hero ' + selector + ':focus').count() === 1, 'Tab reaches ' + selector);
}
const inOrder = await page.locator('.hero').evaluate((hero, selectors) => {
  const boxes = selectors.map(selector => hero.querySelector(selector).getBoundingClientRect());
  return boxes.every((box, i) => {
    const previous = boxes[i - 1];
    return !previous || box.top >= previous.bottom ||
      (box.bottom > previous.top && box.left >= previous.right);
  });
}, controls);
check(inOrder, 'mobile controls follow visual order across and down');
const sound = page.getByRole('button', { name: 'Card sounds' });
check(await sound.getAttribute('aria-pressed') === 'false', 'card sounds start muted');
await page.keyboard.press('Space');
check(await sound.getAttribute('aria-pressed') === 'true', 'keyboard enables card sounds');
await page.waitForFunction(() => window.cues > 0, null, { timeout: 3000 });
await checkCues(1, 'opting in plays one confirmation');
const next = page.getByRole('button', { name: 'Show next search result' });
await next.press('Enter');
await checkMatch(page, '142', 'keyboard selection lifts the matching card');
await checkCues(1, 'manual selection plays a cue');
await page.getByRole('button', { name: 'Resume automatic playback' }).click();
await checkCues(1, 'resuming plays a cue');
await page.clock.fastForward(6500);
await checkMatch(page, '87', 'automatic playback advances after opt-in');
await checkCues(0, 'automatic rotation stays silent after opt-in');
await page.getByRole('button', { name: 'Pause automatic playback' }).click();
await checkCues(1, 'pausing plays a cue');
await sound.click();
check(await sound.getAttribute('aria-pressed') === 'false', 'pointer mutes card sounds');
await next.click();
await checkMatch(page, '142', 'manual selection still works while muted');
await checkCues(0, 'muting silences manual selection');

await sound.focus();
await page.keyboard.press('Tab');
check(await page.locator('.cmd .cp:focus').count() === 1, 'Tab reaches the install command after the example');

function inspectLayout() {
  const issues = [];
  const label = el => el.id || el.className || el.tagName;
  const visible = el => el instanceof HTMLElement && el.offsetWidth && getComputedStyle(el).visibility === 'visible';
  for (const el of document.querySelectorAll('body, body *')) {
    if (!visible(el)) continue;
    const style = getComputedStyle(el);
    if (el.clientWidth && el.scrollWidth > el.clientWidth + 1) issues.push('overflow: ' + label(el));
    if (!['flex', 'grid'].includes(style.display)) continue;
    const children = Array.from(el.children).filter(visible);
    for (const [i, child] of children.entries()) {
      const a = child.getBoundingClientRect();
      for (const sibling of children.slice(i + 1)) {
        const b = sibling.getBoundingClientRect();
        if (Math.min(a.right, b.right) > Math.max(a.left, b.left) + 1 &&
            Math.min(a.bottom, b.bottom) > Math.max(a.top, b.top) + 1) {
          issues.push('overlap: ' + label(child) + ' and ' + label(sibling));
        }
      }
    }
  }
  return issues;
}

for (const colorScheme of ['light', 'dark']) {
  const view = await browser.newPage({ colorScheme, reducedMotion: 'reduce' });
  await view.goto(base);
  await view.evaluate(() => document.fonts.ready);
  for (const width of [375, 768, 1280]) {
    await view.setViewportSize({ width, height: 900 });
    const issues = await view.evaluate(inspectLayout);
    check(!issues.length, colorScheme + ' ' + width + ' layout: ' + (issues.join(', ') || 'clear'));
  }
  await view.locator('.catalog').scrollIntoViewIfNeeded();
  check(await view.locator('.tour').isHidden(), 'reduced motion hides playback in ' + colorScheme);
  await view.locator('.next-record').click();
  await checkMatch(view, '87', 'reduced motion still allows manual selection in ' + colorScheme);
  await view.close();
}

await browser.close();
server.close();
console.log(lines.join('\n'));
console.log(failed ? 'FAIL' : 'PASS');
if (failed) process.exit(1);

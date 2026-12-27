import { chromium } from 'playwright-core';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createApp } from '../src/app.js';

const production = process.argv[2];
const password = randomUUID();
const app = production
  ? null
  : await createApp({
      databaseUrl: '',
      dataDir: 'memory://',
      redisUrl: '',
      jwtSecret: randomUUID(),
      adminEmail: 'admin@test.invalid',
      adminPassword: password,
      simulator: true,
      ballIntervalMs: 1100,
      trustProxy: 0,
      llm: { commentaryPerMin: 0 },
      vapid: { subject: 'mailto:test@example.org' },
    });
if (app) await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
const base = production || 'http://127.0.0.1:' + app.server.address().port;
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || '/usr/bin/chromium' });
try {
  for (const width of [375, 1280]) {
    const page = await browser.newPage({ viewport: { width, height: 850 }, colorScheme: 'dark' });
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    page.setDefaultTimeout(12000);
    await page.goto(base);
    await page.waitForSelector('#feed li');
    assert.equal(await page.evaluate(() => getComputedStyle(document.body).colorScheme), 'light');
    assert.ok(await page.isHidden('#monitor'));
    if (app) {
      await page.click('#account');
      await page.fill('[name=email]', 'admin@test.invalid');
      await page.fill('[name=password]', password);
      await page.click('#authForm [type=submit]');
      await page.waitForSelector('#monitor');
      await page.reload();
      await page.click('#monitor summary');
      await page.waitForSelector('#metrics li');
      assert.match(await page.innerText('#metrics'), /Connected sockets/);
      if (width === 1280 && process.env.DEMO_PATH)
        await page.locator('#monitor').screenshot({ path: process.env.DEMO_PATH });
      await page.click('#monitor summary');
    }
    for (const id of ['card', 'predict', 'chat', 'ask', 'insights', 'replay', 'live']) {
      await page.click('#tab-' + id);
      if (id === 'ask' && app) {
        await page.click('.chips button');
        await page.waitForSelector('#answers details');
      }
      if (id === 'insights') await page.waitForSelector('#stats svg');
      if (id === 'replay') {
        await page.waitForSelector('#snapshot table');
        await page.click('#next');
        await page.click('#back');
      }
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), id);
    }
    if (process.env.VERIFY_AUDIO) {
      for (const lang of ['en', 'hi']) {
        await page.selectOption('#language', lang);
        await page.click('#listen');
        await page.waitForFunction(() =>
          document.querySelector('#speechStatus').textContent.includes('Server voice'),
        );
        await page.click('#listen');
        console.log(width, lang, 'audio playback started');
      }
    }
    if (app) {
      await page.click('#account');
      await page.waitForSelector('#monitor', { state: 'hidden' });
      assert.equal((await page.request.get(base + '/api/admin/metrics')).status(), 401);
    }
    assert.deepEqual(errors, []);
    console.log('PASS', width);
    await page.close();
  }
} finally {
  await browser.close();
  await app?.close();
}

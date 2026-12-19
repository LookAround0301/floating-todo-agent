// Run "npm ci" then "node tests/local-agenda.mjs" on a machine with Edge.
// All data lives in a disposable browser context. No desktop app or network is needed.
import { strict as assert } from 'node:assert';
import { mkdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { currentEntities } from '../src/sync-model.js';

const { chromium } = createRequire(import.meta.url)('playwright');
const previews = fileURLToPath(new URL('../test-results/previews/', import.meta.url));
const origin = 'http://localhost';
const source = fileURLToPath(new URL('../src/', import.meta.url));
const failures = [];
await mkdir(previews, { recursive: true });
const browser = await chromium.launch({ channel: process.env.PLAYWRIGHT_CHANNEL || 'msedge', headless: true });

async function launch(native) {
  const page = await browser.newPage({
    viewport: { width: 340, height: 560 }, deviceScaleFactor: 2,
    locale: 'zh-CN', timezoneId: 'Asia/Shanghai', colorScheme: 'light',
  });
  page.on('pageerror', error => failures.push(error.stack));
  page.setDefaultTimeout(3500);
  await page.route('**/*', route => {
    const { origin: site, pathname } = new URL(route.request().url());
    const file = pathname === '/' ? 'index.html' : pathname.slice(1);
    if (site !== origin || !/^[\w.-]+\.(?:html|js|css)$/.test(file)) return route.abort();
    return route.fulfill({ path: join(source, file) }).catch(() => route.fulfill({ status: 404, body: '' }));
  });
  if (native) await page.clock.install({ time: new Date('2026-12-19T23:54:10+08:00') });
  else await page.clock.setFixedTime(new Date('2026-12-19T09:00:00+08:00'));
  await page.exposeFunction('__resize', size => page.setViewportSize(size));
  await page.addInitScript(native => {
    const scale = native ? 1.25 : 1;
    const monitor = { scaleFactor: scale, workArea: { position: { x: 0, y: 0 }, size: { width: 2560, height: 1380 } } };
    if (native) window.__TAURI_INTERNALS__ = {};
    const position = { x: 1400, y: 60 }, listeners = {};
    class Size { constructor(width, height) { this.width = width; this.height = height; } }
    const noop = async () => {};
    const win = {
      outerPosition: async () => ({ ...position }), scaleFactor: async () => scale,
      innerSize: async () => new Size(Math.round(innerWidth * scale), Math.round(innerHeight * scale)),
      setSize: size => window.__resize(new Size(Math.round(size.width / scale), Math.round(size.height / scale))),
      setResizable: noop, setMinSize: noop, setAlwaysOnTop: noop,
      setIgnoreCursorEvents: noop, startDragging: noop, startResizeDragging: noop,
    };
    window.__TAURI__ = {
      window: {
        PhysicalSize: Size, LogicalSize: Size, getCurrentWindow: () => win,
        currentMonitor: async () => monitor, primaryMonitor: async () => monitor,
      },
      notification: { isPermissionGranted: async () => true },
      event: { listen: async (name, fn) => { listeners[name] = fn; return () => delete listeners[name]; } },
      core: { invoke: async (cmd, args) => {
        if (cmd === 'set_window_screen_position') Object.assign(position, args);
        if (cmd === 'storage_load') return localStorage.getItem('test-storage');
        if (cmd === 'storage_save') {
          const doc = JSON.parse(args.json);
          doc.localGeneration = args.expectedGeneration + 1;
          localStorage.setItem('test-storage', JSON.stringify(doc));
          return doc.localGeneration;
        }
        if (cmd === 'plugin:notification|notify') {
          const history = JSON.parse(sessionStorage.getItem('test-notifications') || '[]');
          history.push(args.options);
          sessionStorage.setItem('test-notifications', JSON.stringify(history));
        }
      } },
    };
    window.__quickCapture = () => listeners['quick-capture']();
    window.__position = position;
  }, native);
  await page.goto(origin);
  await page.locator(native ? '.mini-count' : '#main-input').waitFor();
  return page;
}

async function test(name, run, native = false) {
  let page;
  try {
    page = await launch(native);
    const $ = s => page.locator(s);
    const row = text => $('.row').filter({ hasText: text });
    const screenshot = async name => {
      await page.mouse.move(0, 0);
      await page.screenshot({ path: join(previews, 'agenda-' + name + '.png'), omitBackground: true, animations: 'disabled' });
    };
    const go = async date => {
      await $('[data-act="more-date"]').click();
      await $('#schedule-date').fill(date);
      await $('.schedule-submit').click();
      await $('.schedule-overlay').waitFor({ state: 'detached' });
    };
    const setClock = async (time, repeat = 'none', lead = '0') => {
      const [h, m] = time.split(':');
      await $('#schedule-hour').fill(h);
      await $('#schedule-minute').fill(m);
      await $('#schedule-repeat').selectOption(repeat);
      await $('#schedule-lead').selectOption(lead);
    };
    const enter = async text => {
      await $('#main-input').fill(text);
      await $('#main-input').press('Enter');
    };
    const saved = async title => {
      const doc = await page.evaluate(() => JSON.parse(localStorage.getItem('floating-todo/v3-preview')));
      const hits = [...currentEntities(doc).values()].filter(r => r.entityType === 'task' && !r.deleted && r.payload.title === title);
      assert.equal(hits.length, 1, 'expected one saved task named ' + title);
      return hits[0].payload;
    };
    await run({ page, $, row, screenshot, go, setClock, enter, saved });
    console.log('PASS', name);
  } catch (error) {
    failures.push(name + ': ' + error.stack);
    if (page) await page.screenshot({ path: join(previews, 'agenda-failed-' + name + '.png'), omitBackground: true });
  } finally {
    await page?.close();
  }
}

try {
  await test('calendar', async ({ page, $, row, saved, screenshot, setClock }) => {
    await $('[data-act="more-date"]').click();
    await $('[data-step="1"]').click();
    await $('[data-date="2027-01-08"]').click();
    assert.match(await $('.more-day.sel').innerText(), /1月8日/);
    await $('#main-input').fill('项目方案评审');
    await $('.composer [data-act="draft-time"]').click();
    assert.equal(await $('#schedule-date').inputValue(), '2027-01-08');
    await setClock('15:37', 'none', '10');
    await screenshot('plan');
    await $('.schedule-submit').click();
    assert.match(await $('.agenda-hint').innerText(), /15:37/);
    await screenshot('draft');
    await $('#main-input').press('Enter');
    await page.reload();
    assert.match(await $('.more-day.sel').innerText(), /1月8日/);
    const chip = row('项目方案评审').locator('.time-chip');
    assert.match(await chip.innerText(), /15:37.*提前10/);
    await chip.click();
    assert.equal(await $('#schedule-lead').inputValue(), '10');
    await setClock('16:43', 'weekly', '10');
    await $('.schedule-submit').click();
    await page.reload();
    await chip.waitFor();
    const task = await saved('项目方案评审');
    assert.deepEqual([task.scheduledDate, task.time, task.repeat, task.leadMinutes], ['2027-01-08', '16:43', 'weekly', 10]);
    await $('[data-act="more-date"]').click();
    for (const day of ['08', '15', '22', '29']) assert.equal(await $('.has-tasks[data-date="2027-01-' + day + '"]').count(), 1);
    await screenshot('calendar');
    await $('[data-date="2027-01-08"]').click();
    await row('项目方案评审').locator('.check').click();
    await page.reload();
    await row('项目方案评审').locator('.check.on').waitFor();
    await $('[data-act="more-date"]').click();
    await $('[data-date="2027-01-15"]').click();
    await row('项目方案评审').locator('.check:not(.on)').waitFor();
  });

  await test('repeat', async ({ page, $, row, screenshot, enter, go, saved }) => {
    await enter('工作日 09:07 查看日报 提前10分钟');
    await row('查看日报').waitFor();
    const task = await saved('查看日报');
    assert.deepEqual([task.scheduledDate, task.repeat, task.time, task.leadMinutes], ['2026-12-21', 'weekdays', '09:07', 10]);
    await row('查看日报').locator('.check').click();
    await go('2026-12-22');
    await row('查看日报').locator('.check:not(.on)').waitFor();
    await go('2026-12-26');
    assert.equal(await row('查看日报').count(), 0);
    await enter('每月31号 17:05 提交月报');
    await go('2027-02-28');
    await row('提交月报').locator('.check').click();
    await go('2027-03-31');
    await row('提交月报').locator('.check:not(.on)').waitFor();
    await enter('15:37 评审方案');
    await enter('18:15 整理会议纪要');
    await screenshot('panel');
    await page.emulateMedia({ colorScheme: 'dark' });
    await screenshot('dark');
    await page.reload();
    await row('评审方案').locator('.time-chip').waitFor();
    assert.equal((await saved('评审方案')).scheduledDate, '2027-03-31');
    await go('2027-02-28');
    await row('提交月报').locator('.check.on').waitFor();
  });

  await test('quick', async ({ page, $, go, row, screenshot, saved, setClock }) => {
    const mode = name => $('html[data-window-mode="' + name + '"]').waitFor();
    await $('[data-act="collapse"]').click();
    await mode('mini');
    await page.evaluate(() => window.__quickCapture());
    await $('#quick-input').fill('下周一下午3点开会 提前10分钟');
    await $('#quick-input').press('Enter');
    await mode('mini');
    let task = await saved('开会');
    assert.deepEqual([task.scheduledDate, task.time, task.leadMinutes], ['2026-12-21', '15:00', 10]);
    await $('.mini-add').click();
    await $('#quick-input').fill('安排下一次技术交流');
    await $('.quick-time').click();
    await $('#schedule-date').fill('2027-01-20');
    await setClock('14:36', 'weekly', '10');
    await screenshot('quick-plan');
    await $('.schedule-submit').click();
    await mode('quick');
    await $('#quick-input').waitFor();
    assert.equal(await $('#quick-input').inputValue(), '安排下一次技术交流');
    assert.match(await $('.quick-time').innerText(), /14:36/);
    await screenshot('quick');
    await $('[data-act="quick-submit"]').click();
    await mode('mini');
    task = await saved('安排下一次技术交流');
    assert.deepEqual([task.scheduledDate, task.time, task.repeat, task.leadMinutes], ['2027-01-20', '14:36', 'weekly', 10]);
    await $('.mini-peek').click();
    await mode('stack');
    await $('.mini-peek').click();
    await mode('tasks');
    await screenshot('recent');
    await $('.mini-count').click();
    await go('2027-01-20');
    await row('安排下一次技术交流').locator('.check:not(.on)').waitFor();
  });
  await test('input', async ({ page, $, row, saved, screenshot }) => {
    await $('.composer [data-act="draft-time"]').click();
    await page.keyboard.type('8:37');
    await $('#schedule-repeat').selectOption('daily');
    await $('#schedule-lead').selectOption('10');
    await $('.schedule-submit').click();
    await $('#main-input').fill('阅读技术论文');
    await $('#main-input').press('Enter');
    const task = await saved('阅读技术论文');
    assert.deepEqual([task.time, task.repeat, task.leadMinutes], ['08:37', 'daily', 10]);
    await row('阅读技术论文').locator('.time-chip').click();
    await $('#schedule-hour').fill('24');
    await $('.schedule-submit').click();
    await $('.schedule-error').waitFor();
    await page.keyboard.press('Escape');
    assert.equal((await saved('阅读技术论文')).time, '08:37');
    await page.setViewportSize({ width: 300, height: 280 });
    await screenshot('small');
    const rect = await $('#main-input').boundingBox();
    assert.ok(rect && rect.y + rect.height < 280, 'small panel must keep the main input accessible');
  });

  await test('midnight', async ({ page, $, enter, row }) => {
    const history = () => page.evaluate(() => JSON.parse(sessionStorage.getItem('test-notifications') || '[]'));
    const boot = async () => {
      await page.waitForFunction(() => innerWidth === 188 && innerHeight === 68 && window.__position.x === 2320);
      assert.deepEqual(await page.evaluate(() => window.__position), { x: 2320, y: 21 });
    };
    await boot();
    await $('.mini-count').click();
    await enter('明天 00:05 检查发布 提前10分钟');
    await enter('明天 00:05 取消的计划 提前10分钟');
    await row('取消的计划').locator('.check').click();
    assert.deepEqual(await history(), []);
    await page.clock.fastForward(60_000);
    let notices = await history();
    assert.equal(notices.length, 1);
    assert.match(notices[0].title, /提前提醒/);
    assert.match(notices[0].body, /明天 00:05\s+检查发布/);
    await page.reload();
    await boot();
    assert.equal((await history()).length, 1);
    await page.clock.fastForward(9 * 60_000);
    assert.equal((await history()).length, 1);
    await page.clock.fastForward(60_000);
    notices = await history();
    assert.equal(notices.length, 2);
    assert.match(notices[1].title, /到点提醒/);
    assert.match(notices[1].body, /^00:05\s+检查发布/);
    await page.reload();
    await boot();
    assert.equal((await history()).length, 2);
  }, true);
} finally {
  await browser.close();
}

if (failures.length) {
  console.error([...new Set(failures)].join('\n'));
  process.exitCode = 1;
}

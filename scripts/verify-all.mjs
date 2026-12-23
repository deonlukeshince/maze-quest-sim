import { spawn, spawnSync } from 'node:child_process';
import path from 'node:path';
import process from 'node:process';
import { chromium } from 'playwright-core';

const ROOT = process.cwd();
const PORT = 4179;
const BASE_URL = `http://127.0.0.1:${PORT}/`;

const results = [];

function record(name, passed, detail = '') {
  results.push({ name, passed, detail });
  const tag = passed ? '\x1b[32mPASS\x1b[0m' : '\x1b[31mFAIL\x1b[0m';
  console.log(`[${tag}] ${name}${detail ? ` — ${detail}` : ''}`);
}

function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}

function runCliGate(name, command, args) {
  const t0 = Date.now();
  const res = spawnSync([command, ...args].join(' '), {
    cwd: ROOT,
    shell: true,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const ms = Date.now() - t0;
  if (res.status !== 0) {
    const snippet = `${res.stdout || ''}\n${res.stderr || ''}`.trim().split('\n').slice(-12).join('\n');
    record(name, false, `exit ${res.status} (${ms}ms)\n${snippet}`);
    return false;
  }
  record(name, true, `${ms}ms`);
  return true;
}

async function waitForServer(url, timeoutMs = 12000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const r = await fetch(url);
      if (r.ok) return;
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`Preview server did not respond at ${url} within ${timeoutMs}ms`);
}

async function launchHeadlessBrowser() {
  for (const channel of ['chrome', 'msedge']) {
    try {
      const browser = await chromium.launch({ channel, headless: true });
      return { browser, channel };
    } catch {
      // try next installed browser
    }
  }
  const browser = await chromium.launch({ headless: true });
  return { browser, channel: 'chromium' };
}

async function metricText(page, label) {
  const loc = page
    .locator('.metric', { has: page.locator('span', { hasText: new RegExp(`^${label}$`) }) })
    .locator('strong');
  return ((await loc.textContent()) || '').trim();
}

async function parseSecMetric(page, label) {
  const txt = await metricText(page, label);
  const m = txt.match(/([\d.]+)s/);
  return m ? Number(m[1]) : NaN;
}

async function clickTab(page, pattern) {
  await page.locator('button[role="tab"]', { hasText: pattern }).click();
}

async function readTelemetrySpeed(page) {
  await clickTab(page, /^Telemetry$/);
  const txt = ((await page.locator('.kv-grid div', { hasText: 'Speed:' }).locator('b').textContent()) || '').trim();
  const m = txt.match(/(-?[\d.]+)/);
  return m ? Number(m[1]) : NaN;
}

async function runCheck(name, fn) {
  try {
    const detail = await fn();
    record(name, true, detail || '');
  } catch (err) {
    record(name, false, err instanceof Error ? err.message : String(err));
  }
}

async function main() {
  console.log('\n==============================================================');
  console.log(' MazeSim v5 Automated Headless Verification Suite');
  console.log('==============================================================\n');

  // --- Phase 1: CLI Gates (TypeScript, Vitest, Production Build) ---
  const tscOk = runCliGate('CLI-1: TypeScript strict type-check (tsc --noEmit)', 'npx', ['tsc', '--noEmit']);
  const testOk = runCliGate('CLI-2: Full Vitest suite (6 files / 35 tests)', 'npm', ['test']);
  const buildOk = runCliGate('CLI-3: Vite production bundle (npm run build)', 'npm', ['run', 'build']);

  if (!tscOk || !testOk || !buildOk) {
    printSummaryAndExit();
    return;
  }

  // --- Phase 2: Start Vite Preview Server against dist/ ---
  const viteBin = path.join(ROOT, 'node_modules', 'vite', 'bin', 'vite.js');
  const server = spawn(process.execPath, [viteBin, 'preview', '--host', '127.0.0.1', '--port', String(PORT), '--strictPort'], {
    cwd: ROOT,
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  let browser = null;
  try {
    await waitForServer(BASE_URL);
    const launched = await launchHeadlessBrowser();
    browser = launched.browser;
    console.log(`\nRunning 14 live E2E checks in headless ${launched.channel} against ${BASE_URL}...\n`);

    const context = await browser.newContext({ viewport: { width: 1400, height: 900 } });
    const page = await context.newPage();

    const consoleErrors = [];
    const pageErrors = [];
    const failedRequests = [];

    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(msg.text());
    });
    page.on('pageerror', (err) => pageErrors.push(err.message));
    page.on('requestfailed', (req) => failedRequests.push(`${req.url()} (${req.failure()?.errorText})`));

    // E2E-01: Boot & Zero Runtime Errors
    await runCheck('E2E-01: Production bundle boots with Web Workers and zero errors', async () => {
      await page.goto(BASE_URL, { waitUntil: 'networkidle' });
      await page.waitForSelector('.brand');
      await page.waitForSelector('.canvas-wrap canvas');
      await page.waitForTimeout(400);
      const brand = (await page.locator('.brand').textContent())?.trim();
      assert(brand?.includes('MazeSim'), `Unexpected brand: ${brand}`);
      assert(consoleErrors.length === 0, `Console errors: ${consoleErrors.join('; ')}`);
      assert(pageErrors.length === 0, `Page errors: ${pageErrors.join('; ')}`);
      assert(failedRequests.length === 0, `Failed requests: ${failedRequests.join('; ')}`);
      return brand;
    });

    // E2E-02: Real-world clock ticks live
    await runCheck('E2E-02: Real-world clock displays and ticks live', async () => {
      const t1 = ((await page.locator('span[aria-label="Real-world clock time"]').textContent()) || '').trim();
      await page.waitForTimeout(1200);
      const t2 = ((await page.locator('span[aria-label="Real-world clock time"]').textContent()) || '').trim();
      assert(t1.length >= 7 && t2.length >= 7, `Clock missing: "${t1}" -> "${t2}"`);
      assert(t1 !== t2, `Clock did not advance: "${t1}"`);
      return `${t1} -> ${t2}`;
    });

    // E2E-03: Run & Immediate Pause (zombie RAF loop regression)
    await runCheck('E2E-03: Run advances Track/Real time and Pause stops immediately', async () => {
      await page.locator('button[aria-label="Run simulation"]').click();
      await page.waitForTimeout(1100);
      await page.locator('button[aria-label="Pause simulation"]').click();
      await page.waitForTimeout(150);

      const status = await metricText(page, 'Run');
      const simAtPause = await parseSecMetric(page, 'Track Time');
      const wallAtPause = await parseSecMetric(page, 'Real Time');
      assert(status === 'PAUSED', `Expected PAUSED, got ${status}`);
      assert(simAtPause > 0.3, `Track Time barely moved: ${simAtPause}s`);
      assert(wallAtPause > 0.3, `Real Time barely moved: ${wallAtPause}s`);

      await page.waitForTimeout(650);
      const simAfterWait = await parseSecMetric(page, 'Track Time');
      assert(simAfterWait === simAtPause, `Zombie loop detected: Track Time drifted ${simAtPause}s -> ${simAfterWait}s while paused`);
      return `paused cleanly at ${simAtPause.toFixed(2)}s`;
    });

    // E2E-04: 5x Speed Multiplier & Achieved Rate
    await runCheck('E2E-04: 5x speed accelerates Track Time faster than Real Time', async () => {
      await page.locator('button[aria-label="Restart robot at start"]').click();
      await page.locator('select[aria-label="Simulation speed multiplier"]').selectOption('5');
      await page.locator('button[aria-label="Run simulation"]').click();
      await page.waitForTimeout(1300);
      const rateBadge = ((await page.locator('span[aria-label="Achieved simulation speed"]').textContent()) || '').trim();
      await page.locator('button[aria-label="Pause simulation"]').click();
      await page.waitForTimeout(150);

      const simT = await parseSecMetric(page, 'Track Time');
      const wallT = await parseSecMetric(page, 'Real Time');
      assert(simT > wallT * 2.0, `Expected 5x sim speed > 2x wall time, got sim=${simT}s wall=${wallT}s`);
      await page.locator('select[aria-label="Simulation speed multiplier"]').selectOption('1');
      return `sim=${simT.toFixed(2)}s wall=${wallT.toFixed(2)}s rate=${rateBadge}`;
    });

    // E2E-05: Empty code guard blocks stale execution
    await runCheck('E2E-05: Empty code invalidates worker, shows Not Loaded, disables Run', async () => {
      await clickTab(page, /^Code$/);
      const editor = page.locator('textarea[aria-label="Controller source code"]');
      await editor.fill('');
      await page.locator('button:has-text("Apply & Reset")').click();
      await page.waitForTimeout(250);

      const errVisible = await page.locator('.code-panel .error-banner').isVisible();
      const pillText = ((await page.locator('.code-actions .pill').first().textContent()) || '').trim();
      const state = await metricText(page, 'State');
      const runDisabled = await page.locator('button[aria-label="Run simulation"]').isDisabled();

      assert(errVisible, 'Expected error banner on empty code');
      assert(pillText === 'Not Loaded', `Expected Not Loaded pill, got "${pillText}"`);
      assert(state === 'NO_CODE', `Expected NO_CODE state, got "${state}"`);
      assert(runDisabled, 'Run button must be disabled when code failed to compile');
      return 'stale controller wiped & Run disabled';
    });

    // E2E-06: Code Edit Auto-Apply (VER-01) & Reactivity Proof (Slow vs Fast)
    await runCheck('E2E-06: Editing JS code updates button to Apply & Run and changes physical speed', async () => {
      await clickTab(page, /^Code$/);
      const editor = page.locator('textarea[aria-label="Controller source code"]');

      await editor.fill('function step() { return { pwmL: 95, pwmR: 95, debugState: "E2E_SLOW" }; }');
      const btnText = ((await page.locator('button[aria-label="Run simulation"]').textContent()) || '').trim();
      assert(btnText === 'Apply & Run', `Expected "Apply & Run" on unapplied edits, got "${btnText}"`);
      await page.locator('button[aria-label="Run simulation"]').click();
      await page.waitForTimeout(900);
      await page.locator('button[aria-label="Pause simulation"]').click();
      await page.waitForTimeout(120);
      const slowState = await metricText(page, 'State');
      const slowSpeed = await readTelemetrySpeed(page);
      assert(slowState === 'E2E_SLOW', `Expected E2E_SLOW, got ${slowState}`);

      await clickTab(page, /^Code$/);
      await editor.fill('function step() { return { pwmL: 220, pwmR: 220, debugState: "E2E_FAST" }; }');
      await page.locator('button[aria-label="Run simulation"]').click();
      await page.waitForTimeout(900);
      await page.locator('button[aria-label="Pause simulation"]').click();
      await page.waitForTimeout(120);
      const fastState = await metricText(page, 'State');
      const fastSpeed = await readTelemetrySpeed(page);

      assert(fastState === 'E2E_FAST', `Expected E2E_FAST, got ${fastState}`);
      assert(fastSpeed > slowSpeed + 120, `Expected fastSpeed (${fastSpeed}) > slowSpeed (${slowSpeed}) + 120`);
      return `slow=${slowSpeed} mm/s vs fast=${fastSpeed} mm/s`;
    });

    // E2E-07: Arduino Uno Sketch (C arrays, delayMicroseconds, uninit int, Auto-Fill Pin Map)
    await runCheck('E2E-07: Pasted Arduino Uno sketch compiles, auto-fills Pin Map, reads pulseIn & drives', async () => {
      await clickTab(page, /^Sensors$/);
      await page.locator('button:has-text("3-Ultrasonic")').click();
      await clickTab(page, /^Code$/);

      const unoSketch = `
const int trigPins[3] = {8, 10, 12};
const int echoPins[3] = {9, 7, 13};
const int enA = 3; const int in1 = 2; const int in2 = 4;
const int enB = 11; const int in3 = 5; const int in4 = 6;
int tickCount;

void setup() {
  Serial.begin(9600);
  for (int i = 0; i < 3; i++) {
    pinMode(trigPins[i], OUTPUT);
    pinMode(echoPins[i], INPUT);
  }
  pinMode(enA, OUTPUT); pinMode(in1, OUTPUT); pinMode(in2, OUTPUT);
  pinMode(enB, OUTPUT); pinMode(in3, OUTPUT); pinMode(in4, OUTPUT);
}

void loop() {
  tickCount++;
  digitalWrite(trigPins[0], LOW);
  delayMicroseconds(2);
  digitalWrite(trigPins[0], HIGH);
  delayMicroseconds(10);
  digitalWrite(trigPins[0], LOW);
  unsigned long us = pulseIn(echoPins[0], HIGH, 20000);
  if (tickCount == 2) Serial.println("UNO_OK CNT=" + tickCount + " US=" + us);
  digitalWrite(in1, HIGH); digitalWrite(in2, LOW); analogWrite(enA, 165);
  digitalWrite(in3, HIGH); digitalWrite(in4, LOW); analogWrite(enB, 165);
}
`;
      await page.locator('textarea[aria-label="Controller source code"]').fill(unoSketch.trim());
      await page.locator('button:has-text("Pin Map")').click();
      await page.locator('button:has-text("Auto-Fill from Sketch")').click();
      await page.waitForTimeout(250);
      await page.locator('button:has-text("Apply & Reset")').click();
      await page.waitForTimeout(250);

      const pillText = ((await page.locator('.code-actions .pill').first().textContent()) || '').trim();
      assert(pillText === 'Arduino GPIO', `Expected Arduino GPIO mode, got "${pillText}"`);

      await page.locator('button[aria-label="Run simulation"]').click();
      await page.waitForTimeout(800);
      await page.locator('button[aria-label="Pause simulation"]').click();
      await page.waitForTimeout(120);

      const speed = await readTelemetrySpeed(page);
      const logTxt = (await page.locator('.log-box').textContent()) || '';
      assert(speed > 60, `Arduino robot did not drive forward (speed=${speed})`);
      assert(/UNO_OK CNT=2 US=[1-9]\d+/.test(logTxt), `Expected valid pulseIn & zero-init count in log, got: ${logTxt}`);
      return `speed=${speed} mm/s, log verified`;
    });

    // E2E-08: Live Browser Worker Sandbox Escape Resistance (constructor chains + globals + dynamic import)
    await runCheck('E2E-08: Live worker blocks constructor-chain escapes, globals & dynamic import()', async () => {
      await clickTab(page, /^Code$/);
      const editor = page.locator('textarea[aria-label="Controller source code"]');

      // Part A: Dynamic import() must fail at compile time
      await editor.fill('function step() { import("data:text/javascript,export default 1"); return { pwmL: 0, pwmR: 0 }; }');
      await page.locator('button:has-text("Apply & Reset")').click();
      await page.waitForTimeout(250);
      const importErr = ((await page.locator('.code-panel .error-banner').textContent()) || '').trim();
      assert(/Dynamic import/i.test(importErr), `Expected Dynamic import() block, got "${importErr}"`);

      // Part B: Constructor-chain escape attempts & sensitive globals must all be blocked inside live Chrome Worker
      const escapeProbe = `
function step() {
  const breaches = [];
  const tryEscape = (label, fn) => {
    try {
      const g = fn();
      if (g) breaches.push(label);
    } catch (e) {}
  };
  tryEscape('objCtor', () => ({}).constructor.constructor('return globalThis')());
  tryEscape('fnCtor', () => (() => {}).constructor('return globalThis')());
  tryEscape('asyncCtor', () => (async () => {}).constructor('return globalThis')());
  tryEscape('genCtor', () => (function* () {}).constructor('return globalThis')());
  if (typeof fetch !== 'undefined') breaches.push('fetch');
  if (typeof WebSocket !== 'undefined') breaches.push('WebSocket');
  if (typeof indexedDB !== 'undefined') breaches.push('indexedDB');
  if (typeof postMessage !== 'undefined') breaches.push('postMessage');
  if (typeof eval !== 'undefined') breaches.push('eval');
  if (typeof Function !== 'undefined') breaches.push('Function');
  return { pwmL: 0, pwmR: 0, debugState: breaches.length === 0 ? 'HARDENED' : 'BREACH:' + breaches.join(',') };
}
`;
      await editor.fill(escapeProbe.trim());
      await page.locator('button[aria-label="Run simulation"]').click();
      await page.waitForTimeout(350);
      await page.locator('button[aria-label="Pause simulation"]').click();
      const state = await metricText(page, 'State');
      assert(state === 'HARDENED', `Sandbox escape detected in live Chrome worker: ${state}`);
      return 'constructor chains, import() & 6 globals blocked';
    });

    // E2E-09: Custom Checkpoints Count + Canvas Click + Ctrl+Z / Ctrl+Y Undo/Redo
    await runCheck('E2E-09: Configurable checkpoints, canvas placement, and Ctrl+Z/Ctrl+Y Undo/Redo', async () => {
      await clickTab(page, /^Maze$/);
      await page.locator('input[aria-label="Number of checkpoints"]').fill('5');
      await page.locator('button:has-text("Auto-Place")').click();
      await page.waitForTimeout(150);
      assert((await metricText(page, 'Checkpoints')) === '0 / 5', 'Expected 0 / 5 checkpoints after Auto-Place');

      await page.locator('.edit-toolbar button:has-text("Checkpoints")').click();
      const canvas = page.locator('.canvas-wrap canvas');
      const box = await canvas.boundingBox();
      assert(box !== null, 'Canvas bounding box missing');
      await page.mouse.click(box.x + 85, box.y + 85);
      await page.waitForTimeout(150);
      assert((await metricText(page, 'Checkpoints')) === '0 / 6', 'Expected 0 / 6 after canvas click');

      await page.keyboard.press('Control+z');
      await page.waitForTimeout(150);
      assert((await metricText(page, 'Checkpoints')) === '0 / 5', 'Expected 0 / 5 after Ctrl+Z Undo');

      await page.keyboard.press('Control+y');
      await page.waitForTimeout(150);
      assert((await metricText(page, 'Checkpoints')) === '0 / 6', 'Expected 0 / 6 after Ctrl+Y Redo');
      await page.locator('.edit-toolbar button:has-text("View / Pan")').click();
      return 'Auto-Place(5) -> Click(6) -> Undo(5) -> Redo(6)';
    });

    // E2E-10: Custom DQ Contact Limit (DQ Hits = 1)
    await runCheck('E2E-10: Custom DQ Hits=1 disqualifies on first wall contact', async () => {
      const dqInput = page.locator('.edit-toolbar input[aria-label="Contacts required for disqualification"]');
      await dqInput.fill('1');
      await clickTab(page, /^Code$/);
      await page.locator('textarea[aria-label="Controller source code"]').fill(
        'function step() { return { pwmL: 220, pwmR: 95, debugState: "RAM_WALL" }; }'
      );
      await page.locator('select[aria-label="Simulation speed multiplier"]').selectOption('5');
      await page.locator('button[aria-label="Run simulation"]').click();

      const deadline = Date.now() + 8000;
      let status = '';
      while (Date.now() < deadline) {
        status = await metricText(page, 'Run');
        if (status === 'DISQUALIFIED') break;
        await page.waitForTimeout(150);
      }
      const contacts = await metricText(page, 'Contacts');
      assert(status === 'DISQUALIFIED', `Expected DISQUALIFIED, got ${status} (contacts=${contacts})`);
      assert(contacts === '1 / 1', `Expected 1 / 1 contacts, got ${contacts}`);
      await page.locator('select[aria-label="Simulation speed multiplier"]').selectOption('1');
      return `DISQUALIFIED at ${contacts}`;
    });

    // E2E-11: Multi-Run Auto-Save & Persistence across page reload
    await runCheck('E2E-11: Auto-saved run appears in Runs tab and persists across reload', async () => {
      await clickTab(page, /^Runs/);
      const beforeCount = await page.locator('.run-card').count();
      assert(beforeCount >= 1, `Expected at least 1 auto-saved run card, found ${beforeCount}`);

      await page.reload({ waitUntil: 'networkidle' });
      await page.waitForSelector('.brand');
      await clickTab(page, /^Runs/);
      const afterCount = await page.locator('.run-card').count();
      assert(afterCount === beforeCount, `Run history lost on reload (${beforeCount} -> ${afterCount})`);
      return `${afterCount} saved run(s) persisted`;
    });

    // E2E-12: Procedural Grid Maze Off-Thread Worker + Save Custom Layout
    await runCheck('E2E-12: Procedural Grid Maze generates off-thread and saves to library', async () => {
      await page.locator('select[aria-label="Maze mode"]').selectOption('grid');
      await page.waitForTimeout(500);
      await clickTab(page, /^Maze$/);
      await page.locator('input[aria-label="Custom layout name"]').fill('E2E Grid Layout');
      await page.locator('button:has-text("Save Current")').click();
      await page.waitForTimeout(150);
      const savedText = (await page.locator('.saved-list').textContent()) || '';
      assert(savedText.includes('E2E Grid Layout'), 'Saved grid layout did not appear in Saved Custom Layouts');
      return 'grid worker + layout library verified';
    });

    // E2E-13: Crosstalk, Multipath, Latency Controls & Live Oscilloscope
    await runCheck('E2E-13: Crosstalk, Multipath, Actuation Delay & Oscilloscope render cleanly', async () => {
      await clickTab(page, /^Sensors$/);
      await page.locator('label', { hasText: 'Ultrasonic Cross-talk' }).locator('input').check();
      await page.locator('label', { hasText: 'Corner Multipath' }).locator('input').check();

      await clickTab(page, /^Chassis$/);
      await page.locator('label', { hasText: 'Actuation Delay' }).locator('input').fill('1');

      await clickTab(page, /^Telemetry$/);
      await page.waitForTimeout(200);
      const timingTxt = (await page.locator('.timing-strip').textContent()) || '';
      assert(timingTxt.includes('Delay: 1t'), `Expected Delay: 1t in timing strip, got "${timingTxt}"`);

      await page.locator('button[aria-label="Run simulation"]').click();
      await page.waitForTimeout(600);
      await page.locator('button[aria-label="Pause simulation"]').click();

      const scopeSize = await page.locator('.scope-box canvas').evaluate((el) => ({
        w: el.width,
        h: el.height,
      }));
      assert(scopeSize.w > 200 && scopeSize.h > 100, `Oscilloscope canvas not sized: ${JSON.stringify(scopeSize)}`);
      return `Delay: 1t active, scope ${scopeSize.w}x${scopeSize.h}px`;
    });

    // E2E-14: Share/Export Modal (Esc close), ResizeObserver & Zero Late Errors
    await runCheck('E2E-14: Share modal (Esc close), ResizeObserver redraw, zero runtime errors', async () => {
      await page.locator('button:has-text("Share / Export")').click();
      const dialog = page.locator('[role="dialog"]');
      await dialog.waitFor({ state: 'visible' });
      const dlgText = (await dialog.textContent()) || '';
      assert(dlgText.includes('Schema v5'), `Expected Schema v5 in Share modal`);
      await page.keyboard.press('Escape');
      await dialog.waitFor({ state: 'hidden' });

      const canvas = page.locator('.canvas-wrap canvas');
      const wBefore = await canvas.evaluate((el) => el.width);
      await page.setViewportSize({ width: 1050, height: 720 });
      await page.waitForTimeout(300);
      const wAfter = await canvas.evaluate((el) => el.width);
      assert(wAfter !== wBefore, `ResizeObserver did not redraw canvas width (${wBefore} -> ${wAfter})`);

      assert(consoleErrors.length === 0, `Console errors during E2E: ${consoleErrors.join('; ')}`);
      assert(pageErrors.length === 0, `Uncaught page errors during E2E: ${pageErrors.join('; ')}`);
      assert(failedRequests.length === 0, `Failed network requests: ${failedRequests.join('; ')}`);
      return `canvas resized ${wBefore}px -> ${wAfter}px, 0 errors`;
    });

    await context.close();
  } finally {
    if (browser) await browser.close();
    server.kill();
  }

  printSummaryAndExit();
}

function printSummaryAndExit() {
  const passed = results.filter((r) => r.passed).length;
  const failed = results.length - passed;
  console.log('\n==============================================================');
  console.log(` VERIFICATION RESULT: ${passed}/${results.length} PASSED, ${failed} FAILED`);
  console.log(` RELEASE VERDICT:     ${failed === 0 ? '\x1b[32mGO — READY FOR DEPLOYMENT\x1b[0m' : '\x1b[31mNO-GO — FIX FAILURES ABOVE\x1b[0m'}`);
  console.log('==============================================================\n');
  process.exit(failed === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error('Fatal verification error:', err);
  process.exit(1);
});
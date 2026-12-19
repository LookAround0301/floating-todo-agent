// Probe an already running desktop build. Never change tasks, startup settings,
// WebView policies or window position, and never start a second desktop process.
import assert from 'node:assert/strict';
import { execute, exitCode } from '../cli.mjs';

if (process.platform !== 'win32' || process.argv.length > 2) {
  throw new Error('Start the Windows desktop app first, then run npm run test:native without arguments.');
}
const status = await execute(['status'], { launch: async () => {}, timeoutMs: 20_000 });
if (exitCode(status) !== 0) {
  throw new Error('No response from the desktop app. Start it and retry. ' + status.error);
}
assert.match(status.version, /^\d+\.\d+\.\d+/);
assert.match(status.today, /^\d{4}-\d{2}-\d{2}$/);
assert.ok(status.timeZone);
assert.equal(typeof status.reminders, 'boolean');
assert.ok(status.window.width > 0 && status.window.height > 0);
assert.ok(status.window.opacity > 0 && status.window.opacity <= 1);
console.log('PASS desktop status and local Agent connection', status.version);

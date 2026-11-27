'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const REPO_ROOT = path.resolve(__dirname, '..');
const CLI_PATH = path.join(REPO_ROOT, 'tools', 'heartbeat', 'cli.js');

const {
  compileSchedule,
  createJob,
  loadJob,
  addWave,
  bindJob,
  setJobStatus,
  startWave,
  recordTick,
  readHistory,
  listJobs,
  deleteJob,
} = require('../tools/heartbeat/lib/store');
const { buildWakeupPrompt, parseHeartbeatDecision, buildSidecarConfig } = require('../tools/heartbeat/lib/protocol');
const { evaluateDeliverable } = require('../tools/heartbeat/lib/verify');
const { installPlugin, uninstallPlugin, checkStatus } = require('../install');

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test('plugin.json uses only valid Antigravity top-level fields and SKILL.md is well-formed', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'plugin.json'), 'utf8'));
  const allowed = new Set([
    'name',
    'displayName',
    'version',
    'description',
    'logo',
    'suggestedPrompts',
    'author',
    'homepage',
    'repository',
    'disabled',
  ]);
  for (const key of Object.keys(manifest)) {
    assert.ok(allowed.has(key), `Unexpected manifest key: ${key}`);
  }
  assert.equal(manifest.name, 'agy-heartbeat');
  assert.ok(fs.existsSync(path.join(REPO_ROOT, manifest.logo)));

  const skill = fs.readFileSync(path.join(REPO_ROOT, 'skills', 'heartbeat', 'SKILL.md'), 'utf8');
  assert.match(skill, /^---\r?\nname:\s*heartbeat\r?\ndescription:/);
});

test('compileSchedule translates intervals and explicit crons cleanly', () => {
  assert.deepEqual(compileSchedule({ intervalMinutes: 20 }), {
    intervalMinutes: 20,
    cronExpression: '*/20 * * * *',
    rrule: 'FREQ=MINUTELY;INTERVAL=20',
  });
  assert.deepEqual(compileSchedule({ intervalMinutes: 120 }), {
    intervalMinutes: 120,
    cronExpression: '0 */2 * * *',
    rrule: 'FREQ=HOURLY;INTERVAL=2',
  });
  assert.equal(compileSchedule({ cronExpression: '5,25,45 * * * *' }).cronExpression, '5,25,45 * * * *');
  assert.throws(() => compileSchedule({ cronExpression: '* * *' }), /5 fields/);
});

test('wave 1->2 full lifecycle: quiet ticks, verify, advance, retry, and auto-stop on completion', () => {
  const root = makeTempDir('agy-hb-root-');
  const outDir = path.join(root, 'out');

  createJob(root, {
    id: 'gemini-5waves',
    name: 'Gemini Wave 1-2',
    intervalMinutes: 20,
    account: 'ultra',
    targetUrl: 'https://gemini.google.com/u/1/app/demo',
    outputDir: outDir,
  });

  addWave(root, 'gemini-5waves', {
    id: 'wave-1',
    title: 'Wave 1 Research',
    prompt: 'Execute Wave 1 research.',
    maxRetries: 2,
    acceptance: { minChars: 30, requireHeadings: true, mustInclude: ['Wave 1'] },
  });
  addWave(root, 'gemini-5waves', {
    id: 'wave-2',
    title: 'Wave 2 Synthesis',
    prompt: 'Execute Wave 2 synthesis based on Wave 1.',
    maxRetries: 2,
    acceptance: { minChars: 20, requireCitations: true },
  });

  bindJob(root, 'gemini-5waves', {
    scheduleTaskId: 'task-999',
    browserSubagentId: 'sub-browser-1',
  });

  const started = startWave(root, 'gemini-5waves', 'wave-1');
  assert.equal(started.wave.status, 'RUNNING');
  assert.equal(started.prompt, 'Execute Wave 1 research.');

  // Quiet polling tick while Wave 1 is still running
  const t1 = recordTick(root, 'gemini-5waves', {
    decision: 'DONT_NOTIFY',
    waveStatus: 'RUNNING',
    message: 'Wave 1 still generating',
  });
  assert.equal(t1.nextAction, 'WAIT_NEXT_TICK');
  assert.equal(t1.shouldKillSchedule, false);
  assert.equal(t1.job.stats.quietCount, 1);

  // Wave 1 finishes and passes verification -> advances to Wave 2
  const w1File = path.join(outDir, 'wave-1.md');
  fs.writeFileSync(w1File, '# Wave 1 Findings\nComplete verified output for Wave 1.\n');
  const v1 = evaluateDeliverable(fs.readFileSync(w1File, 'utf8'), t1.job.waves[0].acceptance);
  assert.equal(v1.verdict, 'PASS');

  const t2 = recordTick(root, 'gemini-5waves', {
    decision: 'NOTIFY',
    waveStatus: 'PASSED',
    outputFile: w1File,
    message: 'Wave 1 verified, dispatching Wave 2',
  });
  assert.equal(t2.nextAction, 'DISPATCH_NEXT_WAVE');
  assert.equal(t2.shouldKillSchedule, false);
  assert.equal(t2.nextWave.id, 'wave-2');
  assert.match(t2.nextWave.prompt, /Wave 2 synthesis/);

  startWave(root, 'gemini-5waves', 'wave-2');

  // Wave 2 fails first attempt -> RETRY_WAVE
  const t3 = recordTick(root, 'gemini-5waves', {
    decision: 'NOTIFY',
    waveStatus: 'FAILED',
    message: 'Missing citations in Wave 2',
  });
  assert.equal(t3.nextAction, 'RETRY_WAVE');
  assert.equal(t3.shouldKillSchedule, false);

  // Wave 2 passes retry -> ALL WAVES COMPLETED -> STOP_HEARTBEAT
  const w2File = path.join(outDir, 'wave-2.md');
  fs.writeFileSync(w2File, 'Final synthesis with source https://example.com/report\n');
  const t4 = recordTick(root, 'gemini-5waves', {
    decision: 'NOTIFY',
    waveStatus: 'PASSED',
    outputFile: w2File,
    message: 'Wave 2 passed; all waves finished',
  });
  assert.equal(t4.nextAction, 'STOP_HEARTBEAT');
  assert.equal(t4.shouldKillSchedule, true);
  assert.equal(t4.job.status, 'COMPLETED');

  const hist = readHistory(root, 'gemini-5waves', 10);
  assert.equal(hist.records.length, 4);
  assert.equal(hist.records[0].nextAction, 'STOP_HEARTBEAT');

  const listed = listJobs(root);
  assert.equal(listed.jobs.length, 1);
  assert.equal(listed.jobs[0].wavesPassed, 2);
  assert.equal(listed.jobs[0].status, 'COMPLETED');

  const del = deleteJob(root, 'gemini-5waves');
  assert.equal(del.existed, true);

  fs.rmSync(root, { recursive: true, force: true });
});

test('heartbeat wakeup prompt, XML decision parser, and sidecar export work cleanly', () => {
  const root = makeTempDir('agy-hb-proto-');
  const { job } = createJob(root, {
    id: 'watch-waves',
    name: 'Watch Waves',
    intervalMinutes: 20,
    waves: [{ id: 'wave-1', title: 'W1', prompt: 'Do W1' }],
  });

  const prompt = buildWakeupPrompt(job, { root, cliPath: CLI_PATH });
  assert.match(prompt, /<automation_id>watch-waves<\/automation_id>/);
  assert.match(prompt, /DONT_NOTIFY/);
  assert.match(prompt, /manage_task/);

  const parsedNotify = parseHeartbeatDecision(
    'Wave 1 finished and saved.\n```xml\n<heartbeat><automation_id>watch-waves</automation_id><decision>NOTIFY</decision><message>Wave 1 done</message></heartbeat>\n```',
  );
  assert.equal(parsedNotify.decision, 'NOTIFY');
  assert.equal(parsedNotify.automationId, 'watch-waves');
  assert.equal(parsedNotify.message, 'Wave 1 done');
  assert.equal(parsedNotify.visibleText, 'Wave 1 finished and saved.');

  const parsedQuiet = parseHeartbeatDecision(
    '<heartbeat><automation_id>watch-waves</automation_id><decision>DONT_NOTIFY</decision><message>Still running</message></heartbeat>',
  );
  assert.equal(parsedQuiet.decision, 'DONT_NOTIFY');
  assert.equal(parsedQuiet.visibleText, '');

  const sidecar = buildSidecarConfig(job, { root, cliPath: CLI_PATH, timezone: 'Asia/Shanghai' });
  assert.equal(sidecar.config.builtin, 'schedule');
  assert.equal(sidecar.config.restart_policy, 'always');
  assert.equal(sidecar.config.args[0], 'CRON_TZ=Asia/Shanghai */20 * * * *');
  assert.equal(sidecar.config.args[1], 'agentapi');
  assert.equal(sidecar.config.args[3], '--');

  setJobStatus(root, 'watch-waves', 'PAUSED');
  assert.equal(loadJob(root, 'watch-waves').job.status, 'PAUSED');

  fs.rmSync(root, { recursive: true, force: true });
});

test('CLI end-to-end flow and install.js lifecycle pass', () => {
  const root = makeTempDir('agy-hb-cli-');
  const sampleFile = path.join(root, 'wave1.md');
  fs.writeFileSync(sampleFile, '# Wave 1 Report\nFindings confirmed with https://example.com\n');

  execFileSync(
    process.execPath,
    [CLI_PATH, 'job', 'create', 'demo', '--name', 'Demo', '--interval', '20', '--root', root],
    { encoding: 'utf8' },
  );
  execFileSync(
    process.execPath,
    [
      CLI_PATH,
      'wave',
      'add',
      'demo',
      '--wave-id',
      'wave-1',
      '--prompt',
      'Run wave 1',
      '--require-headings',
      '--require-citations',
      '--root',
      root,
    ],
    { encoding: 'utf8' },
  );
  const verifyOut = execFileSync(
    process.execPath,
    [CLI_PATH, 'verify', 'wave', 'demo', '--response-file', sampleFile, '--root', root],
    { encoding: 'utf8' },
  );
  assert.equal(JSON.parse(verifyOut).verdict, 'PASS');

  const promptOut = execFileSync(
    process.execPath,
    [CLI_PATH, 'tick', 'prompt', 'demo', '--json', '--root', root],
    { encoding: 'utf8' },
  );
  assert.equal(JSON.parse(promptOut).cronExpression, '*/20 * * * *');

  const target = path.join(root, 'installed', 'agy-heartbeat');
  assert.equal(installPlugin({ sourceDir: REPO_ROOT, targetDir: target, mode: 'copy' }).ok, true);
  assert.equal(checkStatus(target).installed, true);
  assert.equal(uninstallPlugin(target).existed, true);
  assert.equal(checkStatus(target).installed, false);

  fs.rmSync(root, { recursive: true, force: true });
});

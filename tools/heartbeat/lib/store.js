'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

const VALID_KINDS = new Set(['heartbeat', 'cron']);
const VALID_STATUSES = new Set(['ACTIVE', 'PAUSED', 'COMPLETED', 'FAILED']);
const VALID_WAVE_STATUSES = new Set(['PENDING', 'RUNNING', 'VERIFYING', 'PASSED', 'FAILED']);
const VALID_NOTIFICATION_POLICIES = new Set(['quiet-on-pending', 'always', 'failed-only']);
const VALID_DECISIONS = new Set(['NOTIFY', 'DONT_NOTIFY']);

function getDefaultRoot(overrideRoot) {
  if (overrideRoot) return path.resolve(overrideRoot);
  if (process.env.AGY_HEARTBEAT_ROOT) return path.resolve(process.env.AGY_HEARTBEAT_ROOT);
  return path.join(os.homedir(), '.gemini', 'config', 'agy-heartbeat');
}

function normalizeJobId(id) {
  if (typeof id !== 'string' || !id.trim()) {
    throw new Error('Job id is required.');
  }
  const cleaned = id.trim().toLowerCase();
  if (!/^[a-z0-9][a-z0-9._-]{0,63}$/.test(cleaned)) {
    throw new Error(
      `Invalid job id "${id}". Use 1-64 lowercase letters, digits, ".", "_" or "-".`,
    );
  }
  return cleaned;
}

function getJobDir(root, id) {
  return path.join(getDefaultRoot(root), 'jobs', normalizeJobId(id));
}

function getJobPath(root, id) {
  return path.join(getJobDir(root, id), 'job.json');
}

function getHistoryPath(root, id) {
  return path.join(getJobDir(root, id), 'history.jsonl');
}

function compileSchedule({ intervalMinutes, cronExpression } = {}) {
  if (cronExpression && String(cronExpression).trim()) {
    const cron = String(cronExpression).trim();
    const parts = cron.split(/\s+/);
    if (parts.length !== 5) {
      throw new Error(`Cron expression must have 5 fields, got "${cron}".`);
    }
    return {
      intervalMinutes: intervalMinutes ? Number(intervalMinutes) : null,
      cronExpression: cron,
      rrule: intervalMinutes ? `FREQ=MINUTELY;INTERVAL=${Number(intervalMinutes)}` : null,
    };
  }

  const mins = Number(intervalMinutes ?? 20);
  if (!Number.isInteger(mins) || mins < 1 || mins > 1440) {
    throw new Error(`Invalid intervalMinutes "${intervalMinutes}". Expected integer 1..1440.`);
  }

  let cron;
  let rrule;
  if (mins < 60) {
    cron = mins === 1 ? '* * * * *' : `*/${mins} * * * *`;
    rrule = `FREQ=MINUTELY;INTERVAL=${mins}`;
  } else if (mins % 60 === 0 && mins <= 720) {
    const hrs = mins / 60;
    cron = hrs === 1 ? '0 * * * *' : `0 */${hrs} * * *`;
    rrule = `FREQ=HOURLY;INTERVAL=${hrs}`;
  } else if (mins === 1440) {
    cron = '0 9 * * *';
    rrule = 'FREQ=DAILY;INTERVAL=1';
  } else {
    throw new Error(
      `Interval ${mins} minutes does not map cleanly to 5-field cron. Use 1-59, 60/120/180/240/360/720/1440, or pass --cron explicitly.`,
    );
  }

  return {
    intervalMinutes: mins,
    cronExpression: cron,
    rrule,
  };
}

function normalizeWave(raw, index) {
  const waveId = String(raw.id || `wave-${index + 1}`).trim();
  const title = String(raw.title || `Wave ${index + 1}`).trim();
  const status = raw.status && VALID_WAVE_STATUSES.has(raw.status) ? raw.status : 'PENDING';
  const acceptance = raw.acceptance && typeof raw.acceptance === 'object' ? raw.acceptance : {};
  return {
    id: waveId,
    title,
    prompt: raw.prompt ? String(raw.prompt) : '',
    promptFile: raw.promptFile ? path.resolve(String(raw.promptFile)) : null,
    status,
    attempts: Number(raw.attempts || 0),
    maxRetries: Math.max(1, Number(raw.maxRetries || 2)),
    acceptance: {
      minChars: Number(acceptance.minChars || 0),
      mustInclude: Array.isArray(acceptance.mustInclude) ? acceptance.mustInclude.map(String) : [],
      mustNotInclude: Array.isArray(acceptance.mustNotInclude)
        ? acceptance.mustNotInclude.map(String)
        : [],
      requireHeadings: Boolean(acceptance.requireHeadings),
      requireCodeBlock: Boolean(acceptance.requireCodeBlock),
      requireCitations: Boolean(acceptance.requireCitations),
      customCriteria: Array.isArray(acceptance.customCriteria)
        ? acceptance.customCriteria.map(String)
        : [],
    },
    outputFile: raw.outputFile || null,
    startedAt: raw.startedAt || null,
    completedAt: raw.completedAt || null,
    lastCheckAt: raw.lastCheckAt || null,
    notes: raw.notes || '',
  };
}

function saveJob(root, job) {
  const jobPath = getJobPath(root, job.id);
  fs.mkdirSync(path.dirname(jobPath), { recursive: true });
  job.updatedAt = new Date().toISOString();
  const tmpPath = `${jobPath}.${process.pid}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(job, null, 2) + '\n', { mode: 0o600 });
  fs.renameSync(tmpPath, jobPath);
  return { jobPath, job };
}

function loadJob(root, id) {
  const jobPath = getJobPath(root, id);
  if (!fs.existsSync(jobPath)) {
    throw new Error(`Heartbeat job "${id}" not found at ${jobPath}.`);
  }
  const job = JSON.parse(fs.readFileSync(jobPath, 'utf8'));
  return { jobPath, job };
}

function createJob(root, opts) {
  const id = normalizeJobId(opts.id);
  const jobPath = getJobPath(root, id);
  if (fs.existsSync(jobPath) && !opts.force) {
    throw new Error(`Heartbeat job "${id}" already exists. Pass --force to overwrite.`);
  }

  const kind = opts.kind || 'heartbeat';
  if (!VALID_KINDS.has(kind)) {
    throw new Error(`Invalid kind "${kind}". Expected heartbeat or cron.`);
  }

  const notificationPolicy = opts.notificationPolicy || 'quiet-on-pending';
  if (!VALID_NOTIFICATION_POLICIES.has(notificationPolicy)) {
    throw new Error(
      `Invalid notificationPolicy "${notificationPolicy}". Expected ${Array.from(VALID_NOTIFICATION_POLICIES).join(', ')}.`,
    );
  }

  const schedule = compileSchedule({
    intervalMinutes: opts.intervalMinutes,
    cronExpression: opts.cronExpression,
  });

  let waves = [];
  if (opts.wavesFile) {
    const rawWaves = JSON.parse(fs.readFileSync(path.resolve(opts.wavesFile), 'utf8'));
    if (!Array.isArray(rawWaves)) {
      throw new Error('wavesFile must contain a JSON array of wave definitions.');
    }
    waves = rawWaves.map((w, idx) => normalizeWave(w, idx));
  } else if (Array.isArray(opts.waves)) {
    waves = opts.waves.map((w, idx) => normalizeWave(w, idx));
  }

  const jobDir = getJobDir(root, id);
  const outputDir = opts.outputDir
    ? path.resolve(opts.outputDir)
    : path.join(jobDir, 'deliverables');
  fs.mkdirSync(outputDir, { recursive: true });

  const now = new Date().toISOString();
  const job = {
    version: 1,
    id,
    name: String(opts.name || id).trim(),
    kind,
    status: opts.paused ? 'PAUSED' : 'ACTIVE',
    schedule: {
      ...schedule,
      maxTicks: opts.maxTicks ? Number(opts.maxTicks) : null,
    },
    notificationPolicy,
    instructions: String(opts.prompt || '').trim(),
    binding: {
      conversationId: opts.conversationId || process.env.ANTIGRAVITY_CONVERSATION_ID || null,
      scheduleTaskId: opts.scheduleTaskId || null,
      browserSubagentId: opts.browserSubagentId || null,
      targetUrl: opts.targetUrl || null,
      account: opts.account || null,
      workspaceDir: opts.workspaceDir ? path.resolve(opts.workspaceDir) : null,
    },
    outputDir,
    currentWaveIndex: 0,
    waves,
    stats: {
      tickCount: 0,
      notifyCount: 0,
      quietCount: 0,
      lastTickAt: null,
      lastDecision: null,
      lastMessage: null,
    },
    createdAt: now,
    updatedAt: now,
  };

  if (job.waves.length > 0 && opts.startFirstWave) {
    job.waves[0].status = 'RUNNING';
    job.waves[0].attempts = 1;
    job.waves[0].startedAt = now;
  }

  return saveJob(root, job);
}

function addWave(root, id, waveOpts) {
  const { job } = loadJob(root, id);
  const wave = normalizeWave(waveOpts, job.waves.length);
  const existingIdx = job.waves.findIndex((w) => w.id === wave.id);
  if (existingIdx !== -1) {
    job.waves[existingIdx] = { ...job.waves[existingIdx], ...wave };
  } else {
    job.waves.push(wave);
  }
  return saveJob(root, job);
}

function resolveWavePrompt(wave) {
  if (!wave) return '';
  if (wave.prompt && wave.prompt.trim()) return wave.prompt.trim();
  if (wave.promptFile && fs.existsSync(wave.promptFile)) {
    return fs.readFileSync(wave.promptFile, 'utf8').trim();
  }
  return '';
}

function getActiveWave(job) {
  if (!Array.isArray(job.waves) || job.waves.length === 0) return null;
  const running = job.waves.find((w) => w.status === 'RUNNING' || w.status === 'VERIFYING');
  if (running) return running;
  const pending = job.waves.find((w) => w.status === 'PENDING');
  if (pending) return pending;
  return job.waves[Math.min(job.currentWaveIndex || 0, job.waves.length - 1)] || null;
}

function bindJob(root, id, patch) {
  const { job } = loadJob(root, id);
  const fields = [
    'conversationId',
    'scheduleTaskId',
    'browserSubagentId',
    'targetUrl',
    'account',
    'workspaceDir',
  ];
  for (const field of fields) {
    if (patch[field] !== undefined) {
      job.binding[field] = patch[field];
    }
  }
  return saveJob(root, job);
}

function setJobStatus(root, id, status) {
  if (!VALID_STATUSES.has(status)) {
    throw new Error(`Invalid status "${status}". Expected ${Array.from(VALID_STATUSES).join(', ')}.`);
  }
  const { job } = loadJob(root, id);
  job.status = status;
  return saveJob(root, job);
}

function startWave(root, id, waveId) {
  const { job } = loadJob(root, id);
  const idx = waveId
    ? job.waves.findIndex((w) => w.id === waveId)
    : job.waves.findIndex((w) => w.status === 'PENDING' || w.status === 'RUNNING');
  if (idx === -1) {
    throw new Error(`No runnable wave found for job "${id}".`);
  }
  const wave = job.waves[idx];
  const now = new Date().toISOString();
  wave.status = 'RUNNING';
  wave.attempts = Number(wave.attempts || 0) + 1;
  wave.startedAt = wave.startedAt || now;
  wave.lastCheckAt = now;
  job.currentWaveIndex = idx;
  const saved = saveJob(root, job);
  return {
    ...saved,
    wave,
    prompt: resolveWavePrompt(wave),
  };
}

function recordTick(root, id, opts) {
  const { job } = loadJob(root, id);
  const decision = String(opts.decision || 'DONT_NOTIFY').toUpperCase();
  if (!VALID_DECISIONS.has(decision)) {
    throw new Error(`Invalid decision "${opts.decision}". Expected NOTIFY or DONT_NOTIFY.`);
  }

  const now = new Date().toISOString();
  const activeWave = opts.waveId
    ? job.waves.find((w) => w.id === opts.waveId) || null
    : getActiveWave(job);

  let nextAction = 'WAIT_NEXT_TICK';
  let nextWave = null;
  let nextWavePrompt = null;

  if (activeWave) {
    activeWave.lastCheckAt = now;
    if (opts.outputFile) {
      activeWave.outputFile = path.resolve(opts.outputFile);
    }
    if (opts.notes) {
      activeWave.notes = String(opts.notes);
    }

    const waveStatus = opts.waveStatus ? String(opts.waveStatus).toUpperCase() : null;
    if (waveStatus === 'RUNNING') {
      activeWave.status = 'RUNNING';
      activeWave.startedAt = activeWave.startedAt || now;
      if (activeWave.attempts === 0) activeWave.attempts = 1;
    } else if (waveStatus === 'PASSED') {
      activeWave.status = 'PASSED';
      activeWave.completedAt = now;
      const nextIdx = job.waves.findIndex((w) => w.status === 'PENDING');
      if (nextIdx === -1) {
        job.status = 'COMPLETED';
        job.currentWaveIndex = job.waves.length;
        nextAction = 'STOP_HEARTBEAT';
      } else {
        job.currentWaveIndex = nextIdx;
        nextWave = job.waves[nextIdx];
        nextWavePrompt = resolveWavePrompt(nextWave);
        nextAction = 'DISPATCH_NEXT_WAVE';
      }
    } else if (waveStatus === 'FAILED') {
      activeWave.attempts = Math.max(1, Number(activeWave.attempts || 0));
      if (activeWave.attempts < activeWave.maxRetries) {
        activeWave.status = 'RUNNING';
        activeWave.attempts += 1;
        nextAction = 'RETRY_WAVE';
      } else {
        activeWave.status = 'FAILED';
        job.status = 'PAUSED';
        nextAction = 'NOTIFY_USER_FAILURE';
      }
    }
  } else if (opts.done) {
    job.status = 'COMPLETED';
    nextAction = 'STOP_HEARTBEAT';
  }

  job.stats.tickCount += 1;
  if (decision === 'NOTIFY') job.stats.notifyCount += 1;
  else job.stats.quietCount += 1;
  job.stats.lastTickAt = now;
  job.stats.lastDecision = decision;
  job.stats.lastMessage = String(opts.message || '').trim();

  if (
    job.status === 'ACTIVE' &&
    job.schedule.maxTicks &&
    job.stats.tickCount >= job.schedule.maxTicks
  ) {
    job.status = 'PAUSED';
    nextAction = 'MAX_TICKS_REACHED_STOP_HEARTBEAT';
  }

  const saved = saveJob(root, job);

  const historyPath = getHistoryPath(root, id);
  const record = {
    timestamp: now,
    tick: job.stats.tickCount,
    decision,
    message: job.stats.lastMessage,
    waveId: activeWave ? activeWave.id : null,
    waveStatus: activeWave ? activeWave.status : null,
    outputFile: activeWave ? activeWave.outputFile : null,
    nextAction,
  };
  fs.appendFileSync(historyPath, JSON.stringify(record) + '\n', { mode: 0o600 });

  return {
    ...saved,
    record,
    nextAction,
    nextWave: nextWave
      ? {
          id: nextWave.id,
          title: nextWave.title,
          prompt: nextWavePrompt,
          acceptance: nextWave.acceptance,
        }
      : null,
    shouldKillSchedule:
      job.status === 'COMPLETED' ||
      job.status === 'PAUSED' ||
      nextAction === 'STOP_HEARTBEAT' ||
      nextAction === 'MAX_TICKS_REACHED_STOP_HEARTBEAT',
  };
}

function readHistory(root, id, limit = 15) {
  const historyPath = getHistoryPath(root, id);
  if (!fs.existsSync(historyPath)) return { historyPath, records: [] };
  const lines = fs
    .readFileSync(historyPath, 'utf8')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  const records = [];
  for (const line of lines) {
    try {
      records.push(JSON.parse(line));
    } catch {
      // Ignore malformed lines.
    }
  }
  return {
    historyPath,
    records: records.slice(-Math.max(1, Number(limit) || 15)).reverse(),
  };
}

function listJobs(root) {
  const jobsDir = path.join(getDefaultRoot(root), 'jobs');
  if (!fs.existsSync(jobsDir)) return { root: getDefaultRoot(root), jobs: [] };
  const entries = fs.readdirSync(jobsDir, { withFileTypes: true });
  const jobs = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const p = path.join(jobsDir, entry.name, 'job.json');
    if (!fs.existsSync(p)) continue;
    try {
      const job = JSON.parse(fs.readFileSync(p, 'utf8'));
      const passedCount = (job.waves || []).filter((w) => w.status === 'PASSED').length;
      const activeWave = getActiveWave(job);
      jobs.push({
        id: job.id,
        name: job.name,
        kind: job.kind,
        status: job.status,
        cronExpression: job.schedule?.cronExpression || null,
        rrule: job.schedule?.rrule || null,
        wavesTotal: (job.waves || []).length,
        wavesPassed: passedCount,
        activeWaveId: activeWave ? activeWave.id : null,
        activeWaveStatus: activeWave ? activeWave.status : null,
        tickCount: job.stats?.tickCount || 0,
        lastDecision: job.stats?.lastDecision || null,
        lastTickAt: job.stats?.lastTickAt || null,
        scheduleTaskId: job.binding?.scheduleTaskId || null,
        targetUrl: job.binding?.targetUrl || null,
      });
    } catch {
      // Ignore unreadable job files.
    }
  }
  jobs.sort((a, b) => String(b.lastTickAt || '').localeCompare(String(a.lastTickAt || '')));
  return { root: getDefaultRoot(root), jobs };
}

function deleteJob(root, id) {
  const dir = getJobDir(root, id);
  const existed = fs.existsSync(dir);
  if (existed) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  return { id: normalizeJobId(id), existed, dir };
}

module.exports = {
  VALID_KINDS,
  VALID_STATUSES,
  VALID_WAVE_STATUSES,
  VALID_NOTIFICATION_POLICIES,
  VALID_DECISIONS,
  getDefaultRoot,
  normalizeJobId,
  getJobDir,
  getJobPath,
  getHistoryPath,
  compileSchedule,
  createJob,
  loadJob,
  saveJob,
  addWave,
  resolveWavePrompt,
  getActiveWave,
  bindJob,
  setJobStatus,
  startWave,
  recordTick,
  readHistory,
  listJobs,
  deleteJob,
};

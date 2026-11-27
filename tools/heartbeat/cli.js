#!/usr/bin/env node
'use strict';

const fs = require('fs');
const path = require('path');
const {
  createJob,
  loadJob,
  addWave,
  getActiveWave,
  resolveWavePrompt,
  bindJob,
  setJobStatus,
  startWave,
  recordTick,
  readHistory,
  listJobs,
  deleteJob,
} = require('./lib/store');
const { buildWakeupPrompt, parseHeartbeatDecision, buildSidecarConfig } = require('./lib/protocol');
const { evaluateDeliverable, evaluateDeliverableFile } = require('./lib/verify');

function parseArgs(argv) {
  const positional = [];
  const flags = {};
  const multiFlags = new Set(['criteria', 'must-include', 'must-not-include']);

  for (let i = 0; i < argv.length; i++) {
    const tok = argv[i];
    if (tok === '--') {
      positional.push(...argv.slice(i + 1));
      break;
    }
    if (tok.startsWith('--')) {
      const eq = tok.indexOf('=');
      let key;
      let val;
      if (eq !== -1) {
        key = tok.slice(2, eq);
        val = tok.slice(eq + 1);
      } else {
        key = tok.slice(2);
        const next = argv[i + 1];
        if (next !== undefined && !next.startsWith('--')) {
          val = next;
          i++;
        } else {
          val = true;
        }
      }
      if (multiFlags.has(key)) {
        if (!Array.isArray(flags[key])) flags[key] = [];
        if (val !== true) flags[key].push(val);
      } else {
        flags[key] = val;
      }
    } else if (tok === '-h') {
      flags.help = true;
    } else {
      positional.push(tok);
    }
  }
  return { positional, flags };
}

function printHelp() {
  process.stdout.write(
    [
      'agy-heartbeat CLI (Codex-style stateful heartbeat & multi-wave polling supervisor)',
      '',
      'Job commands:',
      '  job create <id> [--name "<name>"] [--interval <min>] [--cron "<5-field>"] [--kind heartbeat|cron] [--account <alias>] [--target-url <url>] [--output-dir <dir>] [--waves-file <json>] [--prompt "<text>"] [--notification-policy quiet-on-pending|always|failed-only] [--max-ticks <n>] [--start-first-wave] [--paused] [--force]',
      '  job list',
      '  job show <id>',
      '  job bind <id> [--conversation-id <cid>] [--schedule-task-id <tid>] [--browser-subagent-id <bid>] [--target-url <url>] [--account <alias>]',
      '  job pause <id>',
      '  job resume <id>',
      '  job complete <id>',
      '  job delete <id>',
      '',
      'Wave commands:',
      '  wave add <id> --wave-id <wid> [--title "<title>"] [--prompt "<text>"] [--prompt-file <path>] [--min-chars <n>] [--must-include "<str>"]... [--must-not-include "<str>"]... [--require-headings] [--require-code-block] [--require-citations] [--criteria "<rule>"]... [--max-retries <n>]',
      '  wave start <id> [--wave-id <wid>]',
      '',
      'Heartbeat tick commands:',
      '  tick prompt <id> [--json]',
      '  tick record <id> --decision <NOTIFY|DONT_NOTIFY> --message "<short status>" [--wave-id <wid>] [--wave-status <RUNNING|PASSED|FAILED>] [--output-file <path>] [--notes "<text>"] [--done]',
      '  tick history <id> [--limit <n>]',
      '  tick parse --text "<assistant output>"',
      '',
      'Acceptance & Sidecar commands:',
      '  verify wave <id> [--wave-id <wid>] (--response-file <path> | --text "<text>")',
      '  sidecar export <id> [--timezone <IANA>] [--write]',
      '',
      'Global options:',
      '  --root <dir>   Override state store root (default: ~/.gemini/config/agy-heartbeat)',
    ].join('\n') + '\n',
  );
}

function runCli(argv) {
  const { positional, flags } = parseArgs(argv);
  const [group, action, ...rest] = positional;

  if (!group || flags.help || group === 'help') {
    printHelp();
    return 0;
  }

  const root = typeof flags.root === 'string' ? flags.root : undefined;

  if (group === 'job') {
    if (action === 'create') {
      const res = createJob(root, {
        id: rest[0],
        name: flags.name,
        kind: flags.kind,
        intervalMinutes: flags.interval,
        cronExpression: flags.cron,
        notificationPolicy: flags['notification-policy'],
        prompt: flags.prompt,
        account: flags.account,
        targetUrl: flags['target-url'],
        outputDir: flags['output-dir'],
        workspaceDir: flags['workspace-dir'],
        wavesFile: flags['waves-file'],
        conversationId: flags['conversation-id'],
        scheduleTaskId: flags['schedule-task-id'],
        browserSubagentId: flags['browser-subagent-id'],
        maxTicks: flags['max-ticks'],
        startFirstWave: Boolean(flags['start-first-wave']),
        paused: Boolean(flags.paused),
        force: Boolean(flags.force),
      });
      process.stdout.write(JSON.stringify(res, null, 2) + '\n');
      return 0;
    }
    if (action === 'list') {
      process.stdout.write(JSON.stringify(listJobs(root), null, 2) + '\n');
      return 0;
    }
    if (action === 'show') {
      const { jobPath, job } = loadJob(root, rest[0]);
      const activeWave = getActiveWave(job);
      process.stdout.write(
        JSON.stringify(
          {
            jobPath,
            job,
            activeWave: activeWave
              ? { ...activeWave, resolvedPrompt: resolveWavePrompt(activeWave) }
              : null,
          },
          null,
          2,
        ) + '\n',
      );
      return 0;
    }
    if (action === 'bind') {
      const res = bindJob(root, rest[0], {
        conversationId: flags['conversation-id'],
        scheduleTaskId: flags['schedule-task-id'],
        browserSubagentId: flags['browser-subagent-id'],
        targetUrl: flags['target-url'],
        account: flags.account,
        workspaceDir: flags['workspace-dir'],
      });
      process.stdout.write(JSON.stringify(res, null, 2) + '\n');
      return 0;
    }
    if (action === 'pause') {
      process.stdout.write(JSON.stringify(setJobStatus(root, rest[0], 'PAUSED'), null, 2) + '\n');
      return 0;
    }
    if (action === 'resume') {
      process.stdout.write(JSON.stringify(setJobStatus(root, rest[0], 'ACTIVE'), null, 2) + '\n');
      return 0;
    }
    if (action === 'complete') {
      process.stdout.write(
        JSON.stringify(setJobStatus(root, rest[0], 'COMPLETED'), null, 2) + '\n',
      );
      return 0;
    }
    if (action === 'delete') {
      process.stdout.write(JSON.stringify(deleteJob(root, rest[0]), null, 2) + '\n');
      return 0;
    }
    throw new Error(`Unknown job subcommand "${action || ''}".`);
  }

  if (group === 'wave') {
    if (action === 'add') {
      const res = addWave(root, rest[0], {
        id: flags['wave-id'],
        title: flags.title,
        prompt: flags.prompt,
        promptFile: flags['prompt-file'],
        maxRetries: flags['max-retries'],
        acceptance: {
          minChars: flags['min-chars'] ? Number(flags['min-chars']) : 0,
          mustInclude: flags['must-include'] || [],
          mustNotInclude: flags['must-not-include'] || [],
          requireHeadings: Boolean(flags['require-headings']),
          requireCodeBlock: Boolean(flags['require-code-block']),
          requireCitations: Boolean(flags['require-citations']),
          customCriteria: flags.criteria || [],
        },
      });
      process.stdout.write(JSON.stringify(res, null, 2) + '\n');
      return 0;
    }
    if (action === 'start') {
      const res = startWave(root, rest[0], flags['wave-id']);
      process.stdout.write(JSON.stringify(res, null, 2) + '\n');
      return 0;
    }
    throw new Error(`Unknown wave subcommand "${action || ''}".`);
  }

  if (group === 'tick') {
    if (action === 'prompt') {
      const { job } = loadJob(root, rest[0]);
      const prompt = buildWakeupPrompt(job, { root, cliPath: __filename });
      if (flags.json) {
        process.stdout.write(
          JSON.stringify(
            {
              id: job.id,
              status: job.status,
              cronExpression: job.schedule.cronExpression,
              rrule: job.schedule.rrule,
              prompt,
            },
            null,
            2,
          ) + '\n',
        );
      } else {
        process.stdout.write(prompt + '\n');
      }
      return 0;
    }
    if (action === 'record') {
      const res = recordTick(root, rest[0], {
        decision: flags.decision,
        message: flags.message,
        waveId: flags['wave-id'],
        waveStatus: flags['wave-status'],
        outputFile: flags['output-file'],
        notes: flags.notes,
        done: Boolean(flags.done),
      });
      process.stdout.write(JSON.stringify(res, null, 2) + '\n');
      return 0;
    }
    if (action === 'history') {
      const res = readHistory(root, rest[0], flags.limit || 15);
      process.stdout.write(JSON.stringify(res, null, 2) + '\n');
      return 0;
    }
    if (action === 'parse') {
      const parsed = parseHeartbeatDecision(flags.text || '');
      process.stdout.write(JSON.stringify(parsed, null, 2) + '\n');
      return parsed ? 0 : 2;
    }
    throw new Error(`Unknown tick subcommand "${action || ''}".`);
  }

  if (group === 'verify' && action === 'wave') {
    const { job } = loadJob(root, rest[0]);
    const wave = flags['wave-id']
      ? job.waves.find((w) => w.id === flags['wave-id'])
      : getActiveWave(job);
    if (!wave) {
      throw new Error(`No wave found to verify in job "${job.id}".`);
    }
    const res = flags['response-file']
      ? evaluateDeliverableFile(flags['response-file'], wave.acceptance)
      : evaluateDeliverable(flags.text || '', wave.acceptance);
    process.stdout.write(
      JSON.stringify({ jobId: job.id, waveId: wave.id, title: wave.title, ...res }, null, 2) + '\n',
    );
    return res.passed ? 0 : 2;
  }

  if (group === 'sidecar' && action === 'export') {
    const { job } = loadJob(root, rest[0]);
    const exported = buildSidecarConfig(job, {
      root,
      cliPath: __filename,
      timezone: flags.timezone || 'Asia/Shanghai',
    });
    if (flags.write) {
      fs.mkdirSync(path.dirname(exported.targetPath), { recursive: true });
      fs.writeFileSync(exported.targetPath, JSON.stringify(exported.config, null, 2) + '\n');
    }
    process.stdout.write(
      JSON.stringify({ written: Boolean(flags.write), ...exported }, null, 2) + '\n',
    );
    return 0;
  }

  throw new Error(`Unknown command "${group} ${action || ''}". Run with --help for usage.`);
}

if (require.main === module) {
  try {
    const code = runCli(process.argv.slice(2));
    process.exit(code);
  } catch (err) {
    process.stderr.write(`Error: ${err.message}\n`);
    process.exit(1);
  }
}

module.exports = { runCli, parseArgs };

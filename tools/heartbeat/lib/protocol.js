'use strict';

const os = require('os');
const path = require('path');
const { getJobPath } = require('./store');

function buildWakeupPrompt(job, { root, cliPath } = {}) {
  const resolvedCli =
    cliPath ||
    path.join(os.homedir(), '.gemini', 'config', 'plugins', 'agy-heartbeat', 'tools', 'heartbeat', 'cli.js');
  const jobPath = getJobPath(root, job.id);

  const lines = [
    '<heartbeat>',
    `  <automation_id>${job.id}</automation_id>`,
    `  <job_name>${job.name}</job_name>`,
    `  <job_state_file>${jobPath}</job_state_file>`,
    `  <notification_policy>${job.notificationPolicy}</notification_policy>`,
    '  <instructions>',
    `    1. FIRST inspect durable disk state: run \`node "${resolvedCli}" job show ${job.id}\`.`,
    '       - If the job is NOT FOUND (deleted by user) or `status` is NOT `ACTIVE` (e.g. `PAUSED`, `COMPLETED`, or `FAILED`), immediately cancel the active schedule via `manage_task(Action="kill", TaskId=...)` (if still running) and finish quietly with `DONT_NOTIFY`.',
  ];

  if (job.waves && job.waves.length > 0) {
    lines.push(
      '    2. Check the active wave in `job.waves` (and the bound `targetUrl` / `browserSubagentId` / `account`).',
      '       - If supervising Gemini Web in the right-hand browser, reuse the bound `browser` subagent via `send_message` (or open `targetUrl` with `agy-gemini-web`).',
      '       - Check whether the active wave has finished generating (Stop button gone, response/files ready).',
      `    3. If STILL RUNNING / PENDING: record a quiet tick via \`node "${resolvedCli}" tick record ${job.id} --decision DONT_NOTIFY --wave-status RUNNING --message "<brief status>"\`. Output ONLY the quiet XML block below and wait for the next scheduled wakeup.`,
      `    4. If FINISHED: extract or download the full deliverable locally into \`${job.outputDir}\`, then verify it using \`node "${resolvedCli}" verify wave ${job.id} --response-file "<saved-file>"\` plus semantic acceptance checks against the wave's criteria.`,
      `       - If acceptance PASSES: run \`node "${resolvedCli}" tick record ${job.id} --decision NOTIFY --wave-status PASSED --output-file "<saved-file>" --message "<summary>"\`. If the command returns \`nextAction: "DISPATCH_NEXT_WAVE"\`, immediately send \`nextWave.prompt\` to the target and run \`node "${resolvedCli}" wave start ${job.id} --wave-id "<nextWave.id>"\`.`,
      `       - If acceptance FAILS: run \`node "${resolvedCli}" tick record ${job.id} --decision NOTIFY --wave-status FAILED --message "<gap>"\`. If \`nextAction: "RETRY_WAVE"\`, send a targeted revision prompt; if \`NOTIFY_USER_FAILURE\`, cancel the schedule and notify the user.`,
      '    5. If `shouldKillSchedule: true` (all waves passed or max ticks reached): cancel the schedule via `manage_task(Action="kill", TaskId=...)` and report final completion with all saved local file paths.',
    );
  } else {
    lines.push(
      `    2. Perform the scheduled supervision check: ${job.instructions || 'Inspect the monitored target and verify completion criteria.'}`,
      `    3. If unchanged / still running: run \`node "${resolvedCli}" tick record ${job.id} --decision DONT_NOTIFY --message "<brief status>"\` and output ONLY the quiet XML block below.`,
      `    4. If completed, failed, or user action is required: save any outputs into \`${job.outputDir}\`, run \`node "${resolvedCli}" tick record ${job.id} --decision NOTIFY ${'--done'} --message "<summary>"\` (omit \`--done\` if monitoring should continue), cancel the schedule via \`manage_task(Action="kill", TaskId=...)\` if done, and summarize for the user.`,
    );
  }

  lines.push(
    '  </instructions>',
    '  <response_protocol>',
    '    End EVERY heartbeat turn with exactly one XML block:',
    '    <heartbeat><automation_id>' + job.id + '</automation_id><decision>NOTIFY|DONT_NOTIFY</decision><message>One short status line</message></heartbeat>',
    '    - Use DONT_NOTIFY when still running/unchanged (no extra prose outside the XML block).',
    '    - Use NOTIFY on wave completion, acceptance failure, state transition, or final completion.',
    '  </response_protocol>',
    '</heartbeat>',
  );

  return lines.join('\n');
}

function parseHeartbeatDecision(text) {
  if (typeof text !== 'string' || !text.trim()) return null;
  const trimmed = text.trim();
  const blocks = Array.from(trimmed.matchAll(/<heartbeat>[\s\S]*?<\/heartbeat>/gi));
  const last = blocks.length > 0 ? blocks[blocks.length - 1][0] : null;
  if (!last) return null;

  const decisionMatch = last.match(/<decision>\s*(NOTIFY|DONT_NOTIFY)\s*<\/decision>/i);
  if (!decisionMatch) return null;

  const idMatch = last.match(/<automation_id>\s*([\s\S]*?)\s*<\/automation_id>/i);
  const msgMatch = last.match(/<message>\s*([\s\S]*?)\s*<\/message>/i);
  const visibleText = trimmed
    .replace(/```(?:xml)?\s*<heartbeat>[\s\S]*?<\/heartbeat>\s*```/gi, '')
    .replace(/<heartbeat>[\s\S]*?<\/heartbeat>/gi, '')
    .trim();

  return {
    automationId: idMatch ? idMatch[1].trim() : null,
    decision: decisionMatch[1].toUpperCase(),
    message: msgMatch ? msgMatch[1].trim() : '',
    visibleText,
  };
}

function buildSidecarConfig(job, { root, cliPath, timezone = 'Asia/Shanghai' } = {}) {
  const prompt = buildWakeupPrompt(job, { root, cliPath });
  const sidecarId = `agy-hb-${job.id}`;
  const cronWithTz = job.schedule.cronExpression.startsWith('CRON_TZ=')
    ? job.schedule.cronExpression
    : `CRON_TZ=${timezone} ${job.schedule.cronExpression}`;

  return {
    sidecarId,
    targetPath: path.join(os.homedir(), '.gemini', 'config', 'sidecars', sidecarId, 'sidecar.json'),
    config: {
      builtin: 'schedule',
      args: [cronWithTz, 'agentapi', 'new-conversation', '--', prompt],
      restart_policy: 'always',
      display_name: `AGY Heartbeat: ${job.name}`,
      description: `Stateful disk-backed polling supervisor for "${job.name}" (${job.schedule.cronExpression}, ${timezone}). Reads ${getJobPath(root, job.id)} on each tick and skips automatically when paused or completed.`,
    },
  };
}

module.exports = {
  buildWakeupPrompt,
  parseHeartbeatDecision,
  buildSidecarConfig,
};

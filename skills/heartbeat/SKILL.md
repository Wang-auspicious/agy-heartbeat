---
name: heartbeat
description: >-
  Codex-style general-purpose stateful heartbeat scheduler for Google Antigravity.
  Turn any natural-language polling, monitoring, or multi-stage task (long
  training/build runs, CI/PR checks, file/API watchers, batch pipelines, or
  right-hand browser / Gemini Web Wave 1-5) into a durable disk-backed
  same-conversation heartbeat (`schedule` with `CronExpression` + `IsDaemon=true`),
  staying quiet while pending (`DONT_NOTIFY`), supporting one-sentence pause,
  edit, or delete, and automatically cancelling its schedule on completion.
  Use on `/heartbeat` or whenever the user describes any periodic wakeup,
  polling supervision, or staged follow-up task in natural language.
---

# General-Purpose Stateful Heartbeat Scheduler (`agy-heartbeat`)

Bring Codex Desktop's `kind = "heartbeat"` same-thread polling architecture into
Google Antigravity for **any** recurring supervision, polling, or multi-stage
task — from long local builds/training jobs, CI/PR checks, file/API/download
monitors, to browser/Gemini Web multi-wave workflows — all designed directly
from plain natural language and trivially stoppable/deletable at any time.

> **CLI path**: `~/.gemini/config/plugins/agy-heartbeat/tools/heartbeat/cli.js`
> (pure Node.js, zero dependencies).

## Natural-Language Design & Instant Stop/Delete

- **Zero ceremony to create**: The user only describes *what* to watch, *how
  often*, and *what to do when ready* in natural language. You design the job,
  choose single-task polling (`--prompt`) or multi-stage waves (`wave add`),
  persist it on disk, and arm `schedule(CronExpression, IsDaemon=true)`.
- **Instant stop / delete (Codex-style flexibility)**:
  - Whenever the user says "stop / delete / cancel / pause that heartbeat", run
    `job delete <id>` (or `job pause <id>`) AND immediately call
    `manage_task(Action="kill", TaskId=job.binding.scheduleTaskId)`.
  - Even if the user removes the job directory on disk directly, the next
    heartbeat tick sees the missing/inactive job and self-kills immediately.
  - To change interval or instructions mid-flight: update the job on disk, kill
    the old `schedule` task, and re-arm with the new cron expression.

## Why Not Plain AGY `/automation` Alone?

AGY's built-in `/automation` (`sidecar.json` with `"builtin": "schedule"`) runs
`agentapi new-conversation` — every tick spawns a **brand-new blank conversation**
with no open browser tab and no memory of prior waves. `agy-heartbeat` solves
this by keeping the wakeup loop inside the **current conversation** via native
`schedule(CronExpression=..., IsDaemon=true)` while persisting every wave,
checkpoint, browser binding, and deliverable path on disk so even 256K compaction
cannot break a multi-hour Wave 1–5 run.

See [codex-vs-agy-architecture.md](./references/codex-vs-agy-architecture.md) for
the full REA architectural comparison.

## Step 1: Create the Durable Job & Wave Plan on Disk

Create the job and define its waves (e.g. `wave-1` through `wave-5`, 20-minute
wakeup interval, local deliverable output directory, and target Gemini Web URL):

```bash
CLI="$HOME/.gemini/config/plugins/agy-heartbeat/tools/heartbeat/cli.js"

node "$CLI" job create my-waves \
  --name "Gemini Web Wave 1-5 监督" \
  --interval 20 \
  --account ultra \
  --target-url "https://gemini.google.com/u/1/app/<chatId>" \
  --output-dir "D:/Desktop/my-waves-output" \
  --notification-policy quiet-on-pending
```

Add each wave (or pass `--waves-file waves.json` at create time):

```bash
node "$CLI" wave add my-waves --wave-id wave-1 --title "Wave 1" \
  --prompt "<Wave 1 prompt or use --prompt-file>" \
  --min-chars 800 --require-headings --criteria "包含完整数据表与结论" --max-retries 2
node "$CLI" wave add my-waves --wave-id wave-2 --title "Wave 2" \
  --prompt "<Wave 2 prompt>" --min-chars 800 --require-headings
```

For non-wave polling tasks (CI/PR watch, long training run, deep research), omit
`wave add` and pass `--prompt "<what to check & when to stop>"` to `job create`.

## Step 2: Launch Wave 1 (If Not Already Running) & Bind Context

- If Wave 1 is already running in Gemini Web (right-hand browser), mark it
  running and bind the chat URL + `browser` subagent ID:
  ```bash
  node "$CLI" wave start my-waves --wave-id wave-1
  node "$CLI" job bind my-waves --target-url "https://gemini.google.com/u/1/app/<chatId>" --browser-subagent-id "<browserSubagentId>"
  ```
- If Wave 1 has not started yet, dispatch Wave 1 first (e.g. via
  `agy-gemini-web` in the right-hand browser), capture the chat URL and
  `browser` subagent ID, and bind them above.

## Step 3: Arm Antigravity's Native In-Conversation Heartbeat (`schedule`)

1. Generate the exact Codex-style `<heartbeat>` wakeup prompt:
   ```bash
   node "$CLI" tick prompt my-waves --json
   ```
2. Call Antigravity's built-in `schedule` tool with:
   - `CronExpression`: the compiled `cronExpression` (e.g. `"*/20 * * * *"`)
   - `IsDaemon`: `true` (keeps firing across idle turns until explicitly killed!)
   - `Prompt`: the generated `<heartbeat>` prompt string
3. Record the returned background `TaskId` on disk so every future wakeup can
   self-cancel cleanly:
   ```bash
   node "$CLI" job bind my-waves --schedule-task-id "<taskId>"
   ```
4. End your turn cleanly (never sleep in shell!) — Antigravity wakes this exact
   conversation up automatically on every cron tick.

## Step 4: Execute Each Heartbeat Wakeup Tick

On every `<heartbeat>` wakeup:

1. **Read disk state first**: `node "$CLI" job show <id>`.
   - If `job.status !== "ACTIVE"`, immediately call
     `manage_task(Action="kill", TaskId=job.binding.scheduleTaskId)` and finish
     quietly with `DONT_NOTIFY`.
2. **Inspect the monitored target**:
   - For Gemini Web Wave supervision (see
     [wave-orchestration-playbook.md](./references/wave-orchestration-playbook.md)):
     reuse the bound `browser` subagent via `send_message` (or open `targetUrl`
     with `agy-gemini-web`). Verify the active account matches, then check if
     the current wave is still streaming/running (`Stop response` visible or
     task still in progress).
3. **Branch on observed state**:
   - **Still running / pending**:
     ```bash
     node "$CLI" tick record <id> --decision DONT_NOTIFY --wave-status RUNNING --message "Wave 1 still running"
     ```
     Output ONLY the quiet `<heartbeat>` XML block (no noisy prose) and end turn.
   - **Output ready -> Save locally -> Verify**:
     - Save/download the full output into `<outputDir>/<waveId>.md` (and any
       attachments/downloads into `<outputDir>/<waveId>-files/`).
     - Run deterministic verification + semantic acceptance review:
       ```bash
       node "$CLI" verify wave <id> --response-file "<saved-file>"
       ```
     - **If PASS**:
       ```bash
       node "$CLI" tick record <id> --decision NOTIFY --wave-status PASSED --output-file "<saved-file>" --message "Wave 1 verified and saved"
       ```
       - If returned `nextAction === "DISPATCH_NEXT_WAVE"`, immediately send
         `nextWave.prompt` to the target (same Gemini Web tab / configured
         target), then run `node "$CLI" wave start <id> --wave-id "<nextWave.id>"`.
       - If returned `shouldKillSchedule === true` (all waves complete!), cancel
         the schedule via `manage_task(Action="kill", TaskId=...)` and report
         final completion with all local deliverable paths.
     - **If FAIL**:
       ```bash
       node "$CLI" tick record <id> --decision NOTIFY --wave-status FAILED --message "<specific gap>"
       ```
       - If `nextAction === "RETRY_WAVE"`, send a targeted revision prompt in
         the same chat/target and wait for the next tick.
       - If `nextAction === "NOTIFY_USER_FAILURE"` (retries exhausted), cancel
         the schedule via `manage_task(Action="kill")` and alert the user.

## Step 5: Pause, Resume, Inspect, or Optional Cross-Restart Sidecar

- Status board: `node "$CLI" job list` / `node "$CLI" tick history <id>`
- Pause / Resume: `node "$CLI" job pause <id>` (+ `manage_task(kill)`) /
  `node "$CLI" job resume <id>` (+ re-arm `schedule`)
- Optional cross-restart AGY Automation fallback (only if the user explicitly
  wants polling to survive restarting Antigravity):
  `node "$CLI" sidecar export <id> --timezone Asia/Shanghai --write`
  Then link the user to `[Open Automations Dashboard](sidecar://dashboard)` to
  enable it manually (never hand-edit `user_config.json`).

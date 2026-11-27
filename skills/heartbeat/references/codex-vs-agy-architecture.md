# Codex Heartbeats vs Antigravity Automations & `agy-heartbeat`

Architectural comparison grounded in reverse-engineering shipped `OpenAI.Codex`
(`app.asar` + `codex.db` + `automation.toml`) alongside Antigravity's native
`schedule` tool and `sidecar.json` Automations.

## 1. How Codex Desktop Implements Scheduled Tasks & Heartbeats

Codex separates scheduled work into **two distinct kinds** in `codex.db`
(`automations` table) and `~/.codex/automations/<id>/automation.toml`:

1. **`kind = "cron"`**: Standalone scheduled job (`cwds`, `project_id`,
   `execution_environment`, `auto_archive`) that creates a **new thread** on
   each run and logs runs in `automation_runs` / `inbox_items`.
2. **`kind = "heartbeat"`**: Stateful **same-thread polling wakeup** bound to an
   existing conversation via `target_thread_id`:
   - Uses an RRULE interval (e.g. `FREQ=MINUTELY;INTERVAL=20`), computing the
     next nominal run from `now + interval` (sliding cadence so overlapping
     runs do not pile up) plus deterministic SHA-256 jitter via
     `.run-jitter-salt`.
   - Injects a `<heartbeat>` wakeup envelope (`<automation_id>`,
     `<current_time_iso>`, `<instructions>`) directly into `target_thread_id`.
   - Enforces a **quiet-by-default decision protocol**: the assistant closes
     each wakeup turn with `<heartbeat><decision>NOTIFY|DONT_NOTIFY</decision><message>...</message></heartbeat>`.
     Routine "still running / pending" ticks choose `DONT_NOTIFY` and stay
     silent in the UI; only material transitions, completions, failures, or
     required user actions emit `NOTIFY`.
   - Supports **self-update** (updating prompt/state as phases progress) and
     **self-stop** (pausing or deleting the heartbeat once the monitored goal
     finishes).

## 2. Why Antigravity's Built-In `/automation` Alone Does Not Fit Wave 1–5

| Capability | AGY `/automation` (`sidecar.json`) | AGY `schedule` Tool Alone | **`agy-heartbeat` Plugin** |
| :--- | :--- | :--- | :--- |
| Same-thread continuity & open `browser` subagent | No (`agentapi new-conversation` starts blank chat every tick) | Yes (`CronExpression` + `IsDaemon: true` wakes same conversation) | **Yes** (same conversation + bound `browserSubagentId` & `targetUrl`) |
| Survives 256K compaction / long 5h+ multi-wave runs | Stateless prompt only | Context can compact over hours | **Yes** (atomic disk state `job.json` + `history.jsonl` read every tick) |
| Wave 1–5 state machine (save -> verify -> dispatch next) | None | Manual prompt prose | **Built-in** (`waves[]`, deterministic `verify wave`, auto-advance) |
| Quiet-by-default polling (`DONT_NOTIFY`) | Noisy (creates new chat every tick) | Unstructured | **Built-in** (Codex-style `NOTIFY` / `DONT_NOTIFY` protocol & stats) |
| Automatic self-stop when finished | Runs forever until manually disabled | Manual `manage_task(kill)` | **Built-in** (`shouldKillSchedule: true` -> `manage_task(kill)`) |
| Optional cross-restart cron fallback | Native sidecar | Stops if app closes | **Optional `sidecar export`** (disk-backed so fresh runs stay stateful & auto-skip when `COMPLETED`) |

# AGY-Heartbeat

> **Codex-style general-purpose stateful heartbeat scheduler for Google Antigravity — describe any polling, monitoring, or multi-stage job in natural language (builds/training, CI/PR checks, file/API watchers, or browser/Gemini Web Wave 1–5), wake up the same conversation every N minutes, stay quiet while pending (`DONT_NOTIFY`), pause/delete effortlessly anytime, and auto-stop on completion. Pure Node.js (`0` dependencies).**

---

## 10-Second Install Inside Antigravity

Paste this prompt into any Antigravity chat window:

```text
Please clone https://github.com/Wang-auspicious/agy-heartbeat locally and run `node install.js --copy` to globally install and enable the `agy-heartbeat` plugin, then verify it with `node install.js --status`.
```

---

## Why `agy-heartbeat`?

Antigravity's built-in `/automation` (`sidecar.json`) starts a **brand-new blank conversation** on every cron tick (`agentapi new-conversation`) — great for stateless daily digests, but unable to hold stateful same-thread context, open browser subagents, quiet-on-pending polling, or automatic self-stop.

Inspired by reverse-engineering Codex Desktop's `kind = "heartbeat"` architecture (`target_thread_id`, quiet-by-default `<heartbeat><decision>NOTIFY|DONT_NOTIFY</decision></heartbeat>`, self-updating phase state, and instant stop/delete), `agy-heartbeat` pairs:

1. **Durable Disk State Machine** (`~/.gemini/config/agy-heartbeat/jobs/<id>/job.json` + `history.jsonl`) — survives 256K context compaction across multi-hour runs.
2. **Antigravity Native In-Conversation `schedule(CronExpression, IsDaemon=true)`** — wakes up the **exact same conversation** and preserves live context / subagents.
3. **Flexible Modes**:
   - **Generic Polling & Supervision**: long local builds/training, GitHub PR/CI checks, API/file/download readiness, periodic health checks.
   - **Multi-Stage / Wave Pipelines**: poll -> save deliverables locally -> `verify wave` -> advance to next stage -> auto-kill schedule via `manage_task(kill)` when done.
4. **Zero-Friction Control**: create from natural language, pause/change cadence/delete in one sentence (or delete the job folder directly — next tick self-kills cleanly).
5. **Optional Cross-Restart Sidecar Export**: `sidecar export` generates a disk-backed `sidecar.json` when you explicitly want polling to survive app restarts without amnesia.

---

## Natural-Language Examples

```text
# Any long-running local or CI task
每 15 分钟唤醒检查一次训练日志有没有收敛：还在跑就静默，收敛了自动跑评估脚本并汇报给我，完成后自动停掉定时任务。

# Multi-wave browser / Gemini Web task
我在右侧栏发了 Wave 1-5，每 20 分钟检查一次，出结果就保存到本地并验收，通过后发下一个 Wave，全部完成后自动停止。

# Instant control
看看当前心跳任务状态 / 改成每 30 分钟一次 / 直接删掉这个心跳任务。
```

---

## CLI Quick Reference (`tools/heartbeat/cli.js`)

| Command | Purpose |
| :--- | :--- |
| `job create / list / show / bind / pause / resume / complete / delete` | Manage durable heartbeat/polling jobs on disk |
| `wave add / start` | Register Wave 1–N prompts, acceptance rules, retry budgets, and mark active wave running |
| `tick prompt / record / history / parse` | Build Codex-style `<heartbeat>` wakeup envelope, record `NOTIFY`/`DONT_NOTIFY` ticks, auto-advance waves, and signal `shouldKillSchedule` |
| `verify wave` | Deterministically validate a saved local wave deliverable against its acceptance rules |
| `sidecar export` | Optionally export a disk-backed AGY `sidecar.json` for cross-restart cron fallback |

---

## Local Verification

```bash
npm test
node ./install.js --copy
node ./install.js --status
```

## License

[MIT](./LICENSE)

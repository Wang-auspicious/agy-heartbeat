# AGY-Heartbeat

> **Codex-style stateful heartbeat scheduler & multi-wave polling supervisor for Google Antigravity — wake up the same conversation every N minutes, keep your right-hand browser tab alive, save deliverables locally, verify acceptance, auto-advance Wave 1 → 5, stay quiet while pending (`DONT_NOTIFY`), and auto-stop on completion. Pure Node.js (`0` dependencies).**

---

## Why `agy-heartbeat`?

Antigravity's built-in `/automation` (`sidecar.json`) starts a **brand-new blank conversation** on every cron tick (`agentapi new-conversation`) — great for stateless daily digests, but unable to supervise a multi-hour Wave 1–5 task running inside your open right-hand browser tab.

Inspired by reverse-engineering Codex Desktop's `kind = "heartbeat"` architecture (`target_thread_id`, quiet-by-default `<heartbeat><decision>NOTIFY|DONT_NOTIFY</decision></heartbeat>`, self-updating phase state, and self-stop), `agy-heartbeat` pairs:

1. **Durable Disk State Machine** (`~/.gemini/config/agy-heartbeat/jobs/<id>/job.json` + `history.jsonl`) — immune to 256K context compaction across 5+ hour runs.
2. **Antigravity Native In-Conversation `schedule(CronExpression, IsDaemon=true)`** — wakes up the **exact same conversation** and reuses your open right-hand `browser` subagent (`agy-gemini-web`).
3. **Wave Pipeline & Acceptance Gate** — poll -> save locally -> `verify wave` -> advance to Wave `N+1` -> auto-kill schedule via `manage_task(kill)` when the final wave passes.
4. **Optional Cross-Restart Sidecar Export** — `sidecar export` generates a disk-backed `sidecar.json` when you explicitly want polling to survive app restarts without amnesia.

---

## Install

```bash
node ./install.js --copy
node ./install.js --status
```

---

## Typical Usage (Gemini Web Wave 1–5)

```text
/heartbeat 我在右侧栏 Gemini Web 发了 Wave 1-5 任务，每个 Wave 预计 1 小时以上。
请每 20 分钟唤醒检查一次：还在跑就静默跳过，出结果就保存到本地目录并做验收，通过后自动发下一个 Wave 的 prompt，全部完成后自动停止定时任务并汇报给我。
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

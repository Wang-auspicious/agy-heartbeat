# Gemini Web Wave 1–5 Orchestration Playbook

End-to-end operational loop combining **`agy-heartbeat`** + **`agy-gemini-web`**
for long-running multi-wave tasks in the right-hand browser (e.g. 5 waves, 1+
hour per wave, 20-minute polling interval).

## 1. Initial Setup (Minute 0)

1. Prepare a local deliverable directory (e.g. `D:/Desktop/project-waves/`).
2. Create the heartbeat job with `--interval 20`, `--account ultra` (or target
   alias), `--target-url <gemini-chat-url>`, and `--output-dir`:
   ```bash
   node "$CLI" job create gemini-wave-run \
     --name "Gemini Web Wave 1-5" \
     --interval 20 \
     --account ultra \
     --target-url "https://gemini.google.com/u/1/app/<chatId>" \
     --output-dir "D:/Desktop/project-waves"
   ```
3. Register `wave-1` through `wave-5` (each with its prompt or `--prompt-file`
   and acceptance rules via `wave add` or `--waves-file`).
4. Ensure Wave 1 is running in the right-hand Gemini Web tab, bind
   `--browser-subagent-id` and `--target-url`, and call `wave start`.
5. Call `tick prompt gemini-wave-run --json`, arm native
   `schedule(CronExpression="*/20 * * * *", IsDaemon=true, Prompt=...)`, and
   bind `--schedule-task-id`.

## 2. Every 20-Minute Wakeup Tick

1. Run `job show gemini-wave-run` to reload exact disk state (immune to context
   compaction).
2. Check the active wave in the right-hand browser via `send_message` to the
   bound `browser` subagent (never spawn duplicate tabs unnecessarily):
   - Inspect whether Gemini Web is still running (`button[aria-label="Stop response"]`
     or an in-progress Task indicator is visible, or the latest wave output is
     not yet rendered).
3. **If still running**:
   - Run `tick record gemini-wave-run --decision DONT_NOTIFY --wave-status RUNNING --message "Wave N still running"`.
   - Return ONLY the quiet `<heartbeat>` XML block and end your turn.
4. **If completed**:
   - Extract the complete Markdown/text response from the DOM (and download any
     generated files/exports from Gemini Web into `<outputDir>/<waveId>-files/`).
   - Write the complete wave response to `<outputDir>/<waveId>.md`.
   - Run `verify wave gemini-wave-run --response-file "<outputDir>/<waveId>.md"`
     AND perform semantic acceptance verification against `customCriteria`.
5. **Transition**:
   - **PASS**:
     - Run `tick record gemini-wave-run --decision NOTIFY --wave-status PASSED --output-file "<outputDir>/<waveId>.md" --message "Wave N verified & saved"`.
     - If `nextAction === "DISPATCH_NEXT_WAVE"`: send `nextWave.prompt` into the
       same Gemini Web tab via `send_message`, verify generation started, run
       `wave start gemini-wave-run --wave-id "<nextWave.id>"`, emit a concise
       `NOTIFY` progress summary, and wait for the next 20-minute tick.
     - If `shouldKillSchedule === true` (Wave 5 passed!): call
       `manage_task(Action="kill", TaskId=job.binding.scheduleTaskId)` and
       deliver the final `NOTIFY` summary listing all 5 verified local files.
   - **FAIL**:
     - Run `tick record gemini-wave-run --decision NOTIFY --wave-status FAILED --message "<specific gap>"`.
     - If `nextAction === "RETRY_WAVE"`: send the targeted revision instruction
       in the same Gemini Web chat and wait for the next tick.
     - If `nextAction === "NOTIFY_USER_FAILURE"`: kill the schedule and escalate
       clearly to the user with the saved draft and failure details.

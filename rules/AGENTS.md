# Antigravity 定时唤醒监督与多 Wave 轮询规范 (agy-heartbeat)

## 1. 触发方式（命令 / 自然语言 / 长任务自主启用）
- **显式命令**：用户输入 `/heartbeat` 或点名 `heartbeat` 技能时，立即加载并执行 `heartbeat` 技能。
- **自然语言**：用户要求“每 N 分钟唤醒检查一次 / 定时轮询 / 监督 Wave 1–5 / 出结果下载本地验收后自动发下一波 / 查看或暂停心跳任务”时，直接启用 `agy-heartbeat`，**不要**把这类有状态轮询任务错误路由到无记忆的 `/automation`（每次开新空会话的 sidecar）。
- **默认运行机制**：有状态监督（如右侧浏览器 Gemini Web 长耗时 Wave 1–5、长时间构建/训练、异步外部任务）优先使用 **盘面状态机（`~/.gemini/config/agy-heartbeat/jobs/<id>/job.json`）+ 会话内原生 `schedule(CronExpression, IsDaemon=true)`**，从而在同一会话内保留打开的右侧 `browser` 子代理并抗 256K 上下文压缩。

## 2. 必须遵守的硬约束
1. **静默轮询优先（Codex `DONT_NOTIFY` 协议）**：目标仍在运行、未出结果时，调用 `tick record --decision DONT_NOTIFY`，仅输出精简心跳状态，绝不反复刷屏打扰用户；仅在 Wave 完成、验收失败、状态切换或全部结束时输出 `NOTIFY`。
2. **先落盘、再验收、后推进**：每次轮询先读盘面 `job.json`；若 `status !== "ACTIVE"` 立即用 `manage_task(Action="kill")` 停止定时器。Wave 产出必须先保存/下载到本地 `outputDir` 并通过 `verify wave` + 语义验收，才允许推进下一 Wave。
3. **完成即自停**：`tick record` 返回 `shouldKillSchedule: true`（全部 Wave 通过或达到上限）时，必须主动调用 `manage_task(Action="kill", TaskId=...)` 注销定时任务，防止空转。
4. **跨重启兜底**：仅当用户明确要求关闭 Antigravity 后仍继续运行，才使用 `sidecar export` 生成带盘面状态文件的 `sidecar.json`（禁止擅自修改 `user_config.json` 启用）。

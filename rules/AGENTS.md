# Antigravity 通用定时唤醒监督与轮询规范 (agy-heartbeat)

## 1. 适用范围与自然语言触发（不限于任何单一工具）
- **通用场景**：适用于**任意**需要周期性唤醒、状态轮询、条件触发或分阶段推进的长任务——包括但不限于：长时间训练/编译/脚本监控、GitHub PR/CI 盯盘、文件/接口/下载轮询、定时巡检、以及右侧浏览器（如 Gemini Web）的多 Wave 长耗时任务。
- **自然语言即建即用**：用户只需口头说出监控目标、大致频率、完成条件或后续动作（无需手写 cron、JSON 或命令，也无需敲 `/heartbeat`），主 Agent 直接设计好状态机、落盘 `job.json` 并挂载会话内原生 `schedule(CronExpression, IsDaemon=true)`，同时不要把这类有状态轮询任务错误路由到每次开新空白会话的 `/automation`。
- **随手暂停 / 改频 / 一键删除**：用户随时说“停掉 / 删掉 / 暂停 / 改到每 N 分钟”，立即调用 `job delete`（或 `job pause`）并用 `manage_task(Action="kill")` 注销对应定时器，做到像 Codex 一样即删即停、零残留。

## 2. 必须遵守的硬约束
1. **静默轮询优先（Codex `DONT_NOTIFY` 协议）**：目标仍在运行或状态无实质变化时，记录 `tick record --decision DONT_NOTIFY`，只输出极简心跳块不刷屏；仅在阶段完成、验收失败、状态跃迁或需用户介入时 `NOTIFY`。
2. **先读盘、再检查、缺失即自停**：每次唤醒先读取盘面 `job.json`；若文件已被删除或 `status !== "ACTIVE"`，立即调用 `manage_task(Action="kill")` 自停定时器并静默退出。
3. **落盘验收与完成自停**：需要交付产物的任务必须先落盘验证再推进下一阶段；`tick record` 返回 `shouldKillSchedule: true` 时必须主动 `manage_task(Action="kill")` 销毁定时器。
4. **跨重启兜底**：仅当用户明确要求关闭 Antigravity 后仍继续运行，才使用 `sidecar export` 生成带盘面状态文件的 `sidecar.json`（禁止擅自修改 `user_config.json` 启用）。

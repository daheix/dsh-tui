# ws-dsh03-gateway-adapter

- 目标：适配 dsh 0.3.0-rc.3 typert gateway（client contract 全面升级）
- worktree：/home/wsc/mydsh/dsh-tui（main 工作区）
- 文件范围：lib/client.js（本次唯一改动文件）；后续同 workstream 可扩展 lib/stream.js、lib/live.js、lib/session.js
- Implementer：daheix（本会话）
- Reviewer：待独立审查（合并 main 前置条件）
- 依赖：无新增依赖；dsh web 0.3.0-rc.3 运行实例（192.168.254.193:3080 / 本地 3090 代理）
- 恢复点：main@56cb5fb（fork 原始状态）
- 协议实测记录：
  - POST /api/session/create（args.request={cwd?,agentPreset?,sessionId?}）→ ok:true
  - POST /api/session/list（args._request={}）→ ok:true（items）
  - POST /api/session/prompt（args.request={sessionId,content:[{type,text}],mode?,requestId?}）→ accepted:true
  - POST /api/session/cancel（args.request）
  - POST /api/session/events（args.request={address:{kind:"session",sessionId},maxMessages?,beforeSeq?,throughSeq?}）→ {records,cursor,hasMore}（= 旧 session.history）
  - WS /api/remote.mux（101，需 cookie；dsh-tui 经本地代理 ws://127.0.0.1:3090 连接）
  - 已退役端点：session.history、subagent.list（404）

# Web 端能力对齐路线图（2026-12-18 定稿）

原则：操作能力与 web 端对齐（同一 typert gateway，web 能调的 TUI 都能调）；
呈现形式按终端长处各自最优；内存纪律（惰性渲染/流裁剪/零 host 加载）不可破。

## P1 多窗口会话（多标签）
- Tab 切换多会话，每个 tab 独立 LiveConversation
- 惰性渲染：仅当前 tab 跑 Ink 渲染循环；后台 tab 只保留折叠数据（裁剪上限）
- 快捷键：Ctrl+T 新 tab / Ctrl+W 关 / Alt+数字 切换；鼠标点击 tab 栏
- 涉及：ui/components.js（tab 栏）、bin/interactive.js（多 Session 实例）、lib/live.js（多实例内存上限）

## P2 工具调用步骤菜单 + 鼠标
- 工具卡片展开/折叠（Enter 展开、鼠标点击切换）
- 操作菜单：工具结果上「复制路径/重跑/插入引用」（键盘 + 点击）
- 鼠标：Ink mouse 支持（滚轮翻历史、点击选中）——降级到不支持鼠标的终端纯键盘
- 涉及：ui/components.js、lib/fold.js（步骤结构化）

## P3 插件数据通用视图
- 状态栏扩展：run-logs / ratelimit / subagent 树 / goal 进度（RPC 文本表格渲染，不做图形复刻）
- 数据源：web 端对应 RPC（typert gateway 已通），新增 lib/widgets/ 通用表格组件
- 明确不做：插件 client-ui React bundle 的 1:1 复刻

## P4 web 端能力对齐矩阵（typert gateway 端点）
- session: create/list/page/events/prompt/cancel/fork/search/rename/selectModel/attachment/updateQueue/projections/state/observe*/wait/follow/control
- workspace: 归档/置顶/排序等 14 个；job: kill+；skills: 12 个
- 优先补 TUI 缺口：resume 列表完善（page+search）、fork、归档

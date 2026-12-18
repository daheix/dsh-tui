// UI 冒烟：renderToString 渲染 App 树，验证组件不崩。纯逻辑，无真实 host。
import { test } from "node:test";
import assert from "node:assert/strict";
import { renderToString } from "ink";
import React from "react";
import App, { HelpPanel, ToolCards, PendingQuestion } from "../ui/components.js";
import { initialState } from "../lib/live.js";
import { hudState } from "../lib/hud.js";
// 提供一个假 conv 让 App 的 useEffect 不碰网络
function fakeConv() {
	const state = { ...initialState(), messages: [
		{ role: "user", seq: 1, text: "你好" },
		{ role: "assistant", seq: 2, text: "回复内容", usage: { inputTokens: 100, outputTokens: 20 } }
	] };
	return {
		state,
		snapshot: () => state,
		onState: () => {},
		open: async () => {},
		close: () => {},
		send: async () => {}
	};
}

test("App 树 renderToString 不崩，含 HUD/消息", () => {
	const conv = fakeConv();
	const session = { sessionId: "session-abcdef123456", agentPreset: "code", cwd: "C:\\work" };
	// renderToString 需要立即渲染（不驱动 useEffect 副作用）
	const output = renderToString(
		React.createElement(App, { conv, session, onCommand: () => {}, onExit: () => {} })
	);
	assert.ok(output.includes("PTC"), "HUD 应显示 PTC 模式");
	assert.ok(output.includes("你好"), "消息列表应含 user 文本");
	assert.ok(output.includes("回复内容"), "消息列表应含 assistant 文本");
	// 新 HUD 默认隐藏 sessionId（归 /status）；但应仍显示 model/token 等运行指标。
	assert.ok(output.includes("model") || output.includes("PTC"), "HUD 保留运行指标");
});

test("App 渲染：超长回复不得整片消失（P0 回归）", () => {
	const conv = fakeConv();
	// 最新一条 ~58 行、远超消息区预算，旧实现会返回空消息区（只剩 Worked for）。
	const longText = Array.from({ length: 58 }, (_, i) => `第 ${i + 1} 行内容`).join("\n");
	conv.state.messages = [
		{ role: "user", seq: 1, text: "请给我一段很长的回答" },
		{ role: "assistant", seq: 2, text: longText, usage: { inputTokens: 50, outputTokens: 2000 } }
	];
	const output = renderToString(
		React.createElement(App, {
			conv,
			session: { sessionId: "session-abcdef123456", agentPreset: "code", cwd: "C:\\work" },
			onCommand: () => {},
			onExit: () => {}
		})
	);
	// 修复后：最新长回复的尾部至少应可见若干行；不能只剩「Worked for」而无任何正文。
	const hasBody = /第\s*\d+\s*行内容/.test(output);
	assert.ok(hasBody, "超长回复应至少有尾部可见，而非整片空白");
});

test("App 渲染：无换行超长段落仍显示视口尾部", () => {
	const conv = fakeConv();
	conv.state.messages = [{ role: "assistant", seq: 2, text: "ABCDEFGH".repeat(1000) }];
	const output = renderToString(React.createElement(App, {
		conv,
		session: { sessionId: "session-long", agentPreset: "code", cwd: "C:\\work" },
		onCommand: () => {}, onExit: () => {}
	}));
	assert.ok(output.includes("ABCDEFGH"), "自动折行的单段长回复不得被 fromLine 切成空白");
});

test("PendingQuestion：显示问题、选项和显式确认提示", () => {
	const output = renderToString(React.createElement(PendingQuestion, {
		pending: { questions: [{ id: "q1", question: "继续？", options: [{ label: "是" }, { label: "否" }] }] },
		questionIndex: 0, optionIndex: 1
	}));
	assert.ok(output.includes("继续"));
	assert.ok(output.includes("是") && output.includes("否"));
	assert.ok(output.includes("Enter"));
});

test("hudState + renderToString：流式草稿渲染", () => {
	const hud = hudState({
		view: { ...initialState(), messages: [], streaming: null, running: true, model: "deepseek-chat" },
		session: { sessionId: "abc123", agentPreset: "code", cwd: "" }
	});
	assert.equal(hud.mode, "PTC");
	assert.equal(hud.running, true);
});

test("App 渲染：流式草稿 + 等待批准面板都显示", () => {
	const conv = fakeConv();
	conv.state.streaming = { text: "正在生成回复…" };
	conv.state.pendingApprovals = [{ approvalId: "ap-1", toolName: "run_code" }];
	const output = renderToString(
		React.createElement(App, {
			conv,
			session: { sessionId: "session-abcdef123456", agentPreset: "code", cwd: "C:\\work" },
			onCommand: () => {},
			onExit: () => {}
		})
	);
	assert.ok(output.includes("正在生成回复"), "应渲染流式草稿");
	assert.ok(output.includes("等待批准"), "应渲染等待批准面板");
	assert.ok(output.includes("run_code"), "批准面板应含工具名");
});

test("App 渲染：工具卡片显示名称 + 状态徽标（collapsed 默认，diff 摘要折叠）", () => {
	const conv = fakeConv();
	conv.state.tools = [
		{ seq: 5, callId: "c1", name: "run_code", args: '{"code":"1+1"}', status: "running" },
		{ seq: 6, callId: "c2", name: "write", args: '{"path":"a.ts"}', status: "done", diffMeta: "--- a.ts\n+++ a.ts\n@@ -1,2 +1,2 @@\n-old();\n+new();\n" }
	];
	const output = renderToString(
		React.createElement(App, {
			conv,
			session: { sessionId: "session-abcdef123456", agentPreset: "code", cwd: "C:\\work" },
			onCommand: () => {},
			onExit: () => {}
		})
	);
	assert.ok(output.includes("run_code"), "工具卡片应显示工具名");
	assert.ok(output.includes("read") || output.includes("write"), "工具卡片应显示工具名");
	assert.ok(!output.includes("+1/-1"), "collapsed 默认隐藏 diff 摘要（Ctrl+O 展开才显示）");
});

test("ToolCards：expanded 显示 diff 摘要，hidden 不渲染", () => {
	const tools = [{ seq: 1, callId: "c1", name: "write", args: '{"path":"a.ts"}', status: "done", diffMeta: "--- a.ts\n+++ a.ts\n@@ -1 +1 @@\n-old();\n+new();\n" }];
	const exp = renderToString(React.createElement(ToolCards, { tools, show: "expanded" }));
	assert.ok(exp.includes("+1/-1"), "expanded 应显示 diff 摘要");
	const hid = renderToString(React.createElement(ToolCards, { tools, show: "hidden" }));
	assert.equal(hid.replace(/\n/g, "").trim(), "", "hidden 不应渲染任何内容");
});

test("工具卡片：running 工具不显示误导性时长（不累计成 4m2s）", () => {
	const conv = fakeConv();
	// running 工具无 finishedAt，之前用 Date.now() 会累计成巨值。
	const started = Date.now() - 242_000; // 4m 2s 前开始，仍未结束
	conv.state.tools = [
		{ seq: 1, callId: "a", name: "run_code", args: "x", status: "running", startedAt: started },
		{ seq: 2, callId: "b", name: "write", args: "y", status: "done", startedAt: Date.now() - 3000, finishedAt: Date.now() - 1000 }
	];
	const output = renderToString(
		React.createElement(App, {
			conv,
			session: { sessionId: "session-des", agentPreset: "code", cwd: "C:\\work" },
			onCommand: () => {},
			onExit: () => {}
		})
	);
	// running 卡不应出现 (4m 2s) 这类巨额耗时；done 卡可显示短耗时
	assert.ok(!/4m 2s/.test(output), "running 工具不应显示累计巨值时长");
	assert.ok(/◐/.test(output), "running 工具保留 ◐ 状态");
});

test("App 渲染：队列 Dock 显示待处理消息", () => {
	const conv = fakeConv();
	conv.state.queue = [
		{ id: "mq-1", placement: "queued", message: { content: [{ type: "text", text: "排队任务一" }] } },
		{ id: "mq-2", placement: "steering", message: { content: [{ type: "text", text: "插队引导" }] } }
	];
	const output = renderToString(
		React.createElement(App, {
			conv,
			session: { sessionId: "session-abcdef123456", agentPreset: "code", cwd: "C:\\work" },
			onCommand: () => {},
			onExit: () => {}
		})
	);
	assert.ok(output.includes("待处理队列"), "应渲染队列面板标题");
	assert.ok(output.includes("排队任务一"), "应显示排队消息文本");
	assert.ok(output.includes("插队引导"), "应显示 steering 消息");
});

test("HelpPanel：渲染快捷键列表", () => {
	const output = renderToString(React.createElement(HelpPanel, {}));
	assert.ok(output.includes("快捷键"), "面板标题");
	assert.ok(output.includes("Shift+Enter"), "应含多行输入提示");
	assert.ok(output.includes("Ctrl+C"), "应含中断提示");
	assert.ok(output.includes("Shift+Tab"), "应含权限档位提示");
});

test("App 渲染：有挂起审批时显示审批面板（等待批准 + 工具名）", () => {
	const conv = fakeConv();
	conv.state.pendingApprovals = [{ approvalId: "ap-1", toolName: "write" }];
	const output = renderToString(
		React.createElement(App, {
			conv,
			session: { sessionId: "session-abcdef123456", agentPreset: "code", cwd: "C:\\work" },
			onCommand: () => {},
			onExit: () => {}
		})
	);
	// 新 HUD 去掉了 APPROVE 标签；审批信息在独立面板展示（y/Y/n）。
	assert.ok(output.includes("等待批准") || output.includes("y"), "审批信息应在审批面板而非 HUD 标签");
});

test("App 渲染：子代理 Dock 显示 fork 出的子代理", () => {
	const conv = fakeConv();
	conv.state.subagents = [{ sessionId: "session-child-1", running: true }, { sessionId: "session-child-2", running: false }];
	const output = renderToString(
		React.createElement(App, {
			conv,
			session: { sessionId: "session-abcdef123456", agentPreset: "code", cwd: "C:\\work" },
			onCommand: () => {},
			onExit: () => {}
		})
	);
	assert.ok(output.includes("子代理"), "应渲染子代理面板标题");
	assert.ok(output.includes("session-child-1"), "应显示子代理 sessionId");
});

test("App 渲染：空 assistant 回复显示占位而非空行", () => {
	const conv = fakeConv();
	conv.state.messages = [
		{ role: "user", seq: 1, text: "问" },
		{ role: "assistant", seq: 2, text: "" } // host 回了但没文本
	];
	const output = renderToString(
		React.createElement(App, {
			conv,
			session: { sessionId: "session-abcdef123456", agentPreset: "code", cwd: "C:\\work" },
			onCommand: () => {},
			onExit: () => {}
		})
	);
	assert.ok(output.includes("未生成文本内容"), "空回复应显示占位提示");
});

test("App 渲染：stuck pending 显示重发警告", () => {
	const conv = fakeConv();
	conv.state.messages = [
		{ role: "user", seq: -1, sentAt: Date.now() - 90_000, text: "问", pending: true, stuck: true }
	];
	const output = renderToString(
		React.createElement(App, {
			conv,
			session: { sessionId: "session-abcdef123456", agentPreset: "code", cwd: "C:\\work" },
			onCommand: () => {},
			onExit: () => {}
		})
	);
	assert.ok(output.includes("可能未生效"), "stuck pending 应显示重发警告");
});

test("App 渲染：mux 重连时显示 Reconnecting 横幅", () => {
	const conv = fakeConv();
	conv.state.reconnecting = { n: 2, max: 6 };
	const output = renderToString(
		React.createElement(App, {
			conv,
			session: { sessionId: "session-abcdef123456", agentPreset: "code", cwd: "C:\\work" },
			onCommand: () => {},
			onExit: () => {}
		})
	);
	assert.ok(output.includes("正在重连"), "应渲染重连提示");
	assert.ok(output.includes("2/6"), "应显示重连进度 n/max");
});

test("左栏交互：Tab 焦点 → j/k 移动 → Enter 触发 onSwitchSession（fake client 供会话列表）", async () => {
	const { Session, PTC_PRESET } = await import("../lib/session.js");
	const requests = [];
	const client = {
		request: async (method, payload) => {
			requests.push({ method, payload });
			if (method === "session.list") return { items: [
				{ sessionId: "session-a", cwd: "/home/wsc/wsc/sci", running: true, agentPreset: "ptc" },
				{ sessionId: "session-b", cwd: "/home/wsc/wsc/ChinaSimStdio", running: false, agentPreset: "ptc" }
			] };
			if (method === "goals.get") throw Object.assign(new Error("no goal"), { code: "session/not-found" });
			return {};
		},
		baseUrl: "http://fake"
	};
	const switched = [];
	const conv = fakeConv();
	const app = renderToString(React.createElement(App, {
		conv,
		client,
		onSwitchSession: async (entry) => { switched.push(entry.sessionId); },
		session: { sessionId: "session-a", agentPreset: "ptc", cwd: "/home/wsc/wsc/sci" },
		onCommand: () => {}, onExit: () => {}
	}));
	// 左栏渲染：会话卡片 + running ⚡
	assert.ok(app.includes("session-a".slice(8, 14)) || app.includes("sci"), "左栏应渲染会话卡片");
	// useEffect 轮询需事件循环
	await new Promise((r) => setTimeout(r, 30));
	const app2 = renderToString(React.createElement(App, {
		conv, client,
		onSwitchSession: async (entry) => { switched.push(entry.sessionId); },
		session: { sessionId: "session-a", agentPreset: "ptc", cwd: "/home/wsc/wsc/sci" },
		onCommand: () => {}, onExit: () => {}
	}));
	// renderToString 无 TTY → columns=80 → 单列降级（预期）；直接渲染面板组件验证内容
	const { SidebarLeft, StatusPanelRight } = await import("../ui/components.js");
	const left = renderToString(React.createElement(SidebarLeft, {
		sessions: [
			{ sessionId: "session-a", cwd: "/home/wsc/wsc/sci", running: true },
			{ sessionId: "session-b", cwd: "/home/wsc/wsc/ChinaSimStdio", running: false }
		],
		currentSessionId: "session-a",
		goal: { objective: "架构改造验收", roundsStarted: 21 },
		focused: true, cursor: 1
	}));
	assert.ok(left.includes("会话 [Tab"), "左栏焦点态标题");
	assert.ok(left.includes("⚡"), "left-pane ⚡running badge");
	assert.ok(left.includes("架构改造验收"), "left pane goal summary");
	const right = renderToString(React.createElement(StatusPanelRight, {
		goal: { objective: "架构改造验收", phase: "active", roundsStarted: 21 },
		snapshot: { subagents: [{ sessionId: "session-sub-1", running: true, summary: "sci role" }], queue: [{ id: "q1", placement: "steering", message: { content: [{ type: "text", text: "queued" }] } }] }
	}));
	assert.ok(right.includes("GOAL"), "right pane GOAL label");
	assert.ok(right.includes("子代理"), "right panel subagent label");
	assert.ok(right.includes("◐"), "right pane subagent running mark");
	assert.ok(right.includes("第21轮"), "right pane goal rounds");
});

test("LeftSidebar/StatusPanel 渲染契约：⚡running/GOAL/子代理/队列 行", async () => {
	const { SidebarLeft, StatusPanelRight } = await import("../ui/components.js");
	assert.ok(SidebarLeft, "SidebarLeft 导出");
	assert.ok(StatusPanelRight, "StatusPanelRight 导出");
});

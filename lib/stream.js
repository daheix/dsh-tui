/**
 * mux 事件流客户端（dsh 0.3.0-rc.3 协议，2026-12-18 重写）。
 *
 * 0.3 的 WS 入口是 `/api/remote.mux`（RemoteStreamMux：多路复用的"流载体"）。
 * 协议（全部 JSON 文本帧）：
 *   客户端 → 服务端：`{type:"open", streamId, endpoint, payload:{args:{...}}}`
 *   服务端 → 客户端：`{type:"item", streamId, value}` / `{type:"error", streamId, error}`
 * 会话实时视图用 endpoint=`session/follow`：
 *   args.request = { address:{kind:"session", sessionId}, assistantStream:true, maxMessages? }
 * item.value 形态：
 *   {type:"snapshot", header, projections, cursor, records:[{type:"event",event}]}
 *   {type:"assistant-stream", frame:{type:"start"|"chunk"|"finish", ...chunk}}
 *   其余会话事件 value（{type:"event",event} 等）
 *
 * 本模块把 0.3 帧翻译成 0.2 的 MuxFrame（live.js 消费形态：payload.type =
 * session/subscribed | session/event | stream/error ...），上层零改动。
 * 零依赖：Node ≥22 内建全局 WebSocket（可注入 WebSocketImpl 单测）。
 *
 * 鉴权：WS upgrade 需要会话 Cookie（HttpOnly）——经本地反代 dsh-tui-proxy
 * （127.0.0.1:3090，注入 Cookie + upgrade 隧道）连接。
 */
import { DshClient } from "./client.js";

const FOLLOW_ENDPOINT = "session/follow";
const HISTORY_MAX_MESSAGES = 3; // follow 的基线窗口（历史以 snapshot.records 全量为准）

/** 从 0.2 SSE 块抽 data 载荷（保留：兼容历史/测试）。 */
export function extractSseData(chunk) {
	return chunk
		.split("\n")
		.filter((line) => line.startsWith("data: "))
		.map((line) => line.slice(6))
		.join("");
}

/** 解析一帧 JSON 为 ServerRequest 信封；非法返回 null（坏帧跳过，不杀流）。 */
export function parseServerRequest(raw) {
	try {
		const message = JSON.parse(raw);
		if (!message || message.type !== "server-request" || typeof message.payload !== "object") {
			return null;
		}
		return message;
	} catch {
		return null;
	}
}

/**
 * 0.3 item.value → 0.2 MuxFrame payload（可返回多个帧）。
 * @returns {Array<{type: string, [k: string]: any}>}
 */
export function translateFollowValue(value) {
	const frames = [];
	if (!value || typeof value !== "object") return frames;
	switch (value.type) {
		case "snapshot": {
			const lastSeq = value.cursor ?? value.records?.at(-1)?.event?.seq ?? 0;
			frames.push({ type: "session/subscribed", lastSeq });
			for (const record of value.records ?? []) {
				if (record?.type === "event" && record.event) {
					frames.push({ type: "session/event", event: record.event });
				}
			}
			break;
		}
		case "assistant-stream": {
			const frame = value.frame ?? {};
			if (frame.type === "chunk" && frame.chunk) {
				frames.push({ type: "session/event", event: { type: "assistant/chunk", data: { chunk: frame.chunk } } });
			}
			// start/finish 等控制帧：0.2 折叠无对应 case，忽略
			break;
		}
		default:
			if (value.event) frames.push({ type: "session/event", event: value.event });
			else if (value.type) frames.push({ ...value });
			break;
	}
	return frames;
}

export class MuxStream {
	constructor(baseUrl, { fetchImpl = fetch, WebSocketImpl = (typeof WebSocket !== "undefined" ? WebSocket : undefined) } = {}) {
		this.baseUrl = String(baseUrl).replace(/\/+$/, "");
		this.fetchImpl = fetchImpl;
		this.WebSocketImpl = WebSocketImpl;
	}

	/** http(s):// → ws(s)://（同一 host/port 的 WebSocket 入口）。 */
	#wsUrl() {
		return this.baseUrl.replace(/^http/i, "ws") + "/api/remote.mux";
	}

	/**
	 * 打开会话跟随流并按 0.2 MuxFrame 逐帧产出。
	 * @param {{ signal?: AbortSignal, onOpen?: () => void, sessionId: string, WebSocketImpl?: any }} opts
	 */
	async *frames({ signal, onOpen, sessionId, WebSocketImpl } = {}) {
		if (!sessionId) throw new Error("MuxStream.frames 需要 sessionId（0.3 session/follow 流）");
		const Impl = WebSocketImpl ?? this.WebSocketImpl;
		if (!Impl) {
			throw new Error("无 WebSocket 实现（Node ≥22 内建全局 WebSocket，或注入 WebSocketImpl）");
		}
		const ws = new Impl(this.#wsUrl());
		const streamId = `s-tui-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
		const inbox = [];
		let closed = false;
		let closeError = null;
		let wake = null;
		let opened = false;

		const settle = () => { if (wake) { const w = wake; wake = null; w(); } };

		ws.addEventListener("open", () => {
			// 0.3 流协议：open 帧（session/follow = 历史基线 + 实时增量 + assistant 打字流）
			ws.send(JSON.stringify({
				type: "open",
				streamId,
				endpoint: FOLLOW_ENDPOINT,
				payload: { args: { request: {
					address: { kind: "session", sessionId },
					assistantStream: true,
					maxMessages: HISTORY_MAX_MESSAGES
				} } }
			}));
			onOpen?.();
			settle();
		});
		ws.addEventListener("message", (ev) => {
			let serverFrame;
			try {
				serverFrame = JSON.parse(typeof ev.data === "string" ? ev.data : String(ev.data ?? ""));
			} catch {
				return; // 坏帧跳过，不杀流
			}
			if (serverFrame.type === "item" && serverFrame.streamId === streamId) {
				for (const payload of translateFollowValue(serverFrame.value)) {
					inbox.push({ type: "server-request", rpcId: `mux-${serverFrame.streamId}-${inbox.length}`, method: "remote.mux", payload });
				}
			} else if (serverFrame.type === "error" && serverFrame.streamId === streamId) {
				inbox.push({ type: "server-request", rpcId: `mux-err-${inbox.length}`, method: "remote.mux", payload: { type: "stream/error", error: serverFrame.error } });
			}
			settle();
		});
		ws.addEventListener("error", (ev) => {
			closeError = closeError ?? new Error(`transport failure for remote.mux: ${ev.message || "websocket error"}`);
			settle();
		});
		ws.addEventListener("close", (ev) => {
			closed = true;
			if (!closeError && ev && typeof ev.code === "number" && ev.code !== 1000 && !opened) {
				closeError = new Error(`remote.mux 握手失败（code ${ev.code}）——检查 dsh-tui-proxy 与 cookie`);
			}
			settle();
		});
		const onAbort = () => { try { ws.close(); } catch {} closed = true; settle(); };
		if (signal) {
			if (signal.aborted) onAbort();
			else signal.addEventListener("abort", onAbort, { once: true });
		}

		try {
			for (;;) {
				while (inbox.length === 0 && !closed) {
					await new Promise((r) => { wake = r; });
				}
				if (inbox.length > 0) yield inbox.shift();
				else if (closed) {
					if (closeError) throw closeError;
					return;
				}
			}
		} finally {
			if (signal) signal.removeEventListener("abort", onAbort);
			try { ws.close(); } catch {}
		}
	}
}

/** 应答一个可应答的 server-request（approval/question requested 用），走 /api/respond。 */
export async function respond(client, rpcId, result) {
	const response = await client.respond(rpcId, result);
	return response;
}

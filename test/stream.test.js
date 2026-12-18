import assert from "node:assert/strict";
import test from "node:test";
import { MuxStream, translateFollowValue, extractSseData, parseServerRequest } from "../lib/stream.js";

function fakeWebSocket(messages, { errorMessage = null } = {}) {
	return class FakeWS {
		constructor(url) {
			this.url = url; this._listeners = {}; this.closed = false;
			// 微任务里统一发帧：保证 frames() 先完成监听器注册（同一宏任务）
			queueMicrotask(() => {
				this._emit("open");
				for (const data of messages) this._emit("message", { data });
				if (errorMessage) this._emit("error", { message: errorMessage });
				this._emit("close");
				this.closed = true;
			});
		}
		addEventListener(type, fn) { (this._listeners[type] ||= []).push(fn); }
		removeEventListener(type, fn) { (this._listeners[type] = (this._listeners[type] || []).filter((f) => f !== fn)); }
		_emit(type, data) { for (const fn of this._listeners[type] || []) fn(data ?? {}); }
		close() { this.closed = true; for (const fn of this._listeners.close || []) fn({ code: 1000 }); }
	};
}

test("MuxStream.frames（0.3）：open 帧形态正确（斜杠端点 + args.request + assistantStream）", async () => {
	const sent = [];
	const FakeWS = class {
		constructor(url) { this.url = url; this._l = {}; }
		addEventListener(type, fn) { (this._l[type] ||= []).push(fn); }
		removeEventListener() {}
		send(data) { sent.push(JSON.parse(data)); }
		close() { for (const fn of this._l.close || []) fn({ code: 1000 }); }
		_fireOpen() { for (const fn of this._l.open || []) fn({}); }
	};
	const stream = new MuxStream("http://127.0.0.1:3080", { WebSocketImpl: FakeWS });
	const iter = stream.frames({ sessionId: "session-x" })[Symbol.asyncIterator]();
	const first = await iter.next(); // open 后挂起
	const inst = stream.WebSocketImpl === FakeWS ? null : null;
	void inst;
	// open 帧已发出（FakeWS._fireOpen 在构造后由 frames() 触发——open 监听器同步 send）
	assert.equal(sent.length, 1, "open 帧已发送");
	assert.equal(sent[0].type, "open");
	assert.equal(sent[0].endpoint, "session/follow");
	assert.equal(sent[0].payload.args.request.address.kind, "session");
	assert.equal(sent[0].payload.args.request.address.sessionId, "session-x");
	assert.equal(sent[0].payload.args.request.assistantStream, true);
	await iter.return?.();
});

test("translateFollowValue：snapshot/assistant-stream/事件 三种 0.3 帧翻译", async () => {
	const { translateFollowValue } = await import("../lib/stream.js");
	const f1 = translateFollowValue({ type: "snapshot", cursor: 7, records: [
		{ type: "event", event: { type: "user/message", seq: 5 } },
		{ type: "event", event: { type: "assistant/message", seq: 6 } }
	] });
	assert.equal(f1.length, 3);
	assert.equal(f1[0].type, "session/subscribed");
	assert.equal(f1[0].lastSeq, 7);
	assert.equal(f1[1].type, "session/event");
	assert.equal(f1[1].event.type, "user/message");
	const f2 = translateFollowValue({ type: "assistant-stream", frame: { type: "chunk", chunk: { type: "text-delta", text: "abc" } } });
	assert.equal(f2.length, 1);
	assert.equal(f2[0].type, "session/event");
	assert.equal(f2[0].event.type, "assistant/chunk");
	assert.equal(f2[0].event.data.chunk.type, "text-delta");
	const f3 = translateFollowValue({ type: "event", event: { type: "turn/end", seq: 9 } });
	assert.equal(f3.length, 1);
	assert.equal(f3[0].type, "session/event");
	assert.equal(f3[0].event.type, "turn/end");
});

test("MuxStream.frames：WebSocket error → transport failure", async () => {
	const FakeWS = fakeWebSocket([], { errorMessage: "connection refused" });
	const stream = new MuxStream("http://127.0.0.1:3080", { WebSocketImpl: FakeWS });
	await assert.rejects(async () => {
		for await (const _ of stream.frames({ sessionId: "session-x" })) { /* noop */ }
	}, /transport failure for remote\.mux: connection refused/);
});

test("MuxStream.frames：signal abort 干净终止（不抛错）", async () => {
	const FakeWS = fakeWebSocket([], {});
	const stream = new MuxStream("http://127.0.0.1:3080", { WebSocketImpl: FakeWS });
	const ac = new AbortController();
	ac.abort();
	const frames = [];
	for await (const f of stream.frames({ signal: ac.signal, sessionId: "session-x" })) frames.push(f);
	assert.deepEqual(frames, [], "已 abort 应立即结束且不 yield");
});

test("parseServerRequest：合法信封解析出 payload", () => {
	const raw = JSON.stringify({ type: "server-request", rpcId: "r-1", method: "remote.mux", payload: { type: "stream/error", error: { code: "internal", message: "x" } } });
	const message = parseServerRequest(raw);
	assert.equal(message.rpcId, "r-1");
	assert.equal(message.payload.type, "stream/error");
});

test("parseServerRequest：坏 JSON / 非 server-request → null", () => {
	assert.equal(parseServerRequest("{not json"), null);
	assert.equal(parseServerRequest(JSON.stringify({ type: "server-response", rpcId: "r", result: {} })), null);
	assert.equal(parseServerRequest(JSON.stringify({ type: "server-request", rpcId: "r" })), null);
});

test("extractSseData：注释/心跳行无 data → 空串", () => {
	assert.equal(extractSseData(": connected"), "");
	assert.equal(extractSseData(""), "");
});

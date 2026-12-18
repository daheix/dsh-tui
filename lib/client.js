import { randomUUID } from "node:crypto";

const DEFAULT_BASE = "http://127.0.0.1:3080";

/**
 * 0.3 网关兼容映射表：旧（0.2 点号）方法名 → 0.3 端点/参数/返回的转换。
 * 2026-12-18 实测（dsh 0.3.0-rc.3 typert gateway）：
 *  - session.history → session/events（分页读历史），args 字段 `request`，
 *    需要 address:{kind:"session",sessionId} + beforeSeq/maxMessages，
 *    返回 {records:[{type:"event",event}],cursor,hasMore}。
 */
const LEGACY_METHODS = {
	"session.history": {
		endpoint: "session/events",
		argsField: "request",
		wrapArgs: (p) => ({
			address: { kind: "session", sessionId: p.sessionId },
			...(p.beforeSeq !== undefined ? { beforeSeq: p.beforeSeq } : {}),
			...(p.maxMessages !== undefined ? { maxMessages: p.maxMessages } : {})
		}),
		unwrap: (v) => ({
			// records 元素与 0.2 history 的 events 元素同构（{type:"event",event:{...}}），原样映射
			events: v.records ?? [],
			cursor: v.cursor,
			hasMore: v.hasMore
		})
	}
};

/** descriptor 字段名自适应缓存：方法 → args 内层字段名（如 request/_request）。 */
const argsFieldCache = new Map();

/** Mint a fresh rpcId (the initiator always mints; responses echo it). */
export function mintRpcId() {
	return `rpc-${randomUUID()}`;
}

/**
 * Minimal DSH client carrier: one unary request over HTTP.
 *
 * Implements the four-quadrant envelope contract from `dsh-host-apiproxy`:
 * the POST body is a `ClientRequest` `{ type, rpcId, method, payload }` and the
 * response is a `ServerResponse` `{ type, rpcId, result }` echoing the rpcId.
 * Business failures surface as structured errors (`code: message`).
 */
export class DshClient {
	constructor(baseUrl = DEFAULT_BASE) {
		this.baseUrl = baseUrl.replace(/\/+$/, "");
	}

	/**
	 * Perform one unary client request.
	 *
	 * 2026-12-18 适配 dsh 0.3.0-rc.3 网关（typert gateway）：
	 * 1. 通道路径从点号改为斜杠：`session.create` → POST `/api/session/create`；
	 * 2. body.method 必须与 endpoint 一致（斜杠形式）；
	 * 3. payload 必须是 `{ args: {...} }`（恰好一个 plain-object args 字段）；
	 * 4. 各方法 args 内的字段名由 typert descriptor 决定（create/prompt/cancel 用
	 *    `request`，list 用 `_request`）——先按缓存/默认包裹，收到
	 *    `gateway/arguments-invalid: missing "X"` 时自适应重试一次并缓存。
	 * @param method - the domain method, e.g. `session.list`（点号，兼容旧调用方）.
	 * @param payload - the business payload (default `{}`).
	 * @returns the business value on success (`result.value`).
	 */
	async request(method, payload = {}) {
		const rpcId = mintRpcId();
		const endpoint = method.replace(/\./g, "/");
		// 0.3 网关兼容映射：session.history 已更名 session/events（分页读历史），
		// 返回结构也从 {events} 变为 {records:[{type:"event",event}],cursor,hasMore}——
		// 在 client 层做端点/参数/返回三重转换，上层（session/live/fold）保持 0.2 形态。
		const legacy = LEGACY_METHODS[method];
		let argsField = argsFieldCache.get(method) ?? (legacy ? legacy.argsField : "args");
		let methodForWire = legacy ? legacy.endpoint : endpoint;
		const wirePayload = () => legacy ? legacy.wrapArgs(payload) : payload;
		const attempt = async (field) => {
			const response = await fetch(`${this.baseUrl}/api/${methodForWire}`, {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ type: "client-request", rpcId, method: methodForWire, payload: { args: { [field]: wirePayload() } } })
			});
			if (!response.ok) {
				throw new Error(`HTTP ${response.status} from ${method} (wire=${methodForWire} field=${field})`);
			}
			return response.json();
		};
		let message = await attempt(argsField);
		if (message.type !== "server-response") {
			throw new Error(`unexpected response type: ${String(message.type)}`);
		}
		if (message.rpcId !== rpcId) {
			throw new Error("rpcId mismatch in server response");
		}
		if (!message.result.ok) {
			const error = message.result.error;
			// descriptor 自适应：解析 `missing "X"` 提示，换字段名重试一次并缓存
			if (error.code === "gateway/arguments-invalid") {
				const m = /missing "([A-Za-z_]+)"/.exec(error.message || "");
				if (m && m[1] !== argsField) {
					argsField = m[1];
					argsFieldCache.set(method, argsField);
					message = await attempt(argsField);
					if (message.rpcId !== rpcId) throw new Error("rpcId mismatch in server response (retry)");
				}
			}
		}
		if (!message.result.ok) {
			const error = message.result.error;
			const errorObject = new Error(`${error.code}: ${error.message} [method=${method}]`);
			errorObject.code = error.code;
			throw errorObject;
		}
		const value = message.result.value;
		return legacy && legacy.unwrap ? legacy.unwrap(value) : value;
	}
	/**
	 * 平铺参数请求（0.3 typert "扁平 descriptor" 型）：wire = {args: flatArgs}，
	 * 业务字段直接平铺在 args（如 goals/get 的 args.agentId）。与 request() 的
	 * 包裹型（args:{<field>:业务}）互为两种 descriptor 形态。
	 * @param {string} method - 斜杠端点（如 `goals/get`）。
	 * @param {object} flatArgs - 平铺业务参数。
	 */
	async requestFlat(method, flatArgs = {}) {
		const rpcId = mintRpcId();
		const response = await fetch(`${this.baseUrl}/api/${method}`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ type: "client-request", rpcId, method, payload: { args: flatArgs } })
		});
		if (!response.ok) {
			throw new Error(`HTTP ${response.status} from ${method}`);
		}
		const message = await response.json();
		if (message.type !== "server-response") {
			throw new Error(`unexpected response type: ${String(message.type)}`);
		}
		if (message.rpcId !== rpcId) {
			throw new Error("rpcId mismatch in server response");
		}
		if (!message.result.ok) {
			const error = message.result.error;
			const errorObject = new Error(`${error.code}: ${error.message}`);
			errorObject.code = error.code;
			throw errorObject;
		}
		return message.result.value;
	}

	/**
	 * 应答一个 server-request（approval/question requested 的可应答帧）。
	 * result 为 RpcResult：`{ ok: true, value }` 或 `{ ok: false, error }`。
	 * @returns {Promise<{accepted: boolean, reason?: string}>} 载体回执。
	 */
	async respond(rpcId, result) {
		const response = await fetch(`${this.baseUrl}/api/respond`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ type: "client-response", rpcId, result })
		});
		if (!response.ok) {
			throw new Error(`HTTP ${response.status} from respond`);
		}
		return response.json();
	}
}

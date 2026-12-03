import { TRPCError } from "@trpc/server";
import { z } from "zod";

import { AppCode, appError } from "../errors";

const GO_REQUEST_TIMEOUT_MS = 8000;
// 就绪检查要比巡检的超时短，失败时巡检能拿到 503 而不是自己超时
const GO_READY_TIMEOUT_MS = 3000;
const HTTP_NOT_FOUND = 404;
const HTTP_BAD_REQUEST = 400;
const HTTP_FORBIDDEN = 403;

/**
 * 用户真实 IP 的请求头。Go 网关前面的 AWS WAF 按它限流、查黑名单（ForwardedIPConfig），
 * 不带的话 WAF 看到的都是 Lambda 自己的内网地址。
 */
export const GO_CLIENT_IP_HEADER = "X-Client-IP";

const recordSchema = z.object({
	created_at: z.iso.datetime({ offset: true }),
	id: z.number().int().positive(),
	name: z.string(),
});

const goGatewayUnavailable = (message: string, cause?: unknown) =>
	new TRPCError({ cause, code: "BAD_GATEWAY", message });

export type GoRecord = z.infer<typeof recordSchema>;

interface GoGatewayClientOptions {
	baseUrl?: string;
	/** 发起这次请求的用户 IP，由 withClientIp 设置 */
	clientIp?: string;
	fetch?: typeof fetch;
	previewId?: string;
}

export interface GoGatewayClient {
	createRecord: (name: string) => Promise<GoRecord>;
	/** 就绪检查：Go 的 /ready 会同时检查它自己的数据库连接 */
	ready: () => Promise<void>;
	recordById: (id: number) => Promise<GoRecord>;
	/** 同样配置、但每个请求都带上用户 IP 的客户端；每个 tRPC 请求创建上下文时调用 */
	withClientIp: (clientIp: string | undefined) => GoGatewayClient;
}

export const createGoGatewayClient = (
	options: GoGatewayClientOptions = {}
): GoGatewayClient => {
	const { baseUrl, clientIp, fetch: fetchImpl = fetch, previewId } = options;
	const headers = {
		Accept: "application/json",
		"Content-Type": "application/json",
		// Route solely by this deployment's ID, regardless of the caller's headers.
		...(previewId ? { "X-Preview-Id": previewId } : {}),
		...(clientIp ? { [GO_CLIENT_IP_HEADER]: clientIp } : {}),
	};

	const send = async (
		path: string,
		init: RequestInit = {},
		timeoutMs = GO_REQUEST_TIMEOUT_MS
	) => {
		if (!baseUrl) {
			throw new TRPCError({
				code: "SERVICE_UNAVAILABLE",
				message: "尚未配置 Go 网关地址",
			});
		}

		try {
			return await fetchImpl(new URL(path, baseUrl), {
				...init,
				headers,
				redirect: "error",
				signal: AbortSignal.timeout(timeoutMs),
			});
		} catch (cause) {
			throw goGatewayUnavailable("Go 网关连接失败或超时", cause);
		}
	};

	const request = async (path: string, init: RequestInit = {}) => {
		const response = await send(path, init);

		if (response.status === HTTP_NOT_FOUND) {
			throw appError("NOT_FOUND", AppCode.RECORD_NOT_FOUND);
		}
		// Go 网关自己不返回 403，403 只会来自前面的 AWS WAF（命中攻击特征、限流或黑名单）
		if (response.status === HTTP_FORBIDDEN) {
			throw appError("FORBIDDEN", AppCode.REQUEST_BLOCKED);
		}
		if (response.status === HTTP_BAD_REQUEST) {
			throw new TRPCError({
				code: "BAD_REQUEST",
				message: "Go 网关拒绝了请求参数",
			});
		}
		if (!response.ok) {
			throw goGatewayUnavailable("Go 网关处理请求失败");
		}

		let body: unknown;
		try {
			body = await response.json();
		} catch (cause) {
			throw goGatewayUnavailable("Go 网关响应读取失败", cause);
		}

		const parsed = recordSchema.safeParse(body);
		if (!parsed.success) {
			throw goGatewayUnavailable("Go 网关响应格式异常", parsed.error);
		}
		return parsed.data;
	};

	return {
		createRecord: (name: string) =>
			request("/records", {
				body: JSON.stringify({ name }),
				method: "POST",
			}),
		ready: async () => {
			const response = await send("/ready", {}, GO_READY_TIMEOUT_MS);
			if (!response.ok) {
				throw goGatewayUnavailable(`Go 网关未就绪（HTTP ${response.status}）`);
			}
		},
		recordById: (id: number) => request(`/records/${id}`),
		withClientIp: (ip) => createGoGatewayClient({ ...options, clientIp: ip }),
	};
};

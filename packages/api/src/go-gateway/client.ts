import { TRPCError } from "@trpc/server";
import { z } from "zod";

import { AppCode, appError } from "../errors";

const GO_REQUEST_TIMEOUT_MS = 8000;
// 就绪检查要比巡检的超时短，失败时巡检能拿到 503 而不是自己超时
const GO_READY_TIMEOUT_MS = 3000;
const HTTP_NOT_FOUND = 404;
const HTTP_BAD_REQUEST = 400;

const recordSchema = z.object({
	created_at: z.iso.datetime({ offset: true }),
	id: z.number().int().positive(),
	name: z.string(),
});

const goGatewayUnavailable = (message: string, cause?: unknown) =>
	new TRPCError({ cause, code: "BAD_GATEWAY", message });

interface GoGatewayClientOptions {
	baseUrl?: string;
	fetch?: typeof fetch;
	previewId?: string;
}

export const createGoGatewayClient = ({
	baseUrl,
	fetch: fetchImpl = fetch,
	previewId,
}: GoGatewayClientOptions = {}) => {
	const headers = {
		Accept: "application/json",
		"Content-Type": "application/json",
		// Route solely by this deployment's ID, regardless of the caller's headers.
		...(previewId ? { "X-Preview-Id": previewId } : {}),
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
		/** 就绪检查：Go 的 /ready 会同时检查它自己的数据库连接 */
		ready: async () => {
			const response = await send("/ready", {}, GO_READY_TIMEOUT_MS);
			if (!response.ok) {
				throw goGatewayUnavailable(`Go 网关未就绪（HTTP ${response.status}）`);
			}
		},
		recordById: (id: number) => request(`/records/${id}`),
	};
};

export type GoGatewayClient = ReturnType<typeof createGoGatewayClient>;

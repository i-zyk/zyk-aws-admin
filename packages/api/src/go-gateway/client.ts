import { TRPCError } from "@trpc/server";
import { z } from "zod";

import { AppCode, appError } from "../errors";

const GO_REQUEST_TIMEOUT_MS = 8000;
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

	const request = async (path: string, init: RequestInit = {}) => {
		if (!baseUrl) {
			throw new TRPCError({
				code: "SERVICE_UNAVAILABLE",
				message: "尚未配置 Go 网关地址",
			});
		}

		let response: Response;
		try {
			response = await fetchImpl(new URL(path, baseUrl), {
				...init,
				headers,
				redirect: "error",
				signal: AbortSignal.timeout(GO_REQUEST_TIMEOUT_MS),
			});
		} catch (cause) {
			throw goGatewayUnavailable("Go 网关连接失败或超时", cause);
		}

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
		recordById: (id: number) => request(`/records/${id}`),
	};
};

export type GoGatewayClient = ReturnType<typeof createGoGatewayClient>;

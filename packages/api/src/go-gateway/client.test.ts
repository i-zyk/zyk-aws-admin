import { describe, expect, it, vi } from "vitest";

import { AppCode } from "../errors";
import { createGoGatewayClient, GO_CLIENT_IP_HEADER } from "./client";

const RECORD = {
	created_at: "2026-12-02T08:00:00Z",
	id: 1,
	name: "first",
};

const goGatewayReturning = (status: number, body: unknown = RECORD) => {
	const fetch = vi.fn(() =>
		Promise.resolve(new Response(JSON.stringify(body), { status }))
	);
	const client = createGoGatewayClient({
		baseUrl: "http://go.internal",
		fetch,
		previewId: "pr-7",
	});
	const headersOfCall = (index = 0) => {
		const [, init] = fetch.mock.calls[index] as unknown as [URL, RequestInit];
		return init.headers as Record<string, string>;
	};
	return { client, fetch, headersOfCall };
};

describe("Go 网关客户端：用户 IP", () => {
	it("withClientIp 之后每个请求都带上用户 IP，预览标识保留", async () => {
		const { client, headersOfCall } = goGatewayReturning(200);

		await client.withClientIp("203.0.113.7").recordById(1);

		expect(headersOfCall()).toMatchObject({
			[GO_CLIENT_IP_HEADER]: "203.0.113.7",
			"X-Preview-Id": "pr-7",
		});
	});

	it("没有用户 IP 时不带这个请求头", async () => {
		const { client, headersOfCall } = goGatewayReturning(200);

		await client.withClientIp(undefined).recordById(1);
		await client.recordById(1);

		expect(headersOfCall(0)).not.toHaveProperty(GO_CLIENT_IP_HEADER);
		expect(headersOfCall(1)).not.toHaveProperty(GO_CLIENT_IP_HEADER);
	});

	it("withClientIp 不改变原客户端", async () => {
		const { client, headersOfCall } = goGatewayReturning(200);

		client.withClientIp("203.0.113.7");
		await client.recordById(1);

		expect(headersOfCall()).not.toHaveProperty(GO_CLIENT_IP_HEADER);
	});
});

describe("Go 网关客户端：WAF 拦截", () => {
	it("403 转成 FORBIDDEN / REQUEST_BLOCKED，不当作网关故障", async () => {
		const { client } = goGatewayReturning(403, { message: "Forbidden" });

		await expect(client.createRecord("<script>")).rejects.toMatchObject({
			cause: { appCode: AppCode.REQUEST_BLOCKED },
			code: "FORBIDDEN",
		});
	});

	it("其他错误状态码仍然是网关故障", async () => {
		const { client } = goGatewayReturning(500, {});

		await expect(client.recordById(1)).rejects.toMatchObject({
			code: "BAD_GATEWAY",
		});
	});
});

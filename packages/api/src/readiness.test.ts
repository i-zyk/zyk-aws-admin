import { TRPCError } from "@trpc/server";
import type { Database } from "@zyk-aws-admin/db";
import { createTestDatabase } from "@zyk-aws-admin/db/testing";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";

import { createGoGatewayClient } from "./go-gateway/client";
import { checkReadiness } from "./readiness";

const db = createTestDatabase();

afterAll(async () => {
	await db.$disconnect();
});

afterEach(() => {
	vi.restoreAllMocks();
});

const SHORT_TIMEOUT_MS = 50;

const goGatewayReturning = (status: number) => {
	const fetch = vi.fn(() =>
		Promise.resolve(new Response(JSON.stringify({ status: "x" }), { status }))
	);
	return {
		fetch,
		goGateway: createGoGatewayClient({
			baseUrl: "http://go.internal",
			fetch,
			previewId: "pr-7",
		}),
	};
};

/** 断言就绪检查以 503 失败，且对外的错误信息不透露是哪一项失败 */
const expectNotReady = async (promise: Promise<unknown>) => {
	const error = await promise.catch((caught: unknown) => caught);
	expect(error).toBeInstanceOf(TRPCError);
	expect(error).toMatchObject({
		code: "SERVICE_UNAVAILABLE",
		message: "Service not ready",
	});
};

const silenceErrorLog = () =>
	vi.spyOn(console, "error").mockImplementation(() => undefined);

describe("checkReadiness", () => {
	it("数据库可用且未配置 Go 网关时就绪", async () => {
		await expect(checkReadiness({ db })).resolves.toEqual({ status: "ok" });
	});

	it("数据库和 Go 网关都可用时就绪，并带上预览标识请求 /ready", async () => {
		const { fetch, goGateway } = goGatewayReturning(200);

		await expect(checkReadiness({ db, goGateway })).resolves.toEqual({
			status: "ok",
		});

		expect(fetch).toHaveBeenCalledTimes(1);
		const [url, init] = fetch.mock.calls[0] as unknown as [URL, RequestInit];
		expect(String(url)).toBe("http://go.internal/ready");
		expect(init.headers).toMatchObject({ "X-Preview-Id": "pr-7" });
	});

	it("Go 网关返回 503 时不就绪，并在日志里写明 goGateway", async () => {
		const log = silenceErrorLog();
		const { goGateway } = goGatewayReturning(503);

		await expectNotReady(checkReadiness({ db, goGateway }));

		expect(log).toHaveBeenCalledWith("就绪检查失败", [
			expect.stringContaining("goGateway"),
		]);
	});

	it("Go 网关连不上时不就绪", async () => {
		silenceErrorLog();
		const goGateway = createGoGatewayClient({
			baseUrl: "http://go.internal",
			fetch: () => Promise.reject(new Error("ECONNREFUSED")),
		});

		await expectNotReady(checkReadiness({ db, goGateway }));
	});

	it("数据库查询失败时不就绪", async () => {
		const log = silenceErrorLog();
		const brokenDb = {
			$queryRaw: () => Promise.reject(new Error("connection refused")),
		} as unknown as Database;

		await expectNotReady(checkReadiness({ db: brokenDb }));

		expect(log).toHaveBeenCalledWith("就绪检查失败", [
			expect.stringContaining("database"),
		]);
	});

	it("数据库查询卡住超过超时时间时不就绪", async () => {
		silenceErrorLog();
		const hangingDb = {
			$queryRaw: () => new Promise(() => undefined),
		} as unknown as Database;

		await expectNotReady(checkReadiness({ db: hangingDb }, SHORT_TIMEOUT_MS));
	});
});

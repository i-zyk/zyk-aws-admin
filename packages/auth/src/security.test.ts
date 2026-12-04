import type { Database } from "@zyk-aws-admin/db";
import {
	connectionClosedError,
	createTestDatabase,
	resetTestDatabase,
} from "@zyk-aws-admin/db/testing";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

import { type AuthConfig, createAuth } from "./index";
import {
	CLIENT_IP_HEADER,
	clientIpFromHeaders,
	IP_BLOCK_SECONDS,
	isIpBlocked,
	LOGIN_FAILURE_BLOCK_THRESHOLD,
	LOGIN_FAILURE_WINDOW_SECONDS,
	recordLoginFailure,
	type SecurityEvent,
} from "./security";

const TEST_CONFIG: AuthConfig = {
	BETTER_AUTH_SECRET: "test-secret-for-vitest-only-0123456789abcdef",
	BETTER_AUTH_URL: "http://localhost:3000",
	CORS_ORIGIN: "http://localhost:3001",
};
const TEST_PASSWORD = "password-1234";
const HTTP_OK = 200;
const HTTP_UNAUTHORIZED = 401;
const MS_PER_SECOND = 1000;
const CONCURRENT_INSTANCES = 6;

const db = createTestDatabase();

beforeEach(async () => {
	await resetTestDatabase(db);
});

afterAll(async () => {
	await db.$disconnect();
});

let ipCounter = 0;
function nextIp(): string {
	ipCounter += 1;
	return `203.0.113.${ipCounter}`;
}

/** 依次记 count 次登录失败，返回每次的结果：计数按先后发生，不能并发 */
async function failRepeatedly(
	ip: string,
	count: number,
	now: Date
): Promise<(SecurityEvent | null)[]> {
	if (count <= 0) {
		return [];
	}
	const event = await recordLoginFailure(db, ip, now);
	return [event, ...(await failRepeatedly(ip, count - 1, now))];
}

describe("clientIpFromHeaders", () => {
	it("取 x-client-ip，支持 IPv4 和 IPv6", () => {
		expect(
			clientIpFromHeaders(new Headers({ [CLIENT_IP_HEADER]: "203.0.113.7" }))
		).toBe("203.0.113.7");
		expect(
			clientIpFromHeaders(new Headers({ [CLIENT_IP_HEADER]: " 2001:db8::1 " }))
		).toBe("2001:db8::1");
	});

	it("不是合法 IP 时为 undefined", () => {
		expect(
			clientIpFromHeaders(new Headers({ [CLIENT_IP_HEADER]: "not-an-ip" }))
		).toBeUndefined();
	});

	it("不退回 x-forwarded-for（那是 Cloudflare 的出口 IP）", () => {
		expect(
			clientIpFromHeaders(new Headers({ "x-forwarded-for": "198.51.100.1" }))
		).toBeUndefined();
	});
});

describe("recordLoginFailure", () => {
	it("第 20 次失败才拉黑，事件只发一次", async () => {
		const ip = nextIp();
		const now = new Date("2026-12-03T12:00:00Z");

		const events = await failRepeatedly(
			ip,
			LOGIN_FAILURE_BLOCK_THRESHOLD + 2,
			now
		);

		expect(events.filter(Boolean)).toHaveLength(1);
		expect(events[LOGIN_FAILURE_BLOCK_THRESHOLD - 1]).toEqual({
			blockedUntil: new Date(
				now.getTime() + IP_BLOCK_SECONDS * MS_PER_SECOND
			).toISOString(),
			failures: LOGIN_FAILURE_BLOCK_THRESHOLD,
			ip,
			reason: "login-failures",
			type: "ip-blocked",
		});
		expect(await isIpBlocked(db, ip, now)).toBe(true);
		expect(await isIpBlocked(db, nextIp(), now)).toBe(false);
	});

	it("到期后自动解封", async () => {
		const ip = nextIp();
		const now = new Date("2026-12-03T12:00:00Z");
		await failRepeatedly(ip, LOGIN_FAILURE_BLOCK_THRESHOLD, now);

		const justBefore = new Date(
			now.getTime() + IP_BLOCK_SECONDS * MS_PER_SECOND - 1
		);
		const atExpiry = new Date(now.getTime() + IP_BLOCK_SECONDS * MS_PER_SECOND);
		expect(await isIpBlocked(db, ip, justBefore)).toBe(true);
		expect(await isIpBlocked(db, ip, atExpiry)).toBe(false);
	});

	it("窗口过期后重新计数，不会拉黑", async () => {
		const ip = nextIp();
		const start = new Date("2026-12-03T12:00:00Z");
		await failRepeatedly(ip, LOGIN_FAILURE_BLOCK_THRESHOLD - 1, start);

		const nextWindow = new Date(
			start.getTime() + LOGIN_FAILURE_WINDOW_SECONDS * MS_PER_SECOND
		);
		const events = await failRepeatedly(ip, 1, nextWindow);

		expect(events).toEqual([null]);
		expect(await isIpBlocked(db, ip, nextWindow)).toBe(false);
	});

	it("多个实例并发失败时只拉黑一次", async () => {
		const ip = nextIp();
		const now = new Date("2026-12-03T12:00:00Z");
		// 每个实例自己的连接池，模拟多个 Lambda 实例同时写
		const instances = Array.from({ length: CONCURRENT_INSTANCES }, () =>
			createTestDatabase()
		);
		try {
			const attempts = Array.from(
				{ length: LOGIN_FAILURE_BLOCK_THRESHOLD + 10 },
				(_, index) =>
					recordLoginFailure(
						instances[index % CONCURRENT_INSTANCES] ?? db,
						ip,
						now
					)
			);
			const events = await Promise.all(attempts);

			expect(events.filter(Boolean)).toHaveLength(1);
		} finally {
			await Promise.all(instances.map((instance) => instance.$disconnect()));
		}
	});
});

describe("isIpBlocked 遇到已断开的连接", () => {
	const fakeDb = (findFirst: () => Promise<unknown>) =>
		({ blockedIp: { findFirst } }) as unknown as Database;

	it("重试一次，用新连接查出结果", async () => {
		const findFirst = vi
			.fn()
			.mockRejectedValueOnce(connectionClosedError())
			.mockResolvedValueOnce({ ip: "203.0.113.9" });

		expect(await isIpBlocked(fakeDb(findFirst), "203.0.113.9")).toBe(true);
		expect(findFirst).toHaveBeenCalledTimes(2);
	});

	it("其他错误不重试，直接抛出", async () => {
		const findFirst = vi.fn().mockRejectedValue(new Error("boom"));

		await expect(isIpBlocked(fakeDb(findFirst), "203.0.113.9")).rejects.toThrow(
			"boom"
		);
		expect(findFirst).toHaveBeenCalledTimes(1);
	});
});

describe("登录钩子", () => {
	const onSecurityEvent = vi.fn((_event: SecurityEvent) => Promise.resolve());
	const auth = createAuth(TEST_CONFIG, db, { onSecurityEvent });

	const post = (path: string, body: Record<string, unknown>, ip: string) =>
		auth.handler(
			new Request(`${TEST_CONFIG.BETTER_AUTH_URL}/api/auth${path}`, {
				body: JSON.stringify(body),
				headers: {
					"content-type": "application/json",
					origin: TEST_CONFIG.CORS_ORIGIN,
					[CLIENT_IP_HEADER]: ip,
				},
				method: "POST",
			})
		);

	const loginFailures = async (ip: string) =>
		(
			await db.securityCounter.findUnique({
				where: { kind_key: { key: ip, kind: "login-failure" } },
			})
		)?.count ?? 0;

	beforeEach(() => {
		onSecurityEvent.mockClear();
	});

	it("密码错误计一次失败，登录成功和不存在的路径不计", async () => {
		const ip = nextIp();
		const email = "hook-user@example.com";
		const signUp = await post(
			"/sign-up/email",
			{ email, name: "测试用户", password: TEST_PASSWORD },
			nextIp()
		);
		expect(signUp.status).toBe(HTTP_OK);

		const wrong = await post(
			"/sign-in/email",
			{ email, password: "wrong-password-1" },
			ip
		);
		expect(wrong.status).toBe(HTTP_UNAUTHORIZED);
		expect(await loginFailures(ip)).toBe(1);

		const right = await post(
			"/sign-in/email",
			{ email, password: TEST_PASSWORD },
			ip
		);
		expect(right.status).toBe(HTTP_OK);
		expect(await loginFailures(ip)).toBe(1);
		expect(onSecurityEvent).not.toHaveBeenCalled();
	});

	it("达到阈值的那次失败发出拉黑事件", async () => {
		const ip = nextIp();
		// 登录接口限流 60 秒 5 次，直接把计数预置到阈值前一次
		await db.securityCounter.create({
			data: {
				count: LOGIN_FAILURE_BLOCK_THRESHOLD - 1,
				key: ip,
				kind: "login-failure",
				windowStartMs: BigInt(Date.now()),
			},
		});

		const response = await post(
			"/sign-in/email",
			{ email: "nobody@example.com", password: "wrong-password-1" },
			ip
		);

		expect(response.status).toBe(HTTP_UNAUTHORIZED);
		expect(onSecurityEvent).toHaveBeenCalledTimes(1);
		expect(onSecurityEvent).toHaveBeenCalledWith(
			expect.objectContaining({ ip, type: "ip-blocked" })
		);
		expect(await isIpBlocked(db, ip)).toBe(true);
	});

	it("没有 x-client-ip 时不计数", async () => {
		const response = await auth.handler(
			new Request(`${TEST_CONFIG.BETTER_AUTH_URL}/api/auth/sign-in/email`, {
				body: JSON.stringify({
					email: "nobody@example.com",
					password: "wrong-password-1",
				}),
				headers: {
					"content-type": "application/json",
					origin: TEST_CONFIG.CORS_ORIGIN,
					"x-forwarded-for": "198.51.100.200",
				},
				method: "POST",
			})
		);

		expect(response.status).toBe(HTTP_UNAUTHORIZED);
		expect(await db.securityCounter.count()).toBe(0);
	});
});

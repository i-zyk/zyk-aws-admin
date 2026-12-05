import {
	createTestDatabase,
	resetTestDatabase,
} from "@zyk-aws-admin/db/testing";
import { afterAll, beforeEach, describe, expect, it } from "vitest";

import {
	AUTH_RATE_LIMIT_MAX_REQUESTS,
	type AuthConfig,
	createAuth,
} from "./index";
import { CLIENT_IP_HEADER } from "./security";

const TEST_CONFIG: AuthConfig = {
	BETTER_AUTH_SECRET: "test-secret-for-vitest-only-0123456789abcdef",
	BETTER_AUTH_URL: "http://localhost:3000",
	CORS_ORIGIN: "http://localhost:3001",
};
const TEST_PASSWORD = "password-1234";
const HTTP_OK = 200;
const HTTP_BAD_REQUEST = 400;
const HTTP_UNAUTHORIZED = 401;
const HTTP_TOO_MANY_REQUESTS = 429;
const USER_ALREADY_EXISTS_CODE_PATTERN = /^USER_ALREADY_EXISTS/;
const SESSION_TOKEN_COOKIE_PATTERN = /session_token=[^;]+/;
const DELETE_ACCOUNT_PATH = "/delete-account";

const db = createTestDatabase();
const auth = createAuth(TEST_CONFIG, db);

/**
 * 限流计数存在数据库（rateLimit 表），每个用例前会清空；
 * 每个用例仍用自己的 IP（通过 x-forwarded-for 传入），用例之间互不依赖清空的时机。
 */
let ipCounter = 0;
function nextIp(): string {
	ipCounter += 1;
	return `198.51.100.${ipCounter}`;
}

let emailCounter = 0;
function nextEmail(): string {
	emailCounter += 1;
	return `user-${emailCounter}@example.com`;
}

interface RequestOptions {
	body?: Record<string, unknown>;
	/** Worker 写入的真实客户端 IP（CLIENT_IP_HEADER），不传时只带 x-forwarded-for */
	clientIp?: string;
	cookie?: string;
	ip: string;
}

function postAuth(
	path: string,
	{ body = {}, clientIp, cookie, ip }: RequestOptions
): Promise<Response> {
	const headers = new Headers({
		"content-type": "application/json",
		origin: TEST_CONFIG.CORS_ORIGIN,
		"x-forwarded-for": ip,
	});
	if (clientIp) {
		headers.set(CLIENT_IP_HEADER, clientIp);
	}
	if (cookie) {
		headers.set("cookie", cookie);
	}
	return auth.handler(
		new Request(`${TEST_CONFIG.BETTER_AUTH_URL}/api/auth${path}`, {
			body: JSON.stringify(body),
			headers,
			method: "POST",
		})
	);
}

function signUp(ip: string, email: string = nextEmail()): Promise<Response> {
	return postAuth("/sign-up/email", {
		body: { email, name: "测试用户", password: TEST_PASSWORD },
		ip,
	});
}

function signIn(ip: string, email: string): Promise<Response> {
	return postAuth("/sign-in/email", {
		body: { email, password: TEST_PASSWORD },
		ip,
	});
}

/** 把响应的 Set-Cookie 转成后续请求的 Cookie 请求头 */
function toCookieHeader(response: Response): string {
	return response.headers
		.getSetCookie()
		.map((cookie) => cookie.split(";")[0])
		.join("; ");
}

function getSession(cookie: string) {
	return auth.api.getSession({ headers: new Headers({ cookie }) });
}

/** 逐个发送 count 次请求并返回各自的状态码：限流按请求先后计数，不能并发 */
async function sendSequentially(
	send: () => Promise<Response>,
	count: number
): Promise<number[]> {
	if (count <= 0) {
		return [];
	}
	const { status } = await send();
	return [status, ...(await sendSequentially(send, count - 1))];
}

beforeEach(async () => {
	await resetTestDatabase(db);
});

afterAll(async () => {
	await db.$disconnect();
});

describe("注册", () => {
	it("注册成功返回会话 Cookie，即自动登录", async () => {
		const email = nextEmail();
		const response = await signUp(nextIp(), email);

		expect(response.status).toBe(HTTP_OK);
		const cookie = toCookieHeader(response);
		expect(cookie).toMatch(SESSION_TOKEN_COOKIE_PATTERN);

		const session = await getSession(cookie);
		expect(session?.user.email).toBe(email);
	});

	it("同一邮箱再次注册返回 USER_ALREADY_EXISTS 类错误码", async () => {
		const ip = nextIp();
		const email = nextEmail();
		await signUp(ip, email);

		const response = await signUp(ip, email);

		expect(response.status).not.toBe(HTTP_OK);
		const body = (await response.json()) as { code?: string };
		expect(body.code).toMatch(USER_ALREADY_EXISTS_CODE_PATTERN);
	});
});

describe("注销账号", () => {
	it("未登录无法注销账号", async () => {
		const response = await postAuth(DELETE_ACCOUNT_PATH, {
			body: { password: TEST_PASSWORD, userId: "untrusted-id" },
			ip: nextIp(),
		});
		expect(response.status).toBe(HTTP_UNAUTHORIZED);
	});

	it.each([{}, { password: "" }, { password: "wrong-password" }])(
		"拒绝缺少密码或密码不匹配的请求（%j）",
		async (body) => {
			const ip = nextIp();
			const cookie = toCookieHeader(await signUp(ip));
			const session = await getSession(cookie);
			const response = await postAuth(DELETE_ACCOUNT_PATH, {
				body: { ...body, userId: session?.user.id },
				cookie,
				ip,
			});
			expect(response.status).toBe(HTTP_BAD_REQUEST);
			await expect(getSession(cookie)).resolves.toMatchObject({ user: {} });
		}
	);

	it("删除当前账号、所有会话和个人名单", async () => {
		const ip = nextIp();
		const email = nextEmail();
		const cookie = toCookieHeader(await signUp(ip, email));
		const otherDeviceCookie = toCookieHeader(await signIn(ip, email));
		const otherEmail = nextEmail();
		const otherCookie = toCookieHeader(await signUp(ip, otherEmail));
		const user = await db.user.findUniqueOrThrow({ where: { email } });
		const otherUser = await db.user.findUniqueOrThrow({
			where: { email: otherEmail },
		});
		const githubUser = await db.githubUser.create({
			data: {
				avatarUrl: "https://example.com/avatar.png",
				createdById: user.id,
				githubCreatedAt: new Date(),
				githubId: 1,
				githubUpdatedAt: new Date(),
				htmlUrl: "https://github.com/example",
				login: "example",
				remark: "共享备注",
				syncedAt: new Date(),
				tags: ["共享标签"],
			},
		});

		const crossAccount = await postAuth(DELETE_ACCOUNT_PATH, {
			body: { password: TEST_PASSWORD, userId: otherUser.id },
			cookie,
			ip,
		});
		expect(crossAccount.status).toBe(409);

		const response = await postAuth(DELETE_ACCOUNT_PATH, {
			body: { password: TEST_PASSWORD, userId: user.id },
			cookie,
			ip,
		});

		expect(response.status).toBe(HTTP_OK);
		expect(response.headers.get("set-cookie")).toContain("Max-Age=0");
		await expect(db.user.findUnique({ where: { email } })).resolves.toBeNull();
		await expect(
			db.account.count({ where: { userId: user.id } })
		).resolves.toBe(0);
		await expect(
			db.session.count({ where: { userId: user.id } })
		).resolves.toBe(0);
		await expect(getSession(cookie)).resolves.toBeNull();
		await expect(getSession(otherDeviceCookie)).resolves.toBeNull();
		await expect(getSession(otherCookie)).resolves.toMatchObject({
			user: { id: otherUser.id },
		});
		await expect(
			db.githubUser.findUnique({ where: { id: githubUser.id } })
		).resolves.toBeNull();
	});
});

describe("联系请求", () => {
	it("无需登录即可提交联系请求，响应只返回编号", async () => {
		const body = {
			email: "support-test@example.com",
			message: "这是用于验证联系页面的测试留言。",
		};
		const response = await postAuth("/support-request", { body, ip: nextIp() });
		expect(response.status).toBe(HTTP_OK);
		const saved = await db.supportRequest.findFirstOrThrow();
		await expect(response.json()).resolves.toEqual({ id: saved.id });
		expect(saved).toMatchObject(body);
	});

	it("拒绝无效邮箱与过短留言", async () => {
		const response = await postAuth("/support-request", {
			body: { email: "invalid", message: "短" },
			ip: nextIp(),
		});
		expect(response.status).toBe(HTTP_BAD_REQUEST);
		await expect(db.supportRequest.count()).resolves.toBe(0);
	});
});

describe("限流", () => {
	it("同一 IP 连续注册 5 次都不是 429，第 6 次是 429", async () => {
		const ip = nextIp();

		const statuses = await sendSequentially(
			() => signUp(ip),
			AUTH_RATE_LIMIT_MAX_REQUESTS
		);
		expect(statuses).not.toContain(HTTP_TOO_MANY_REQUESTS);

		const limited = await signUp(ip);
		expect(limited.status).toBe(HTTP_TOO_MANY_REQUESTS);
		expect(limited.headers.get("X-Retry-After")).not.toBeNull();
	});

	it("同一 IP 连续登录 5 次都不是 429，第 6 次是 429", async () => {
		const email = nextEmail();
		await signUp(nextIp(), email);
		const ip = nextIp();

		const statuses = await sendSequentially(
			() => signIn(ip, email),
			AUTH_RATE_LIMIT_MAX_REQUESTS
		);
		expect(statuses).not.toContain(HTTP_TOO_MANY_REQUESTS);

		const limited = await signIn(ip, email);
		expect(limited.status).toBe(HTTP_TOO_MANY_REQUESTS);
	});

	it("注册和登录分开计数", async () => {
		const ip = nextIp();
		const email = nextEmail();
		await sendSequentially(() => signUp(ip), AUTH_RATE_LIMIT_MAX_REQUESTS);
		expect((await signUp(ip)).status).toBe(HTTP_TOO_MANY_REQUESTS);

		// 注册已被限流，同一 IP 的登录不受影响
		await signUp(nextIp(), email);
		const statuses = await sendSequentially(
			() => signIn(ip, email),
			AUTH_RATE_LIMIT_MAX_REQUESTS
		);
		expect(statuses).not.toContain(HTTP_TOO_MANY_REQUESTS);
		expect((await signIn(ip, email)).status).toBe(HTTP_TOO_MANY_REQUESTS);
	});

	it("换一个 x-forwarded-for 的 IP 不受影响", async () => {
		const limitedIp = nextIp();
		await sendSequentially(
			() => signUp(limitedIp),
			AUTH_RATE_LIMIT_MAX_REQUESTS
		);
		expect((await signUp(limitedIp)).status).toBe(HTTP_TOO_MANY_REQUESTS);

		const otherIpResponse = await signUp(nextIp());
		expect(otherIpResponse.status).toBe(HTTP_OK);
	});

	it("带 x-client-ip 时按它计数，x-forwarded-for 变化不影响", async () => {
		// 生产环境经 Worker 和 API Gateway 转发：x-forwarded-for 是 Cloudflare 出口 IP（每次可能不同），
		// x-client-ip 才是用户的真实 IP
		const clientIp = nextIp();
		const signUpVia = (proxyIp: string) =>
			postAuth("/sign-up/email", {
				body: { email: nextEmail(), name: "测试用户", password: TEST_PASSWORD },
				clientIp,
				ip: proxyIp,
			});

		const statuses = await sendSequentially(
			() => signUpVia(nextIp()),
			AUTH_RATE_LIMIT_MAX_REQUESTS
		);
		expect(statuses).not.toContain(HTTP_TOO_MANY_REQUESTS);

		const limited = await signUpVia(nextIp());
		expect(limited.status).toBe(HTTP_TOO_MANY_REQUESTS);
	});

	it("不同的 x-client-ip 分开计数，即使 x-forwarded-for 相同", async () => {
		const sharedProxyIp = nextIp();
		const limitedClientIp = nextIp();
		const signUpAs = (clientIp: string) =>
			postAuth("/sign-up/email", {
				body: { email: nextEmail(), name: "测试用户", password: TEST_PASSWORD },
				clientIp,
				ip: sharedProxyIp,
			});

		await sendSequentially(
			() => signUpAs(limitedClientIp),
			AUTH_RATE_LIMIT_MAX_REQUESTS
		);
		expect((await signUpAs(limitedClientIp)).status).toBe(
			HTTP_TOO_MANY_REQUESTS
		);

		expect((await signUpAs(nextIp())).status).toBe(HTTP_OK);
	});
});

describe("退出登录", () => {
	it("退出登录后用原 Cookie 调 getSession 得到 null", async () => {
		const ip = nextIp();
		const cookie = toCookieHeader(await signUp(ip));
		expect(await getSession(cookie)).not.toBeNull();

		const response = await postAuth("/sign-out", { cookie, ip });

		expect(response.status).toBe(HTTP_OK);
		expect(await getSession(cookie)).toBeNull();
	});
});

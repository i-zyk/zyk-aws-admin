import { expo } from "@better-auth/expo";
import type { Database } from "@zyk-aws-admin/db";
import { betterAuth } from "better-auth";
import { prismaAdapter } from "better-auth/adapters/prisma";
import { createAuthMiddleware, isAPIError } from "better-auth/api";

import { accountDeletion, DELETE_ACCOUNT_PATH } from "./account-deletion";
import {
	CLIENT_IP_HEADER,
	clientIpFromHeaders,
	recordLoginFailure,
	type SecurityEventHandler,
} from "./security";
import { SUPPORT_REQUEST_PATH, supportRequest } from "./support-request";

export interface AuthConfig {
	BETTER_AUTH_SECRET: string;
	BETTER_AUTH_URL: string;
	CORS_ORIGIN: string;
}

/** 账号相关操作的限流窗口（秒） */
export const AUTH_RATE_LIMIT_WINDOW_SECONDS = 60;
/** 每种账号操作在同一窗口内允许同一 IP 请求的次数 */
export const AUTH_RATE_LIMIT_MAX_REQUESTS = 5;
export interface CreateAuthOptions {
	desktopOrigins?: readonly string[];
	/** 安全事件（IP 被拉黑）的处理，生产环境发到 EventBridge；不传时只记日志 */
	onSecurityEvent?: SecurityEventHandler;
}

const SIGN_IN_EMAIL_PATH = "/sign-in/email";

export function createAuth(
	env: AuthConfig,
	database: Database,
	{ desktopOrigins = [], onSecurityEvent }: CreateAuthOptions = {}
) {
	/** 登录失败（邮箱或密码错误）计数，达到阈值时拉黑 IP 并发出事件；出错只记日志，不影响登录响应 */
	const countLoginFailure = async (headers: Headers | undefined) => {
		const ip = headers ? clientIpFromHeaders(headers) : undefined;
		if (!ip) {
			return;
		}
		try {
			const event = await recordLoginFailure(database, ip);
			if (event) {
				console.warn("IP 登录失败次数过多，已拉黑", {
					blockedUntil: event.blockedUntil,
					failures: event.failures,
				});
				await onSecurityEvent?.(event);
			}
		} catch (error) {
			console.error("登录失败计数或拉黑出错", error);
		}
	};

	return betterAuth({
		advanced: {
			// 页面和接口同一个域名（Worker 统一入口），Cookie 是第一方的，用 lax 即可
			defaultCookieAttributes: {
				httpOnly: true,
				sameSite: "lax",
				secure: true,
			},
			ipAddress: {
				ipAddressHeaders: [CLIENT_IP_HEADER, "x-forwarded-for"],
			},
		},
		baseURL: env.BETTER_AUTH_URL,
		database: prismaAdapter(database, {
			provider: "postgresql",
		}),
		emailAndPassword: { enabled: true },
		hooks: {
			after: createAuthMiddleware(async (ctx) => {
				const { returned } = ctx.context;
				if (
					ctx.path === SIGN_IN_EMAIL_PATH &&
					isAPIError(returned) &&
					returned.status === "UNAUTHORIZED"
				) {
					await countLoginFailure(ctx.headers);
				}
			}),
		},
		plugins: [expo(), accountDeletion(database), supportRequest(database)],
		// 开发环境也开启限流（默认只在生产开启）；注册、登录、注销各自按 IP 计数。
		// 计数存数据库：Lambda 多个实例、实例重启之间都共享同一份计数
		rateLimit: {
			customRules: {
				[DELETE_ACCOUNT_PATH]: {
					max: AUTH_RATE_LIMIT_MAX_REQUESTS,
					window: AUTH_RATE_LIMIT_WINDOW_SECONDS,
				},
				[SUPPORT_REQUEST_PATH]: {
					max: 3,
					window: AUTH_RATE_LIMIT_WINDOW_SECONDS,
				},
				"/sign-in/email": {
					max: AUTH_RATE_LIMIT_MAX_REQUESTS,
					window: AUTH_RATE_LIMIT_WINDOW_SECONDS,
				},
				"/sign-up/email": {
					max: AUTH_RATE_LIMIT_MAX_REQUESTS,
					window: AUTH_RATE_LIMIT_WINDOW_SECONDS,
				},
			},
			enabled: true,
			storage: "database",
		},
		secret: env.BETTER_AUTH_SECRET,
		trustedOrigins: [
			env.CORS_ORIGIN,
			...desktopOrigins,
			"zyk-aws-admin://",
			"exp://",
			"http://localhost:8081",
		],
	});
}

export type Session = ReturnType<typeof createAuth>["$Infer"]["Session"];

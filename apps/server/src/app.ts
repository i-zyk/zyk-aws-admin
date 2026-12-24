import { trpcServer } from "@hono/trpc-server";
import { appRouter } from "@zyk-aws-admin/api/routers/index";
import { clientIpFromHeaders, isIpBlocked } from "@zyk-aws-admin/auth/security";
import { Hono, type MiddlewareHandler } from "hono";
import { cors } from "hono/cors";
import { logger } from "hono/logger";

import { createContext } from "./context";
import type { Services } from "./create-services";

export interface AppOptions {
	/** 允许跨域访问的前端地址；生产环境页面和接口同域名，CORS 实际用不到，保留给本地开发 */
	corsOrigin: string;
}

const HTTP_FORBIDDEN = 403;

/**
 * 业务黑名单（packages/auth/src/security.ts）：被拉黑的 IP 访问登录和接口一律 403。
 * 查询出错时放行并记日志：数据库故障时这里拦不拦都一样，交给后面的处理返回真实错误（就绪检查能报出 503）。
 */
function blockedIpGuard(services: Services): MiddlewareHandler {
	return async (c, next) => {
		const ip = clientIpFromHeaders(c.req.raw.headers);
		if (ip) {
			try {
				if (await isIpBlocked(services.db, ip)) {
					return c.json({ message: "IP_BLOCKED" }, HTTP_FORBIDDEN);
				}
			} catch (error) {
				console.error("黑名单查询失败，放行", error);
			}
		}
		await next();
	};
}

/** 创建 Hono 应用：本地 Node 服务（index.ts）和 Lambda（lambda.ts）共用 */
export function createApp(services: Services, { corsOrigin }: AppOptions) {
	const app = new Hono();

	app.use(logger());
	app.use(
		"/*",
		cors({
			allowHeaders: ["Content-Type", "Authorization"],
			allowMethods: ["GET", "POST", "OPTIONS"],
			credentials: true,
			origin: corsOrigin,
		})
	);

	const guard = blockedIpGuard(services);
	app.use("/api/auth/*", guard);
	app.use("/trpc/*", guard);

	app.on(["POST", "GET"], "/api/auth/*", (c) =>
		services.auth.handler(c.req.raw)
	);

	app.use(
		"/trpc/*",
		trpcServer({
			createContext: (_opts, context) =>
				createContext({ context, corsOrigin, services }),
			endpoint: "/trpc",
			responseMeta: ({ paths }) => ({
				headers: paths?.some((path) => path.startsWith("ops."))
					? new Headers({ "Cache-Control": "private, no-store" })
					: undefined,
			}),
			router: appRouter,
		})
	);

	app.get("/", (c) => c.text("OK"));

	return app;
}

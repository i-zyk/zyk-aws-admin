import type { Context as ApiContext } from "@zyk-aws-admin/api/context";
import { clientIpFromHeaders } from "@zyk-aws-admin/auth/security";
import type { Context as HonoContext } from "hono";

import type { Services } from "./create-services";

export interface CreateContextOptions {
	context: HonoContext;
	corsOrigin: string;
	services: Services;
}

export async function createContext({
	context,
	corsOrigin,
	services: { auth, db, enqueueGithubSync, github, goGateway, ops },
}: CreateContextOptions): Promise<ApiContext> {
	const { headers } = context.req.raw;
	const session = await auth.api.getSession({ headers });
	return {
		db,
		enqueueGithubSync,
		github,
		// 带上用户 IP，Go 网关前面的 AWS WAF 才能按用户限流、查黑名单。
		// Worker 写入的 x-client-ip 客户端伪造不了（API Gateway 只接受 Worker 签名的请求），不是合法 IP 时不转发
		goGateway: goGateway.withClientIp(clientIpFromHeaders(headers)),
		ops,
		opsTrustedOrigin: headers.get("origin") === new URL(corsOrigin).origin,
		session,
	};
}

export type Context = Awaited<ReturnType<typeof createContext>>;

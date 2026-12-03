import { isIP } from "node:net";

import type { Context as ApiContext } from "@zyk-aws-admin/api/context";
import { CLIENT_IP_HEADER } from "@zyk-aws-admin/auth";
import type { Context as HonoContext } from "hono";

import type { Services } from "./create-services";

export interface CreateContextOptions {
	context: HonoContext;
	services: Services;
}

/**
 * Worker 写入的用户真实 IP（取自 CF-Connecting-IP，客户端伪造不了：API Gateway 只接受 Worker 签名的请求）。
 * 不是合法 IP 时不转发，免得把任意字符串塞进发给 Go 网关的请求头。
 */
const clientIpOf = (headers: Headers): string | undefined => {
	const value = headers.get(CLIENT_IP_HEADER)?.trim();
	return value && isIP(value) !== 0 ? value : undefined;
};

export async function createContext({
	context,
	services: { auth, db, github, goGateway },
}: CreateContextOptions): Promise<ApiContext> {
	const { headers } = context.req.raw;
	const session = await auth.api.getSession({ headers });
	return {
		db,
		github,
		// 带上用户 IP，Go 网关前面的 AWS WAF 才能按用户限流、查黑名单
		goGateway: goGateway.withClientIp(clientIpOf(headers)),
		session,
	};
}

export type Context = Awaited<ReturnType<typeof createContext>>;

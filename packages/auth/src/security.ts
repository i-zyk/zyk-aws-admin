/**
 * 业务黑名单（架构图 04「巡检与安全」）：同一 IP 登录失败太多次就拉黑一段时间。
 *
 * - 登录失败在 index.ts 的后置钩子里计数（recordLoginFailure），达到阈值时写入 blocked_ip 表，
 *   并通过 onSecurityEvent 发出「IP 已拉黑」事件（apps/server 把它发到 EventBridge，
 *   黑名单 Lambda 再同步到 AWS WAF 的 IP 集合、发告警邮件、到期解封）。
 * - 被拉黑的 IP 访问 /trpc 和 /api/auth 一律 403（apps/server/src/app.ts 用 isIpBlocked 检查）。
 *
 * 计数用一条 INSERT … ON CONFLICT DO UPDATE … RETURNING 原子完成：多个 Lambda 实例并发失败，
 * 每次都拿到不同的计数，「正好达到阈值」只会出现一次，事件也只发一次。
 */
import { isIP } from "node:net";

import { type Database, isConnectionClosedError } from "@zyk-aws-admin/db";

/** 登录失败的计数窗口（秒） */
export const LOGIN_FAILURE_WINDOW_SECONDS = 15 * 60;
/**
 * 窗口内同一 IP 登录失败达到这个次数就拉黑。
 * 登录接口本身限流 60 秒 5 次，最快也要 4 分钟左右才能失败 20 次，正常用户输错几次密码碰不到。
 */
export const LOGIN_FAILURE_BLOCK_THRESHOLD = 20;
/** 拉黑时长（秒） */
export const IP_BLOCK_SECONDS = 60 * 60;

const LOGIN_FAILURE_KIND = "login-failure";
const MS_PER_SECOND = 1000;
/** 过期计数保留一天再清理，方便排查 */
const COUNTER_RETENTION_MS = 24 * 60 * 60 * MS_PER_SECOND;

/**
 * 生产环境由 Cloudflare Worker 写入的真实客户端 IP（取自 CF-Connecting-IP，会覆盖客户端自带的同名请求头）。
 * 经过 Worker 和 API Gateway 后，x-forwarded-for 只剩 Cloudflare 的出口 IP，不能用来区分用户。
 * Better Auth 的限流没有这个请求头时（本地开发、测试）退回 x-forwarded-for。
 */
export const CLIENT_IP_HEADER = "x-client-ip";

/**
 * 用户的客户端 IP，只认 x-client-ip；没有或不是合法 IP 时为 undefined。
 * 不退回 x-forwarded-for：那是 Cloudflare 的出口 IP，按它拉黑会误伤大量用户。
 */
export function clientIpFromHeaders(headers: Headers): string | undefined {
	const ip = headers.get(CLIENT_IP_HEADER)?.trim();
	return ip && isIP(ip) !== 0 ? ip : undefined;
}

export interface IpBlockedEvent {
	/** 拉黑到什么时候（ISO 时间） */
	blockedUntil: string;
	/** 窗口内的登录失败次数 */
	failures: number;
	ip: string;
	reason: "login-failures";
	type: "ip-blocked";
}

export type SecurityEvent = IpBlockedEvent;

/** 收到安全事件后的处理（发到 EventBridge 等）；失败只记日志，不影响请求本身 */
export type SecurityEventHandler = (event: SecurityEvent) => Promise<void>;

/** 固定窗口原子计数，返回本次之后的计数；窗口过期时从 1 重新开始 */
async function bumpCounter(
	db: Database,
	kind: string,
	key: string,
	windowSeconds: number,
	nowMs: number
): Promise<number> {
	const expiredBeforeMs = nowMs - windowSeconds * MS_PER_SECOND;
	const rows = await db.$queryRaw<{ count: number }[]>`
		INSERT INTO "security_counter" ("kind", "key", "windowStartMs", "count")
		VALUES (${kind}, ${key}, ${nowMs}, 1)
		ON CONFLICT ("kind", "key") DO UPDATE SET
			"count" = CASE
				WHEN "security_counter"."windowStartMs" <= ${expiredBeforeMs} THEN 1
				ELSE "security_counter"."count" + 1
			END,
			"windowStartMs" = CASE
				WHEN "security_counter"."windowStartMs" <= ${expiredBeforeMs} THEN ${nowMs}
				ELSE "security_counter"."windowStartMs"
			END
		RETURNING "count"`;
	const count = rows[0]?.count;
	if (count === undefined) {
		throw new Error("安全计数没有返回结果");
	}
	if (count === 1) {
		// 新窗口才顺手清理一次过期计数，表一直很小
		await db.securityCounter.deleteMany({
			where: { windowStartMs: { lt: nowMs - COUNTER_RETENTION_MS } },
		});
	}
	return count;
}

/**
 * 记一次登录失败；正好达到阈值时拉黑这个 IP，并返回要发出的事件（只返回一次）。
 */
export async function recordLoginFailure(
	db: Database,
	ip: string,
	now: Date = new Date()
): Promise<IpBlockedEvent | null> {
	const failures = await bumpCounter(
		db,
		LOGIN_FAILURE_KIND,
		ip,
		LOGIN_FAILURE_WINDOW_SECONDS,
		now.getTime()
	);
	if (failures !== LOGIN_FAILURE_BLOCK_THRESHOLD) {
		return null;
	}
	const blockedUntil = new Date(
		now.getTime() + IP_BLOCK_SECONDS * MS_PER_SECOND
	);
	const reason = "login-failures";
	await db.blockedIp.upsert({
		create: { blockedUntil, ip, reason },
		update: { blockedUntil, reason },
		where: { ip },
	});
	return {
		blockedUntil: blockedUntil.toISOString(),
		failures,
		ip,
		reason,
		type: "ip-blocked",
	};
}

/**
 * 这个 IP 现在是否在黑名单里。
 *
 * 它是每个请求的第一个数据库查询（apps/server 的中间件），Lambda 实例刚被唤醒时，
 * 连接池里的连接可能已被数据库断开（idle_session_timeout）。遇到这种情况重试一次：
 * 失败的连接已被连接池丢掉，重试用新连接；只读查询，重试安全。
 */
export async function isIpBlocked(
	db: Database,
	ip: string,
	now: Date = new Date()
): Promise<boolean> {
	const query = () =>
		db.blockedIp.findFirst({
			select: { ip: true },
			where: { blockedUntil: { gt: now }, ip },
		});
	let blocked: Awaited<ReturnType<typeof query>>;
	try {
		blocked = await query();
	} catch (error) {
		if (!isConnectionClosedError(error)) {
			throw error;
		}
		blocked = await query();
	}
	return blocked !== null;
}

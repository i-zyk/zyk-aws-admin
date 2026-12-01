import { TRPCError } from "@trpc/server";

import type { Context } from "./context";

/** 单项检查的超时；要比巡检（Synthetics）的请求超时短，失败时巡检拿到的是 503 而不是超时 */
export const READINESS_TIMEOUT_MS = 3000;

const withTimeout = <T>(promise: PromiseLike<T>, ms: number): Promise<T> => {
	let timer: ReturnType<typeof setTimeout> | undefined;
	const timeout = new Promise<never>((_, reject) => {
		timer = setTimeout(() => reject(new Error(`超过 ${ms}ms 未响应`)), ms);
	});
	return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
};

/**
 * 就绪检查：数据库能执行查询，且配置了 Go 网关时它的 /ready 通过。
 * 接口是公开的，所以失败时只回 503，不说明是哪一项失败；具体原因写进日志。
 */
export const checkReadiness = async (
	{ db, goGateway }: Pick<Context, "db" | "goGateway">,
	timeoutMs = READINESS_TIMEOUT_MS
) => {
	const checks: [name: string, run: () => PromiseLike<unknown>][] = [
		["database", () => db.$queryRaw`SELECT 1`],
	];
	if (goGateway) {
		checks.push(["goGateway", () => goGateway.ready()]);
	}

	const results = await Promise.allSettled(
		checks.map(([, run]) => withTimeout(run(), timeoutMs))
	);
	const failures = checks.flatMap(([name], index) => {
		const result = results[index];
		return result?.status === "rejected"
			? [`${name}: ${String(result.reason)}`]
			: [];
	});

	if (failures.length > 0) {
		console.error("就绪检查失败", failures);
		throw new TRPCError({
			code: "SERVICE_UNAVAILABLE",
			message: "Service not ready",
		});
	}
	return { status: "ok" as const };
};

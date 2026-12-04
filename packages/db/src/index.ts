import { PrismaPg } from "@prisma/adapter-pg";

import { Prisma, PrismaClient } from "../prisma/generated/client";
import type { DatabaseConfig } from "./config";

/** github_user 表的记录类型，供 api 的 mapper 使用 */
export type { GithubUser } from "../prisma/generated/client";

export interface PrismaClientOptions {
	/**
	 * 连接空闲超过这么多秒，由数据库主动断开（会话级 idle_session_timeout，只影响本客户端的连接）。
	 * Lambda 实例被冻结时连接池里的连接还占着数据库的名额，实例回收前一直不释放；
	 * 并发一高，冻结的实例能把数据库连接占满（压测记录见 infra/loadtest/README.md）。
	 * 断开后实例再被唤醒，第一个查询可能拿到已断开的连接而失败，见 isConnectionClosedError。
	 */
	idleSessionTimeoutSeconds?: number;
	/**
	 * 连接池最多保持的连接数，不传时用 pg 的默认值（10）。
	 * Lambda 每个实例各有一个连接池，并发高时连接数是「实例数 × 上限」，要设小。
	 */
	maxConnections?: number;
}

const MS_PER_SECOND = 1000;

export function createPrismaClient(
	env: DatabaseConfig,
	{ maxConnections, idleSessionTimeoutSeconds }: PrismaClientOptions = {}
) {
	const adapter = new PrismaPg({
		connectionString: env.DATABASE_URL,
		max: maxConnections,
		// 建连接时带上会话参数，等同于每个连接执行 SET idle_session_timeout
		...(idleSessionTimeoutSeconds
			? {
					options: `-c idle_session_timeout=${idleSessionTimeoutSeconds * MS_PER_SECOND}`,
				}
			: {}),
	});
	return new PrismaClient({ adapter });
}

export type Database = ReturnType<typeof createPrismaClient>;

interface ConnectionClosedMeta {
	driverAdapterError?: { cause?: { kind?: unknown } };
}

/**
 * 查询失败是因为连接已经被数据库断开（driver adapter 报 ConnectionClosed）。
 * 连接池会丢掉这个连接，同一个查询再执行一次就会用新连接。
 * 只有确定重试安全的查询（只读）才应该据此重试。
 */
export function isConnectionClosedError(error: unknown): boolean {
	if (!(error instanceof Prisma.PrismaClientKnownRequestError)) {
		return false;
	}
	const meta = error.meta as ConnectionClosedMeta | undefined;
	return meta?.driverAdapterError?.cause?.kind === "ConnectionClosed";
}

const UNIQUE_CONSTRAINT_ERROR_CODE = "P2002";

interface UniqueConstraintMeta {
	driverAdapterError?: {
		cause?: { constraint?: { fields?: unknown; index?: unknown } };
	};
	target?: unknown;
}

/**
 * 判断 P2002 的冲突约束是否涉及 field。不同引擎给出的信息不同：
 * 经典引擎放在 meta.target（字段数组或约束名）；driver adapter（@prisma/adapter-pg）
 * 放在 meta.driverAdapterError.cause.constraint，PostgreSQL 只给出索引名，
 * 形如 `github_user_githubId_key`。拿不到任何约束信息时无法排除，返回 true。
 */
function conflictMayInvolveField(
	meta: UniqueConstraintMeta | undefined,
	field: string
): boolean {
	const constraint = meta?.driverAdapterError?.cause?.constraint;
	const fields = [meta?.target, constraint?.fields].flatMap((value) =>
		Array.isArray(value) ? value.map(String) : []
	);
	const names = [meta?.target, constraint?.index].filter(
		(value): value is string => typeof value === "string"
	);
	if (fields.length === 0 && names.length === 0) {
		return true;
	}
	return (
		fields.includes(field) ||
		names.some((name) => name === field || name.includes(`_${field}_`))
	);
}

/**
 * 是否为唯一约束冲突（Prisma P2002）。传入 field 时还要求冲突约束涉及该字段；
 * 错误里拿不到约束信息时只按错误码判断。
 */
export function isUniqueConstraintError(
	error: unknown,
	field?: string
): boolean {
	if (
		!(
			error instanceof Prisma.PrismaClientKnownRequestError &&
			error.code === UNIQUE_CONSTRAINT_ERROR_CODE
		)
	) {
		return false;
	}
	if (field === undefined) {
		return true;
	}
	return conflictMayInvolveField(
		error.meta as UniqueConstraintMeta | undefined,
		field
	);
}

const RECORD_NOT_FOUND_ERROR_CODE = "P2025";

/** 是否为「要更新或删除的记录不存在」（Prisma P2025），例如 update 时记录已被并发删除 */
export function isRecordNotFoundError(error: unknown): boolean {
	return (
		error instanceof Prisma.PrismaClientKnownRequestError &&
		error.code === RECORD_NOT_FOUND_ERROR_CODE
	);
}

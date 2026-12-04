/**
 * Lambda 上的连接设置（idle_session_timeout）和「连接已被数据库断开」的识别。
 * 用 postgres 维护库，只执行 SHOW / SELECT，不建表也不改数据。
 */
import net from "node:net";

import { afterAll, describe, expect, it } from "vitest";

import {
	createPrismaClient,
	type Database,
	isConnectionClosedError,
} from "./index";

const sourceUrl = new URL(process.env.DATABASE_URL ?? "");
const maintenanceUrl = new URL(sourceUrl);
maintenanceUrl.pathname = "/postgres";

const IDLE_TIMEOUT_SECONDS = 1;
const WAIT_PAST_TIMEOUT_MS = 2500;

const clients: Database[] = [];
function client(url: URL, idleSessionTimeoutSeconds?: number): Database {
	const db = createPrismaClient(
		{ DATABASE_URL: url.toString() },
		{ idleSessionTimeoutSeconds, maxConnections: 1 }
	);
	clients.push(db);
	return db;
}

afterAll(async () => {
	await Promise.all(clients.map((db) => db.$disconnect()));
});

async function idleSessionTimeout(db: Database): Promise<string> {
	const rows = await db.$queryRaw<
		{ idle_session_timeout: string }[]
	>`SHOW idle_session_timeout`;
	return rows[0]?.idle_session_timeout ?? "";
}

async function backendPid(db: Database): Promise<number> {
	const rows = await db.$queryRaw<
		{ pid: number }[]
	>`SELECT pg_backend_pid() AS pid`;
	return rows[0]?.pid ?? 0;
}

describe("idleSessionTimeoutSeconds", () => {
	it("建连接时设置会话的 idle_session_timeout", async () => {
		expect(await idleSessionTimeout(client(maintenanceUrl, 2))).toBe("2s");
		expect(await idleSessionTimeout(client(maintenanceUrl))).toBe("0");
	});

	it("空闲超时被数据库断开后，下一个查询自动换新连接", async () => {
		const db = client(maintenanceUrl, IDLE_TIMEOUT_SECONDS);
		const before = await backendPid(db);

		await new Promise((resolve) => setTimeout(resolve, WAIT_PAST_TIMEOUT_MS));

		const after = await backendPid(db);
		expect(after).not.toBe(before);
	});
});

/**
 * 模拟冻结的 Lambda 实例：数据库已经断开连接，但客户端在下一次写入前没收到断开通知。
 * 代理切断上游时不把 FIN 转给客户端，客户端下一次写入时直接重置连接。
 */
interface ProxiedConnection {
	client: net.Socket;
	/** 上游已被切断；之后客户端再写入就重置连接 */
	dead: boolean;
	upstream: net.Socket;
}

function startSilentlyBreakingProxy(target: URL) {
	const pairs: ProxiedConnection[] = [];
	const server = net.createServer((clientSocket) => {
		const upstream = net.connect(Number(target.port || 5432), target.hostname);
		const pair: ProxiedConnection = {
			client: clientSocket,
			dead: false,
			upstream,
		};
		pairs.push(pair);
		upstream.on("data", (chunk) => {
			if (!pair.dead) {
				clientSocket.write(chunk);
			}
		});
		upstream.on("error", () => undefined);
		clientSocket.on("error", () => undefined);
		clientSocket.on("data", (chunk) => {
			if (pair.dead) {
				clientSocket.resetAndDestroy();
				return;
			}
			upstream.write(chunk);
		});
	});
	return {
		breakAll() {
			for (const pair of pairs) {
				pair.dead = true;
				pair.upstream.destroy();
			}
		},
		close: () => {
			for (const pair of pairs) {
				pair.client.destroy();
				pair.upstream.destroy();
			}
			return new Promise((resolve) => server.close(resolve));
		},
		listen: () =>
			new Promise<number>((resolve) => {
				server.listen(0, "127.0.0.1", () => {
					resolve((server.address() as net.AddressInfo).port);
				});
			}),
	};
}

describe("isConnectionClosedError", () => {
	it("识别已断开的连接上的查询失败，重试用新连接", async () => {
		const proxy = startSilentlyBreakingProxy(maintenanceUrl);
		const proxiedUrl = new URL(maintenanceUrl);
		proxiedUrl.hostname = "127.0.0.1";
		proxiedUrl.port = String(await proxy.listen());
		try {
			const db = client(proxiedUrl);
			await backendPid(db);
			proxy.breakAll();

			const error = await backendPid(db).catch((caught: unknown) => caught);
			expect(isConnectionClosedError(error)).toBe(true);
			expect(await backendPid(db)).toBeGreaterThan(0);
		} finally {
			await proxy.close();
		}
	});

	it("其他错误不算", async () => {
		const error = await client(maintenanceUrl).$queryRaw`SELECT 1 / 0`.catch(
			(caught: unknown) => caught
		);
		expect(isConnectionClosedError(error)).toBe(false);
		expect(isConnectionClosedError(new Error("boom"))).toBe(false);
	});
});

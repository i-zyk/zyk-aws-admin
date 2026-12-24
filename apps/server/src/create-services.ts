import { createGithubClient } from "@zyk-aws-admin/api/github/client";
import { createGoGatewayClient } from "@zyk-aws-admin/api/go-gateway/client";
import { type AuthConfig, createAuth } from "@zyk-aws-admin/auth";
import { createPrismaClient } from "@zyk-aws-admin/db";
import type { DatabaseConfig } from "@zyk-aws-admin/db/config";

import { createGithubSyncPublisher } from "./github-sync-queue";
import { createOpsAgent, type OpsAgentConfig } from "./ops-agent";
import { createSecurityEventPublisher } from "./security-events";

/** 本地 Node 服务和 Lambda 共用的配置；两边各自负责读取和校验 */
export interface ServerConfig
	extends AuthConfig,
		DatabaseConfig,
		OpsAgentConfig {
	/** 数据库连接空闲多少秒后由数据库断开，不传不限；Lambda 要设，见 PrismaClientOptions */
	DATABASE_IDLE_SESSION_TIMEOUT_SECONDS?: number;
	/** 数据库连接池上限，不传用 pg 默认值；Lambda 要设小，见 PrismaClientOptions */
	DATABASE_POOL_MAX?: number;
	GITHUB_SYNC_QUEUE_URL?: string;
	/** GitHub token，只在服务端使用，不进入任何响应 */
	GITHUB_TOKEN?: string;
	/** 预览部署使用固定编号，为发给 ALB 的请求选择目标组。 */
	GO_GATEWAY_PREVIEW_ID?: string;
	/** Go 网关地址；本地通过隧道访问，Lambda 使用内部 ALB 地址 */
	GO_GATEWAY_URL?: string;
	/** 安全事件（IP 被拉黑）发往的 EventBridge 总线名；不配置时只记日志（本地开发、PR 预览） */
	SECURITY_EVENT_BUS_NAME?: string;
}

export function createServices(config: ServerConfig, localDevelopment = false) {
	const db = createPrismaClient(config, {
		idleSessionTimeoutSeconds: config.DATABASE_IDLE_SESSION_TIMEOUT_SECONDS,
		maxConnections: config.DATABASE_POOL_MAX,
	});
	return {
		auth: createAuth(config, db, {
			onSecurityEvent: createSecurityEventPublisher(
				config.SECURITY_EVENT_BUS_NAME
			),
		}),
		db,
		enqueueGithubSync: createGithubSyncPublisher(config.GITHUB_SYNC_QUEUE_URL),
		github: createGithubClient({ token: config.GITHUB_TOKEN }),
		goGateway: createGoGatewayClient({
			baseUrl: config.GO_GATEWAY_URL,
			previewId: config.GO_GATEWAY_PREVIEW_ID,
		}),
		ops: createOpsAgent(config, localDevelopment),
	};
}

export type Services = ReturnType<typeof createServices>;

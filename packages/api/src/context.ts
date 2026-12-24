import type { Session } from "@zyk-aws-admin/auth";
import type { Database } from "@zyk-aws-admin/db";

import type { GithubClient } from "./github/client";
import type { GithubSyncJob } from "./github/sync";
import type { GoGatewayClient } from "./go-gateway/client";
import type { OpsAgent } from "./ops/contracts";

// biome-ignore lint/style/useConsistentTypeDefinitions: @hono/trpc-server 的 createContext 要求返回值可赋给 Record<string, unknown>，interface 没有隐式索引签名，必须用 type
export type Context = {
	session: Session | null;
	db: Database;
	github: GithubClient;
	enqueueGithubSync?: (job: GithubSyncJob) => Promise<void>;
	goGateway?: GoGatewayClient;
	ops?: OpsAgent;
	opsTrustedOrigin?: boolean;
};

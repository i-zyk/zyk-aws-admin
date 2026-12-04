import { AppCode, getAppErrorData } from "@zyk-aws-admin/api/errors";
import { createGithubClient } from "@zyk-aws-admin/api/github/client";
import {
	githubSyncJobSchema,
	syncGithubUser,
} from "@zyk-aws-admin/api/github/sync";
import { createPrismaClient } from "@zyk-aws-admin/db";
import type { SQSBatchResponse, SQSEvent } from "aws-lambda";
import { z } from "zod";

const config = z
	.object({
		DATABASE_URL: z.string().min(1),
		GITHUB_TOKEN: z.string().optional(),
	})
	.parse(process.env);

const db = createPrismaClient(config, {
	idleSessionTimeoutSeconds: 60,
	maxConnections: 1,
});
const github = createGithubClient({ token: config.GITHUB_TOKEN || undefined });

export async function handler(event: SQSEvent): Promise<SQSBatchResponse> {
	const results = await Promise.all(
		event.Records.map(async ({ body, messageId }) => {
			try {
				const job = githubSyncJobSchema.parse(JSON.parse(body));
				await syncGithubUser({ db, github }, job.id, new Date(job.requestedAt));
			} catch (error) {
				const { appCode } = getAppErrorData(error);
				if (appCode !== AppCode.RECORD_NOT_FOUND) {
					console.error("GitHub 同步任务处理失败", {
						appCode,
						errorType: error instanceof Error ? error.name : "UnknownError",
						messageId,
					});
					return { itemIdentifier: messageId };
				}
			}
			// 记录已经删除时可确认消息，避免反复同步不存在的资料。
			return null;
		})
	);
	return { batchItemFailures: results.filter((result) => result !== null) };
}

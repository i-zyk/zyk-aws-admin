import { SendMessageCommand, SQSClient } from "@aws-sdk/client-sqs";
import { TRPCError } from "@trpc/server";
import type { GithubSyncJob } from "@zyk-aws-admin/api/github/sync";

const SEND_TIMEOUT_MS = 5000;

export function createGithubSyncPublisher(queueUrl: string | undefined) {
	if (!queueUrl) {
		return;
	}
	const client = new SQSClient({});
	return async (job: GithubSyncJob): Promise<void> => {
		try {
			await client.send(
				new SendMessageCommand({
					MessageBody: JSON.stringify(job),
					QueueUrl: queueUrl,
				}),
				{ abortSignal: AbortSignal.timeout(SEND_TIMEOUT_MS) }
			);
		} catch (error) {
			const unavailable = new TRPCError({
				cause: error,
				code: "SERVICE_UNAVAILABLE",
				message: "同步任务暂时无法提交，请稍后重试",
			});
			console.error("GitHub 同步任务提交失败", {
				errorType: error instanceof Error ? error.name : "UnknownError",
				id: job.id,
			});
			throw unavailable;
		}
	};
}

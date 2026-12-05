import { type Database, isRecordNotFoundError } from "@zyk-aws-admin/db";
import { z } from "zod";

import { AppCode, appError } from "../errors";
import type { GithubClient } from "./client";
import { toGithubUserData, toRecordDto } from "./mapper";
import { githubUserIdSchema } from "./schemas";

export const githubSyncJobSchema = z.object({
	id: githubUserIdSchema,
	requestedAt: z.iso.datetime({ precision: 3 }),
	version: z.literal(1),
});

export type GithubSyncJob = z.infer<typeof githubSyncJobSchema>;

export async function getGithubSyncRecord(
	db: Database,
	id: number,
	ownerId?: string
) {
	const record = await db.githubUser.findUnique({
		where: { createdById: ownerId, id },
	});
	if (!record) {
		throw appError("NOT_FOUND", AppCode.RECORD_NOT_FOUND);
	}
	return record;
}

/** 已在任务提交后完成同步的资料可以直接复用，包括 SQS 重投的任务。 */
export async function syncGithubUser(
	{
		db,
		github,
		ownerId,
	}: { db: Database; github: GithubClient; ownerId?: string },
	id: number,
	requestedAt?: Date
) {
	const record = await getGithubSyncRecord(db, id, ownerId);
	if (requestedAt && record.syncedAt >= requestedAt) {
		return toRecordDto(record);
	}

	const profile = await github.getUserById(record.githubId);
	if (profile.id !== record.githubId) {
		throw appError("BAD_GATEWAY", AppCode.GITHUB_UNAVAILABLE, {
			message: `GitHub 返回的 id ${profile.id} 与记录的 githubId ${record.githubId} 不一致`,
		});
	}

	try {
		const updated = await db.githubUser.update({
			data: {
				...toGithubUserData(profile),
				syncedAt: new Date(
					Math.max(
						Date.now(),
						record.syncedAt.getTime() + 1,
						requestedAt?.getTime() ?? 0
					)
				),
			},
			where: {
				createdById: record.createdById,
				id,
				// 将检查和写入合为一次操作，避免并发任务覆盖更新过的资料。
				syncedAt: record.syncedAt,
			},
		});
		return toRecordDto(updated);
	} catch (error) {
		if (!isRecordNotFoundError(error)) {
			throw error;
		}
		return toRecordDto(await getGithubSyncRecord(db, id, ownerId));
	}
}

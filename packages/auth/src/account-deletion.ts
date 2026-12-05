import type { Database } from "@zyk-aws-admin/db";
import type { BetterAuthPlugin } from "better-auth";
import {
	APIError,
	createAuthEndpoint,
	sensitiveSessionMiddleware,
} from "better-auth/api";
import { deleteSessionCookie } from "better-auth/cookies";
import z from "zod";

export const DELETE_ACCOUNT_PATH = "/delete-account";

export function accountDeletion(database: Database) {
	return {
		endpoints: {
			deleteAccount: createAuthEndpoint(
				DELETE_ACCOUNT_PATH,
				{
					body: z.object({
						password: z.string().min(1).max(128),
						userId: z.string().min(1),
					}),
					method: "POST",
					use: [sensitiveSessionMiddleware],
				},
				async (ctx) => {
					const { id } = ctx.context.session.user;
					if (ctx.body.userId !== id) {
						throw new APIError("CONFLICT", {
							code: "ACCOUNT_CHANGED",
							message: "当前登录的账号已变更，请重新打开注销页。",
						});
					}
					const credentials =
						await ctx.context.internalAdapter.findCredentialAccount(id);
					if (
						!(
							credentials?.password &&
							(await ctx.context.password.verify({
								hash: credentials.password,
								password: ctx.body.password,
							}))
						)
					) {
						throw new APIError("BAD_REQUEST", {
							code: "INVALID_PASSWORD",
							message: "当前密码不正确",
						});
					}

					await database.$transaction(async (tx) => {
						// 数据库级联删除登录凭据和所有设备上的会话。
						const { count } = await tx.user.deleteMany({ where: { id } });
						if (count === 0) {
							throw APIError.fromStatus("UNAUTHORIZED");
						}
						await tx.githubUser.deleteMany({
							where: { createdById: id },
						});
					});

					deleteSessionCookie(ctx);
					return ctx.json({ success: true });
				}
			),
		},
		id: "account-deletion",
	} satisfies BetterAuthPlugin;
}

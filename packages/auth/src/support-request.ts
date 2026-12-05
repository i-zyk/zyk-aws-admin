import type { Database } from "@zyk-aws-admin/db";
import type { BetterAuthPlugin } from "better-auth";
import { createAuthEndpoint } from "better-auth/api";
import z from "zod";

export const SUPPORT_REQUEST_PATH = "/support-request";

export function supportRequest(database: Database) {
	return {
		endpoints: {
			submitSupportRequest: createAuthEndpoint(
				SUPPORT_REQUEST_PATH,
				{
					body: z.object({
						email: z.string().trim().max(254).pipe(z.email()),
						message: z.string().trim().min(10).max(2000),
					}),
					method: "POST",
				},
				async (ctx) => {
					const { id } = await database.supportRequest.create({
						data: ctx.body,
						select: { id: true },
					});
					return ctx.json({ id });
				}
			),
		},
		id: "support-request",
	} satisfies BetterAuthPlugin;
}

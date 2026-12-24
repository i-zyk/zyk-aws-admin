import { protectedProcedure, publicProcedure, router } from "../index";
import { checkReadiness } from "../readiness";
import { githubUserRouter } from "./github-user";
import { goGatewayRouter } from "./go-gateway";
import { opsRouter } from "./ops";

export const appRouter = router({
	githubUser: githubUserRouter,
	goGateway: goGatewayRouter,
	healthCheck: publicProcedure.query(() => "OK"),
	ops: opsRouter,
	privateData: protectedProcedure.query(({ ctx }) => ({
		message: "This is private",
		user: ctx.session.user,
	})),
	/** 深度检查（数据库 + Go 网关），给 CloudWatch Synthetics 巡检用 */
	readiness: publicProcedure.query(({ ctx }) => checkReadiness(ctx)),
});
export type AppRouter = typeof appRouter;

import { protectedProcedure, publicProcedure, router } from "../index";
import { githubUserRouter } from "./github-user";
import { goGatewayRouter } from "./go-gateway";

export const appRouter = router({
	githubUser: githubUserRouter,
	goGateway: goGatewayRouter,
	healthCheck: publicProcedure.query(() => "OK"),
	privateData: protectedProcedure.query(({ ctx }) => ({
		message: "This is private",
		user: ctx.session.user,
	})),
});
export type AppRouter = typeof appRouter;

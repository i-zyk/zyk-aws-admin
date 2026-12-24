import { TRPCError } from "@trpc/server";

import { protectedProcedure, router } from "../index";
import { opsAskSchema } from "../ops/contracts";

export const opsRouter = router({
	ask: protectedProcedure
		.input(opsAskSchema)
		.mutation(({ ctx, input, signal }) => {
			const mode = ctx.ops?.modeFor(ctx.session.user.id);
			if (!(ctx.ops && mode && ctx.opsTrustedOrigin)) {
				throw new TRPCError({
					code: "FORBIDDEN",
					message: "当前账号无法使用运维助手。",
				});
			}
			return ctx.ops.ask(mode, input, signal);
		}),
	status: protectedProcedure.query(({ ctx }) => ({
		mode: ctx.ops?.modeFor(ctx.session.user.id) ?? null,
	})),
});

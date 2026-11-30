import { TRPCError } from "@trpc/server";
import { z } from "zod";

import type { GoGatewayClient } from "../go-gateway/client";
import { protectedProcedure, router } from "../index";

const requireGoGateway = (client: GoGatewayClient | undefined) => {
	if (!client) {
		throw new TRPCError({
			code: "SERVICE_UNAVAILABLE",
			message: "Go 网关尚未启用",
		});
	}
	return client;
};

export const goGatewayRouter = router({
	createRecord: protectedProcedure
		.input(z.object({ name: z.string().trim().min(1).max(100) }))
		.mutation(({ ctx, input }) =>
			requireGoGateway(ctx.goGateway).createRecord(input.name)
		),
	recordById: protectedProcedure
		.input(z.object({ id: z.number().int().positive() }))
		.query(({ ctx, input }) =>
			requireGoGateway(ctx.goGateway).recordById(input.id)
		),
});

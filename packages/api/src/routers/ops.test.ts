import { createTestDatabase } from "@zyk-aws-admin/db/testing";
import { afterAll, expect, it, vi } from "vitest";

import type { Context } from "../context";
import { createGithubClient } from "../github/client";
import type { OpsReport } from "../ops/contracts";
import { appRouter } from "./index";

const db = createTestDatabase();
const now = new Date();
const session: NonNullable<Context["session"]> = {
	session: {
		createdAt: now,
		expiresAt: now,
		id: "ops-test-session",
		token: "ops-test-token",
		updatedAt: now,
		userId: "operator",
	},
	user: {
		createdAt: now,
		email: "ops@example.com",
		emailVerified: false,
		id: "operator",
		name: "Operator",
		updatedAt: now,
	},
};

const report: OpsReport = {
	decision: { route: "health", source: "manual" },
	guidance: [],
	observations: [],
	project: "zyk-aws-admin",
	simulated: false,
	status: "ok",
	target: "production",
};

const question = { message: "检查服务", route: "health" } as const;

interface TestOptions {
	operator?: boolean;
	opsTrustedOrigin?: boolean;
	session?: Context["session"];
}

function setup({
	opsTrustedOrigin = true,
	session: activeSession = session,
	operator = true,
}: TestOptions = {}) {
	const ask = vi.fn(async () => report);
	const caller = appRouter.createCaller({
		db,
		github: createGithubClient({}),
		ops: {
			ask,
			modeFor: (id) => (operator && id === "operator" ? "live" : null),
		},
		opsTrustedOrigin,
		session: activeSession,
	});
	return { ask, caller };
}

afterAll(async () => {
	await db.$disconnect();
});

it("requires a session for both Ops Agent procedures", async () => {
	const { ask, caller } = setup({ session: null });
	await expect(caller.ops.status()).rejects.toMatchObject({
		code: "UNAUTHORIZED",
	});
	await expect(caller.ops.ask(question)).rejects.toMatchObject({
		code: "UNAUTHORIZED",
	});
	expect(ask).not.toHaveBeenCalled();
});

it("hides the Ops Agent from regular accounts and rejects direct requests", async () => {
	const { ask, caller } = setup({ operator: false });
	await expect(caller.ops.status()).resolves.toEqual({ mode: null });
	await expect(caller.ops.ask(question)).rejects.toMatchObject({
		code: "FORBIDDEN",
	});
	expect(ask).not.toHaveBeenCalled();
});

it("rejects a foreign origin before calling the Ops Agent", async () => {
	const { ask, caller } = setup({ opsTrustedOrigin: false });
	await expect(caller.ops.ask(question)).rejects.toMatchObject({
		code: "FORBIDDEN",
	});
	expect(ask).not.toHaveBeenCalled();
});

it("routes an authorized question using a server-selected environment", async () => {
	const { ask, caller } = setup();
	await expect(caller.ops.status()).resolves.toEqual({ mode: "live" });
	await expect(caller.ops.ask(question)).resolves.toEqual(report);
	expect(ask).toHaveBeenCalledWith("live", question, undefined);
});

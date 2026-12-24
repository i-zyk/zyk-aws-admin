import { z } from "zod";

const routeSchema = z.enum([
	"health",
	"alarms",
	"incident",
	"runbook",
	"logs",
	"sync",
	"record",
	"github",
	"resources",
	"ticket",
]);

export const opsAskSchema = z
	.object({
		message: z.string().trim().min(1).max(1200),
		route: routeSchema.exclude(["record", "resources"]).optional(),
	})
	.strict();

const note = z.string().max(1000);
const signalStatus = z.enum(["ok", "problem", "unknown"]);

export const opsReportSchema = z.object({
	analysis: z
		.object({
			hypotheses: z.array(note).max(4),
			nextChecks: z.array(note).max(4),
			summary: note,
		})
		.optional(),
	decision: z.object({
		confidence: z.number().min(0).max(1).optional(),
		route: routeSchema.nullable(),
		source: z.enum(["jev", "manual", "fixture"]),
	}),
	guidance: z
		.array(z.object({ detail: note, title: z.string().max(120) }))
		.max(16),
	note: note.optional(),
	observations: z
		.array(
			z.object({
				detail: note,
				id: z.string().max(255),
				observedAt: z.iso.datetime(),
				status: signalStatus,
			})
		)
		.max(128),
	project: z.literal("zyk-aws-admin"),
	simulated: z.boolean(),
	status: z.enum(["ok", "attention", "unknown", "guidance", "clarify"]),
	target: z.enum(["local", "production"]),
	ticket: z
		.object({ body: z.string().max(64_000), title: z.string().max(200) })
		.optional(),
});

export type OpsReport = z.infer<typeof opsReportSchema>;
export type OpsQuestion = z.infer<typeof opsAskSchema>;
export type OpsMode = "demo" | "live";
export interface OpsAgent {
	ask: (
		mode: OpsMode,
		input: OpsQuestion,
		signal?: AbortSignal
	) => Promise<OpsReport>;
	modeFor: (userId: string) => OpsMode | null;
}

import { TRPCError } from "@trpc/server";
import {
	type OpsAgent,
	type OpsMode,
	type OpsQuestion,
	opsReportSchema,
} from "@zyk-aws-admin/api/ops/contracts";

export interface OpsAgentConfig {
	OPS_AGENT_ORIGIN?: string;
	OPS_AGENT_TOKEN?: string;
	OPS_DEMO?: boolean;
	OPS_OPERATOR_USER_IDS?: string;
}

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);
const REQUEST_TIMEOUT_MS = 17_000;

function buildRequest(mode: OpsMode, input: OpsQuestion) {
	if (input.route) {
		return { mode: mode === "demo" ? "demo" : "collect", route: input.route };
	}

	return {
		message: input.message,
		mode: "ask",
		...(mode === "demo" ? { simulate: true } : {}),
	};
}

async function readReport(response: Response, mode: OpsMode) {
	if (!response.ok) {
		await response.body?.cancel();
		if (response.status === 429) {
			throw new TRPCError({
				code: "TOO_MANY_REQUESTS",
				message: "运维助手正在处理其他请求，请稍后重试。",
			});
		}
		if (response.status === 503) {
			throw new TRPCError({
				code: "SERVICE_UNAVAILABLE",
				message:
					"Jev 暂不可用。请检查 Ops Agent 的 TYPESAFE_AI_API_KEY，或使用快捷检查。",
			});
		}
		throw new Error("Ops Agent service error");
	}

	const report = opsReportSchema.parse(await response.json());
	if (
		report.simulated !== (mode === "demo") ||
		(mode === "live" && report.target !== "production")
	) {
		throw new Error("Ops Agent returned an unexpected environment");
	}
	return report;
}

function opsRequestError(error: unknown, timedOut: boolean) {
	if (error instanceof TRPCError) {
		return error;
	}
	return new TRPCError({
		cause: error,
		code: timedOut ? "TIMEOUT" : "BAD_GATEWAY",
		message: timedOut
			? "运维查询超时，请稍后重试。"
			: "运维助手暂时无法连接，请稍后重试。",
	});
}

export function createOpsAgent(
	config: OpsAgentConfig,
	allowDemo: boolean
): OpsAgent | undefined {
	const origin = config.OPS_AGENT_ORIGIN;
	const token = config.OPS_AGENT_TOKEN?.trim();
	if (!(origin && token && token.length >= 32)) {
		return;
	}

	const url = new URL(origin);
	const allowedProtocol =
		url.protocol === "https:" ||
		(url.protocol === "http:" && LOOPBACK_HOSTS.has(url.hostname));
	if (
		!allowedProtocol ||
		url.username ||
		url.password ||
		url.search ||
		url.hash ||
		url.pathname !== "/"
	) {
		throw new Error(
			"OPS_AGENT_ORIGIN 必须是 HTTPS origin 或本机回环 HTTP origin。"
		);
	}

	const operators = new Set(
		(config.OPS_OPERATOR_USER_IDS ?? "")
			.split(",")
			.map((id) => id.trim())
			.filter(Boolean)
	);
	const endpoint = new URL("/api/internal/chat", url);

	return {
		async ask(mode, input, signal) {
			const deadline = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
			try {
				const response = await fetch(endpoint, {
					body: JSON.stringify({
						request: buildRequest(mode, input),
						target: "production",
					}),
					headers: {
						Authorization: `Bearer ${token}`,
						"Content-Type": "application/json",
					},
					method: "POST",
					redirect: "error",
					signal: signal ? AbortSignal.any([signal, deadline]) : deadline,
				});
				return await readReport(response, mode);
			} catch (error) {
				throw opsRequestError(error, deadline.aborted);
			}
		},
		modeFor(userId) {
			if (allowDemo && config.OPS_DEMO) {
				return "demo";
			}
			return operators.has(userId) ? "live" : null;
		},
	};
}

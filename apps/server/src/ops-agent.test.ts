import assert from "node:assert/strict";
import { test } from "node:test";

import { createOpsAgent } from "./ops-agent";

test("free text uses the classifier in both demo and live modes", async (t) => {
	const requests: unknown[] = [];
	t.mock.method(
		globalThis,
		"fetch",
		(_input: Parameters<typeof fetch>[0], init?: RequestInit) => {
			const body = JSON.parse(String(init?.body));
			requests.push(body.request);
			return Promise.resolve(
				Response.json({
					decision: { route: "logs", source: "jev" },
					guidance: [],
					observations: [],
					project: "zyk-aws-admin",
					simulated:
						body.request.mode === "demo" || body.request.simulate === true,
					status: "ok",
					target: "production",
				})
			);
		}
	);
	const agent = createOpsAgent(
		{
			OPS_AGENT_ORIGIN: "http://127.0.0.1:4317",
			OPS_AGENT_TOKEN: "fixture-integration-token-at-least-32-characters",
		},
		true
	);
	assert.ok(agent);
	const message = "API 返回 503，帮我看下错误日志。";

	await agent.ask("demo", { message });
	await agent.ask("live", { message });
	await agent.ask("demo", { message: "查看告警", route: "alarms" });
	await agent.ask("live", { message: "查看告警", route: "alarms" });

	assert.deepEqual(requests, [
		{ message, mode: "ask", simulate: true },
		{ message, mode: "ask" },
		{ mode: "demo", route: "alarms" },
		{ mode: "collect", route: "alarms" },
	]);
});

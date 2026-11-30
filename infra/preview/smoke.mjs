import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import { setTimeout } from "node:timers/promises";

const [, , pr, buildIdPath] = process.argv;
const prNumberPattern = /^[1-9][0-9]{0,9}$/;
assert.ok(pr && prNumberPattern.test(pr), "Invalid preview PR number");
const origin = `https://pr-${pr}.preview.izyk.online`;
const marker = randomBytes(8).toString("hex");
const call = (path, { method = "GET", body, cookie: requestCookie } = {}) => {
	const headers = new Headers({ origin });
	if (body !== undefined) {
		headers.set("content-type", "application/json");
	}
	if (requestCookie) {
		headers.set("cookie", requestCookie);
	}
	return fetch(new URL(path, origin), {
		body: body === undefined ? undefined : JSON.stringify(body),
		headers,
		method,
		redirect: "manual",
		signal: AbortSignal.timeout(20_000),
	});
};
const expect = (response, status, label) => {
	assert.equal(response.status, status, label);
	return response;
};
const previewDeadline = Date.now() + 8 * 60 * 1000;
async function waitForPreview(expectedBuild, attempt = 1) {
	try {
		const deployedBuild = expect(
			await call(`/BUILD_ID?v=${marker}-${attempt}`),
			200,
			"Preview static bundle"
		);
		assert.equal((await deployedBuild.text()).trim(), expectedBuild);
		const health = expect(
			await call("/trpc/healthCheck"),
			200,
			"Preview API health"
		);
		assert.equal((await health.json()).result.data, "OK");
	} catch (error) {
		if (Date.now() >= previewDeadline) {
			throw error;
		}
		await setTimeout(15_000);
		await waitForPreview(expectedBuild, attempt + 1);
	}
}
await waitForPreview((await readFile(buildIdPath, "utf8")).trim());
expect(await call("/login"), 200, "Login page");
expect(
	await call("/trpc/goGateway.recordById?input=%7B%22id%22%3A1%7D"),
	401,
	"Anonymous record read"
);
const email = `preview-smoke-${marker}@example.com`;
const signup = expect(
	await call("/api/auth/sign-up/email", {
		body: {
			email,
			name: "Preview smoke test",
			password: randomBytes(24).toString("base64url"),
		},
		method: "POST",
	}),
	200,
	"Preview account signup"
);
const cookie = signup.headers
	.getSetCookie()
	.map((value) => value.split(";", 1)[0])
	.find((value) => value?.split("=", 1)[0]?.endsWith(".session_token"));
assert.ok(cookie, "Missing preview session cookie");
const session = expect(
	await call("/api/auth/get-session", { cookie }),
	200,
	"Preview session"
);
assert.equal((await session.json()).user.email, email);
expect(
	await call("/github-users", { cookie }),
	200,
	"Authenticated application page"
);
const name = `pr-${pr} release smoke ${marker}`;
const write = expect(
	await call("/trpc/goGateway.createRecord", {
		body: { name },
		cookie,
		method: "POST",
	}),
	200,
	"Preview DB write"
);
const record = (await write.json()).result.data;
assert.equal(record.name, name);
const input = encodeURIComponent(JSON.stringify({ id: record.id }));
const read = expect(
	await call(`/trpc/goGateway.recordById?input=${input}`, { cookie }),
	200,
	"Preview DB read"
);
assert.deepEqual((await read.json()).result.data, record);
console.log(`Verified pr-${pr} build, session, and record ${record.id}`);

// 压测脚本：按固定的每秒请求数逐级加压，请求用 SigV4 签名后直接发给 HTTP API（不经过 Cloudflare）。
//
// 环境变量：
//   API_ENDPOINT   https://<api-id>.execute-api.<region>.amazonaws.com
//   API_PATH       /trpc/healthCheck（只到 Lambda）或 /trpc/readiness（再加数据库和 Go 网关）
//   RATES          每一级的每秒请求数，逗号分隔，比如 5,10,20,40
//   STEP_SECONDS   每一级持续多少秒（前 10 秒用来从上一级爬升）
//   ABORT_ON_ERRORS  设成 1 时，失败率连续超过 5% 就提前停止（找崩溃点时用，避免一直打一个已经倒下的系统）
//   AWS_REGION、AWS_ACCESS_KEY_ID、AWS_SECRET_ACCESS_KEY、AWS_SESSION_TOKEN  实例角色的临时凭证
//
// 每个请求带一个随机的 x-client-ip（100.64.0.0/10，运营商级 NAT 网段，不会是真实公网 IP）：
// 真实流量里 Worker 会写入用户 IP，后端按它查黑名单、Go 网关前的 AWS WAF 按它限流（每个 IP 5 分钟 300 次）。
// 全部请求用同一个 IP 会先被 WAF 拦下，测到的就不是系统本身的极限了。
import { Endpoint, SignatureV4 } from "https://jslib.k6.io/aws/0.14.0/signature.js";
import http from "k6/http";

const endpoint = __ENV.API_ENDPOINT;
const path = __ENV.API_PATH || "/trpc/healthCheck";
const rates = (__ENV.RATES || "5,10,20").split(",").map(Number);
const stepSeconds = Number(__ENV.STEP_SECONDS || 60);
const RAMP_SECONDS = 10;

const stages = rates.flatMap((rate) => [
	{ duration: `${RAMP_SECONDS}s`, target: rate },
	{ duration: `${stepSeconds - RAMP_SECONDS}s`, target: rate },
]);

export const options = {
	discardResponseBodies: true,
	scenarios: {
		load: {
			executor: "ramping-arrival-rate",
			startRate: rates[0],
			timeUnit: "1s",
			stages,
			// 到达率模型：系统变慢时 k6 会开更多虚拟用户来维持请求速率，上限内不会因为等待而少发
			preAllocatedVUs: 100,
			maxVUs: 3000,
		},
	},
	thresholds:
		__ENV.ABORT_ON_ERRORS === "1"
			? {
					http_req_failed: [
						{ threshold: "rate<0.05", abortOnFail: true, delayAbortEval: "30s" },
					],
				}
			: {},
	// 每个请求的结果写到 --out json 里，由 analyze.py 按 10 秒汇总；这里只留一份简短的总览
	summaryTrendStats: ["avg", "p(50)", "p(95)", "p(99)", "max"],
};

const signer = new SignatureV4({
	service: "execute-api",
	region: __ENV.AWS_REGION,
	credentials: {
		accessKeyId: __ENV.AWS_ACCESS_KEY_ID,
		secretAccessKey: __ENV.AWS_SECRET_ACCESS_KEY,
		sessionToken: __ENV.AWS_SESSION_TOKEN,
	},
	uriEscapePath: false,
	applyChecksum: false,
});

// 签名每个虚拟用户 60 秒重算一次（签名 5 分钟内有效），省下大部分签名的 CPU；x-client-ip 不参与签名
const SIGNATURE_REUSE_MS = 60_000;
let cached = { at: 0, url: "", headers: {} };

function signedRequest() {
	const now = Date.now();
	if (now - cached.at > SIGNATURE_REUSE_MS) {
		const signed = signer.sign({
			method: "GET",
			endpoint: new Endpoint(endpoint),
			path,
			headers: {},
		});
		cached = { at: now, url: signed.url, headers: signed.headers };
	}
	return cached;
}

function randomClientIp() {
	// 100.64.0.0/10：第二段 64–127
	const octet = () => Math.floor(Math.random() * 256);
	return `100.${64 + Math.floor(Math.random() * 64)}.${octet()}.${octet()}`;
}

export default function () {
	const { url, headers } = signedRequest();
	http.get(url, {
		headers: { ...headers, "x-client-ip": randomClientIp() },
		timeout: "30s",
		tags: { name: path },
	});
}

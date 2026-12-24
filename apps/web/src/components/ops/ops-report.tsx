"use client";

import type { inferRouterOutputs } from "@trpc/server";
import type { AppRouter } from "@zyk-aws-admin/api/routers/index";
import { Button } from "@zyk-aws-admin/ui/components/button";
import { ClipboardIcon } from "lucide-react";
import { useCallback, useState } from "react";

export type OpsReport = inferRouterOutputs<AppRouter>["ops"]["ask"];

const statuses = {
	attention: "发现异常信号",
	clarify: "需要补充",
	guidance: "排障手册",
	ok: "所查信号正常",
	unknown: "观测不完整",
};

const observationStatuses = {
	ok: "正常",
	problem: "异常",
	unknown: "未知",
};

const routeLabels = {
	alarms: "告警",
	github: "GitHub Actions",
	health: "健康检查",
	incident: "故障分诊",
	logs: "日志",
	record: "网关记录",
	resources: "AWS 资源",
	runbook: "排障手册",
	sync: "GitHub 同步",
	ticket: "工单草稿",
};

function TicketDraft({ ticket }: { ticket: NonNullable<OpsReport["ticket"]> }) {
	const [copyFeedback, setCopyFeedback] = useState("");
	const draft = `${ticket.title}\n\n${ticket.body}`;

	const copyDraft = useCallback(async () => {
		try {
			await navigator.clipboard.writeText(draft);
			setCopyFeedback("已复制");
		} catch {
			setCopyFeedback("请选中文本复制");
		}
	}, [draft]);

	return (
		<details className="rounded-md border p-2.5">
			<summary className="cursor-pointer font-medium">工单草稿</summary>
			<pre className="wrap-break-word mt-2 whitespace-pre-wrap font-sans">
				{draft}
			</pre>
			<Button
				className="mt-2"
				onClick={copyDraft}
				size="sm"
				type="button"
				variant="outline"
			>
				<ClipboardIcon data-icon="inline-start" />
				复制草稿
			</Button>
			<span aria-live="polite" className="ml-2 text-muted-foreground">
				{copyFeedback}
			</span>
		</details>
	);
}

export function OpsReportBody({ report }: { report: OpsReport }) {
	const { analysis, decision, guidance, observations, note, ticket } = report;
	const environment = report.simulated ? "演示" : "生产";
	const route = decision.route ? routeLabels[decision.route] : "待确认";
	const confidence =
		decision.source !== "jev" || decision.confidence === undefined
			? ""
			: ` · ${Math.round(decision.confidence * 100)}%`;

	return (
		<div className="flex min-w-0 flex-col gap-2.5">
			<div>
				<h3 className="font-semibold text-foreground">
					{statuses[report.status]}
				</h3>
				<p className="text-muted-foreground">
					{environment} · {route}
					{decision.source === "jev" ? " · Jev 意图识别" : " · 快捷检查"}
					{confidence}
				</p>
			</div>
			{note ? <p>{note}</p> : null}
			{analysis ? (
				<div className="flex flex-col gap-1.5">
					<p>{analysis.summary}</p>
					{analysis.hypotheses.map((text) => (
						<p key={text}>待验证假设 · {text}</p>
					))}
					{analysis.nextChecks.map((text) => (
						<p key={text}>下一步 · {text}</p>
					))}
				</div>
			) : null}
			{observations.length > 0 && (
				<ul className="divide-y divide-border rounded-md border">
					{observations.map((item) => (
						<li className="p-2.5" key={item.id}>
							<div className="flex items-start justify-between gap-2">
								<strong className="wrap-break-word font-medium">
									{item.id}
								</strong>
								<span
									className={
										item.status === "problem"
											? "shrink-0 text-destructive"
											: "shrink-0 text-muted-foreground"
									}
								>
									{observationStatuses[item.status]}
								</span>
							</div>
							<p className="mt-1 text-muted-foreground">{item.detail}</p>
						</li>
					))}
				</ul>
			)}
			{ticket ? <TicketDraft ticket={ticket} /> : null}
			{guidance.length > 0 && (
				<details className="rounded-md border p-2.5">
					<summary className="cursor-pointer font-medium">排障手册</summary>
					<ul className="mt-2 flex flex-col gap-2">
						{guidance.map(({ title, detail }) => (
							<li key={title}>
								<strong className="font-medium">{title}</strong>
								<p className="text-muted-foreground">{detail}</p>
							</li>
						))}
					</ul>
				</details>
			)}
		</div>
	);
}

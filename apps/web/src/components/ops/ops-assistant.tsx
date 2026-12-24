"use client";

import { useMutation, useQuery } from "@tanstack/react-query";
import type { inferRouterInputs } from "@trpc/server";
import type { AppRouter } from "@zyk-aws-admin/api/routers/index";
import { Button } from "@zyk-aws-admin/ui/components/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogTitle,
	DialogTrigger,
} from "@zyk-aws-admin/ui/components/dialog";
import { Textarea } from "@zyk-aws-admin/ui/components/textarea";
import { ArrowUpIcon, BotIcon } from "lucide-react";
import {
	type ChangeEvent,
	type FormEvent,
	type MouseEvent,
	useCallback,
	useEffect,
	useRef,
	useState,
} from "react";

import { useTRPC } from "@/utils/trpc";
import { type OpsReport, OpsReportBody } from "./ops-report";

type Question = inferRouterInputs<AppRouter>["ops"]["ask"];

interface Turn {
	error?: string;
	id: string;
	question: string;
	report?: OpsReport;
}

const shortcuts = [
	{
		label: "检查服务",
		message: "检查 GitSpace 的服务健康状态",
		route: "health",
	},
	{ label: "查看告警", message: "查看 CloudWatch 告警", route: "alarms" },
	{
		label: "生成工单草稿",
		message: "根据当前观测生成工单草稿",
		route: "ticket",
	},
] as const satisfies ReadonlyArray<Question & { label: string }>;

function Transcript({ turns }: { turns: Turn[] }) {
	const log = useRef<HTMLDivElement>(null);

	useEffect(() => {
		const node = log.current;
		if (node && turns.length > 0) {
			node.scrollTop = node.scrollHeight;
		}
	}, [turns]);

	return (
		<section
			aria-label="运维会话"
			className="min-h-0 overflow-y-auto px-4 py-3"
			ref={log}
			role="log"
		>
			{turns.map((turn) => (
				<div className="mb-3 flex flex-col gap-2 text-sm" key={turn.id}>
					<p className="wrap-break-word max-w-[90%] self-end whitespace-pre-wrap rounded-lg rounded-br-sm bg-primary px-3 py-2 text-primary-foreground">
						{turn.question}
					</p>
					<div className="wrap-break-word rounded-lg rounded-tl-sm border bg-background p-3 text-xs/relaxed">
						{turn.report ? <OpsReportBody report={turn.report} /> : null}
						{turn.error ? (
							<p className="text-destructive">{turn.error}</p>
						) : null}
						{!(turn.report || turn.error) && (
							<p className="text-muted-foreground">正在查询…</p>
						)}
					</div>
				</div>
			))}
		</section>
	);
}

function AssistantDialog({ mode }: { mode: "demo" | "live" }) {
	const trpc = useTRPC();
	const [value, setValue] = useState("");
	const [turns, setTurns] = useState<Turn[]>([]);
	const { mutateAsync, isPending } = useMutation(
		trpc.ops.ask.mutationOptions()
	);

	const send = useCallback(
		async (question: Question) => {
			if (isPending) {
				return;
			}

			const id = crypto.randomUUID();
			setValue("");
			setTurns((current) => [
				...current.slice(-11),
				{ id, question: question.message },
			]);
			try {
				const report = await mutateAsync(question);
				setTurns((current) =>
					current.map((turn) => (turn.id === id ? { ...turn, report } : turn))
				);
			} catch (error) {
				const message =
					error instanceof Error ? error.message : "运维查询失败，请稍后重试。";
				setTurns((current) =>
					current.map((turn) =>
						turn.id === id ? { ...turn, error: message } : turn
					)
				);
			}
		},
		[isPending, mutateAsync]
	);

	const submit = useCallback(
		async (event: FormEvent<HTMLFormElement>) => {
			event.preventDefault();
			const message = value.trim();
			if (message) {
				await send({ message });
			}
		},
		[send, value]
	);

	const selectShortcut = useCallback(
		async (event: MouseEvent<HTMLButtonElement>) => {
			const selected = shortcuts.find(
				({ route }) => route === event.currentTarget.dataset.route
			);
			if (selected) {
				await send({ message: selected.message, route: selected.route });
			}
		},
		[send]
	);

	const changeQuestion = useCallback(
		(event: ChangeEvent<HTMLTextAreaElement>) => {
			setValue(event.target.value);
		},
		[]
	);

	return (
		<Dialog>
			<DialogTrigger
				render={
					<Button
						aria-label="打开运维助手"
						className="fixed right-4 bottom-[max(1rem,env(safe-area-inset-bottom))] z-40 size-14 rounded-full shadow-lg ring-1 ring-background sm:right-6"
						size="icon"
						title="运维助手"
					>
						<BotIcon aria-hidden="true" className="size-6" />
					</Button>
				}
			/>
			<DialogContent className="top-auto right-4 bottom-[max(1rem,env(safe-area-inset-bottom))] left-auto h-[min(36rem,calc(100dvh-2rem))] w-[calc(100%-2rem)] max-w-[27rem] translate-x-0 translate-y-0 grid-rows-[auto_minmax(0,1fr)_auto] gap-0 overflow-hidden rounded-xl p-0 shadow-xl sm:right-6 sm:max-w-[27rem]">
				<header className="border-b bg-background px-4 py-3 pr-12">
					<DialogTitle className="font-semibold text-base">
						GitSpace 运维助手
					</DialogTitle>
					<DialogDescription>
						{mode === "demo"
							? "演示模式 · Jev 识别输入 · 查询使用模拟数据"
							: "生产环境 · Jev 意图分流 · 只读查询"}
					</DialogDescription>
				</header>
				{turns.length > 0 ? (
					<Transcript turns={turns} />
				) : (
					<div className="flex flex-col justify-center gap-3 px-5">
						<BotIcon
							aria-hidden="true"
							className="size-7 text-muted-foreground"
						/>
						<p className="text-sm">
							要检查什么？可以从服务健康、告警或工单草稿开始。
						</p>
					</div>
				)}
				<form
					className="flex flex-col gap-2 border-t bg-background p-3"
					onSubmit={submit}
				>
					<div className="flex flex-wrap gap-1.5">
						{shortcuts.map(({ label, route }) => (
							<Button
								data-route={route}
								disabled={isPending}
								key={route}
								onClick={selectShortcut}
								size="sm"
								type="button"
								variant="outline"
							>
								{label}
							</Button>
						))}
					</div>
					<div className="flex items-end gap-2">
						<Textarea
							aria-label="运维问题"
							className="max-h-24 min-h-10 rounded-md text-sm"
							maxLength={1200}
							onChange={changeQuestion}
							placeholder="例如：登录页正常，但 API 返回 503"
							rows={2}
							value={value}
						/>
						<Button
							aria-label="发送问题"
							className="shrink-0 rounded-md"
							disabled={!value.trim() || isPending}
							size="icon"
							type="submit"
						>
							<ArrowUpIcon aria-hidden="true" />
						</Button>
					</div>
				</form>
			</DialogContent>
		</Dialog>
	);
}

export function OpsAssistant() {
	const trpc = useTRPC();
	const { data } = useQuery(
		trpc.ops.status.queryOptions(undefined, {
			gcTime: 0,
			meta: { skipGlobalErrorToast: true },
			retry: false,
		})
	);
	return data?.mode ? <AssistantDialog mode={data.mode} /> : null;
}

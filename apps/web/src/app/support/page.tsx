"use client";

import { Button } from "@zyk-aws-admin/ui/components/button";
import { Field, FieldLabel } from "@zyk-aws-admin/ui/components/field";
import { Input } from "@zyk-aws-admin/ui/components/input";
import { Textarea } from "@zyk-aws-admin/ui/components/textarea";
import Link from "next/link";
import { type FormEvent, useCallback, useState } from "react";

import { authClient } from "@/lib/auth-client";

export default function SupportPage() {
	const [receipt, setReceipt] = useState("");
	const [submitting, setSubmitting] = useState(false);
	const [error, setError] = useState("");

	const submitRequest = useCallback(
		async (event: FormEvent<HTMLFormElement>) => {
			event.preventDefault();
			const form = new FormData(event.currentTarget);
			if (submitting) {
				return;
			}
			setSubmitting(true);
			setError("");
			try {
				const result = await authClient.$fetch<{ id: string }>(
					"/support-request",
					{
						body: { email: form.get("email"), message: form.get("message") },
						method: "POST",
					}
				);
				if (result.data?.id) {
					setReceipt(result.data.id);
					return;
				}
				setError(
					result.error?.status === 429
						? "提交过于频繁，请稍后再试。"
						: "无法提交请求，请确认邮箱和留言后重试。"
				);
			} catch {
				setError("无法连接服务，请检查网络后重试。");
			} finally {
				setSubmitting(false);
			}
		},
		[submitting]
	);

	return (
		<section className="mx-auto flex w-full max-w-lg flex-col gap-6 px-6 py-12 sm:py-16">
			<header className="flex flex-col gap-3">
				<Link
					className="inline-flex min-h-11 items-center self-start rounded-sm font-medium text-primary text-sm underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-ring focus-visible:outline-offset-2"
					href="/"
				>
					返回首页
				</Link>
				<h1 className="font-semibold text-3xl tracking-tight">联系 GitSpace</h1>
			</header>
			{receipt ? (
				<div className="flex flex-col gap-2" role="status">
					<p>请求已收到。请保留请求编号，便于后续查询。</p>
					<code className="break-all">{receipt}</code>
				</div>
			) : (
				<form className="flex flex-col gap-5" onSubmit={submitRequest}>
					<Field>
						<FieldLabel htmlFor="support-email">回复邮箱</FieldLabel>
						<Input
							autoComplete="email"
							disabled={submitting}
							id="support-email"
							maxLength={254}
							name="email"
							required
							type="email"
						/>
					</Field>
					<Field>
						<FieldLabel htmlFor="support-message">留言</FieldLabel>
						<Textarea
							disabled={submitting}
							id="support-message"
							maxLength={2000}
							minLength={10}
							name="message"
							placeholder="描述你遇到的问题，请勿填写密码。"
							required
							rows={5}
						/>
					</Field>
					{error ? (
						<p className="text-destructive text-sm" role="alert">
							{error}
						</p>
					) : null}
					<Button disabled={submitting} type="submit">
						{submitting ? "正在提交…" : "提交请求"}
					</Button>
				</form>
			)}
			<div className="flex gap-4 text-sm">
				<Link className="underline underline-offset-4" href="/privacy">
					隐私政策
				</Link>
				<Link className="underline underline-offset-4" href="/account-deletion">
					注销账号
				</Link>
			</div>
		</section>
	);
}

"use client";

import { Button } from "@zyk-aws-admin/ui/components/button";
import { Field, FieldLabel } from "@zyk-aws-admin/ui/components/field";
import { Input } from "@zyk-aws-admin/ui/components/input";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { type ChangeEvent, type FormEvent, useCallback, useState } from "react";

import SignInForm from "@/components/sign-in-form";
import { authClient } from "@/lib/auth-client";
import { getAuthErrorMessage } from "@/lib/auth-error";
import { getQueryClient } from "@/utils/trpc";

function DeleteAccountForm({
	email,
	onDeleted,
	userId,
}: {
	email: string;
	onDeleted: () => void;
	userId: string;
}) {
	const router = useRouter();
	const [password, setPassword] = useState("");
	const [submitting, setSubmitting] = useState(false);
	const [error, setError] = useState("");
	const changePassword = useCallback((event: ChangeEvent<HTMLInputElement>) => {
		setPassword(event.target.value);
	}, []);

	const deleteAccount = useCallback(
		async (event: FormEvent<HTMLFormElement>) => {
			event.preventDefault();
			if (!password || submitting) {
				return;
			}
			setSubmitting(true);
			setError("");
			try {
				const result = await authClient.$fetch<{ success: true }>(
					"/delete-account",
					{
						body: { password, userId },
						method: "POST",
					}
				);
				if (result.error) {
					setError(getAuthErrorMessage(result.error));
					return;
				}
				setPassword("");
				onDeleted();
				const queryClient = getQueryClient();
				await queryClient.cancelQueries();
				queryClient.clear();
				await authClient.signOut().catch(() => {
					authClient.$store.notify("$sessionSignal");
				});
				router.refresh();
			} catch {
				setError("暂时无法确认注销结果，请检查网络后重试。");
			} finally {
				setSubmitting(false);
			}
		},
		[onDeleted, password, router, submitting, userId]
	);

	return (
		<form className="flex flex-col gap-4" onSubmit={deleteAccount}>
			<p className="break-all text-sm">{email}</p>
			<Field>
				<FieldLabel htmlFor="deletion-password">当前密码</FieldLabel>
				<Input
					autoComplete="current-password"
					disabled={submitting}
					id="deletion-password"
					maxLength={128}
					onChange={changePassword}
					required
					type="password"
					value={password}
				/>
			</Field>
			{error ? (
				<p className="text-destructive text-sm" role="alert">
					{error}
				</p>
			) : null}
			<Button
				disabled={!password || submitting}
				type="submit"
				variant="destructive"
			>
				{submitting ? "正在注销…" : "永久注销账号"}
			</Button>
		</form>
	);
}

function AccountDeletionContent({
	onDeleted,
	session,
}: {
	onDeleted: () => void;
	session: ReturnType<typeof authClient.useSession>;
}) {
	const { refetch } = session;
	const retry = useCallback(() => refetch(), [refetch]);
	if (session.isPending) {
		return <p role="status">正在检查登录状态…</p>;
	}
	if (session.error) {
		return (
			<Button onClick={retry} variant="outline">
				重试登录状态检查
			</Button>
		);
	}
	if (session.data) {
		const { email, id } = session.data.user;
		return (
			<DeleteAccountForm
				email={email}
				key={id}
				onDeleted={onDeleted}
				userId={id}
			/>
		);
	}
	return (
		<div className="flex flex-col gap-4">
			<p className="text-sm">登录要注销的账号以继续。</p>
			<SignInForm forAccountDeletion />
		</div>
	);
}

export default function AccountDeletionPage() {
	const session = authClient.useSession();
	const [completed, setCompleted] = useState(false);
	const confirmDeletion = useCallback(() => setCompleted(true), []);
	const backLink = session.data && !completed ? "/github-users" : "/login";

	return (
		<section className="mx-auto flex min-h-svh w-full max-w-md flex-col justify-center gap-6 px-6 py-12">
			<h1 className="font-semibold text-2xl tracking-tight">
				注销 GitSpace 账号
			</h1>
			{completed ? (
				<p role="status">账号已注销，所有设备上的登录会话已失效。</p>
			) : (
				<>
					<p className="text-muted-foreground text-sm leading-relaxed">
						注销将永久删除账号、个人名单及其中的备注和标签，并使所有设备退出登录。此操作无法撤销。
					</p>
					<AccountDeletionContent
						onDeleted={confirmDeletion}
						session={session}
					/>
				</>
			)}
			<Link
				className="self-start text-sm underline underline-offset-4"
				href={backLink}
			>
				{backLink === "/login" ? "返回登录页" : "返回工作空间"}
			</Link>
		</section>
	);
}

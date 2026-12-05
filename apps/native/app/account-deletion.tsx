import { Button, Input, Label, TextField } from "heroui-native";
import { useCallback, useState } from "react";
import { Alert, ScrollView, Text } from "react-native";

import { authClient } from "@/lib/auth-client";
import { getAuthErrorMessage } from "@/lib/auth-error";

export default function AccountDeletion() {
	const { data: session } = authClient.useSession();
	const userId = session?.user.id;
	const [password, setPassword] = useState("");
	const [error, setError] = useState("");
	const [submitting, setSubmitting] = useState(false);

	const deleteAccount = useCallback(async () => {
		if (!(userId && password) || submitting) {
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
			// Expo 的 signOut 清理 SecureStore 中的 Cookie 和本地会话快照。
			await authClient.signOut().catch(() => {
				authClient.$store.notify("$sessionSignal");
			});
			Alert.alert("账号已注销");
		} catch {
			setError("暂时无法确认注销结果，请检查网络后重试。");
		} finally {
			setSubmitting(false);
		}
	}, [password, submitting, userId]);

	return (
		<ScrollView
			className="flex-1 bg-background"
			contentContainerStyle={{ gap: 20, padding: 20 }}
			contentInsetAdjustmentBehavior="automatic"
			keyboardShouldPersistTaps="handled"
		>
			<Text className="font-medium text-base text-foreground" selectable>
				{session?.user.email}
			</Text>
			<Text className="text-muted text-sm">
				注销将永久删除账号、个人名单及其中的备注和标签，并使所有设备退出登录。此操作无法撤销。
			</Text>
			<TextField isDisabled={submitting}>
				<Label>当前密码</Label>
				<Input
					accessibilityLabel="当前密码"
					autoCapitalize="none"
					autoComplete="current-password"
					autoCorrect={false}
					maxLength={128}
					onChangeText={setPassword}
					secureTextEntry
					value={password}
				/>
			</TextField>
			{error ? (
				<Text accessibilityLiveRegion="polite" className="text-danger text-sm">
					{error}
				</Text>
			) : null}
			<Button
				isDisabled={!(userId && password) || submitting}
				onPress={deleteAccount}
				variant="danger"
			>
				{submitting ? "正在注销…" : "永久注销账号"}
			</Button>
		</ScrollView>
	);
}

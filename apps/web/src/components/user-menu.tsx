import { Button } from "@zyk-aws-admin/ui/components/button";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuGroup,
	DropdownMenuItem,
	DropdownMenuLabel,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from "@zyk-aws-admin/ui/components/dropdown-menu";
import { Skeleton } from "@zyk-aws-admin/ui/components/skeleton";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback } from "react";

import { authClient } from "@/lib/auth-client";
import { getQueryClient } from "@/utils/trpc";

export default function UserMenu() {
	const router = useRouter();
	const { data: session, isPending } = authClient.useSession();
	const handleSignOut = useCallback(() => {
		authClient.signOut({
			fetchOptions: {
				onSuccess: () => {
					getQueryClient().clear();
					router.push("/login");
					router.refresh();
				},
			},
		});
	}, [router]);

	if (isPending) {
		return <Skeleton className="h-9 w-24" />;
	}

	if (!session) {
		return (
			<Link href="/login">
				<Button variant="outline">登录</Button>
			</Link>
		);
	}

	return (
		<DropdownMenu>
			<DropdownMenuTrigger render={<Button variant="outline" />}>
				{session.user.name}
			</DropdownMenuTrigger>
			<DropdownMenuContent className="bg-card">
				<DropdownMenuGroup>
					<DropdownMenuLabel>我的账户</DropdownMenuLabel>
					<DropdownMenuSeparator />
					<DropdownMenuItem>{session.user.email}</DropdownMenuItem>
					<DropdownMenuItem render={<Link href="/privacy" />}>
						隐私政策
					</DropdownMenuItem>
					<DropdownMenuItem
						render={<Link href="/account-deletion" />}
						variant="destructive"
					>
						注销账号
					</DropdownMenuItem>
					<DropdownMenuItem onClick={handleSignOut} variant="destructive">
						退出登录
					</DropdownMenuItem>
				</DropdownMenuGroup>
			</DropdownMenuContent>
		</DropdownMenu>
	);
}

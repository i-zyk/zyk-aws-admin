import {
	Apple,
	ArrowRight,
	CodeXml,
	type LucideIcon,
	Smartphone,
	Tablets,
} from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";

export const metadata: Metadata = {
	description: "查看 GitSpace 的 Android、iOS 和鸿蒙应用下载渠道。",
	title: "下载 GitSpace",
};

interface DownloadPlatform {
	action: string;
	channel: string;
	description: string;
	href?: string;
	icon: LucideIcon;
	name: string;
}

const platforms: readonly DownloadPlatform[] = [
	{
		action: "打开 APK 下载页",
		channel: "APK 安装包",
		description:
			"适用于 Android 手机和平板。下载安装包后，按系统提示完成安装。",
		href: "https://dmgcqq7z26ruf.cloudfront.net/",
		icon: Smartphone,
		name: "Android",
	},
	{
		action: "打开 iOS 安装入口",
		channel: "App Store 或 TestFlight",
		description: "适用于 iPhone 和 iPad。",
		icon: Apple,
		name: "iOS",
	},
	{
		action: "前往华为应用市场",
		channel: "华为应用市场",
		description: "适用于 HarmonyOS NEXT 等原生鸿蒙设备。",
		icon: Tablets,
		name: "鸿蒙",
	},
];

export default function DownloadPage() {
	return (
		<div className="mx-auto flex min-h-svh max-w-6xl flex-col px-5 sm:px-10">
			<header className="flex items-center justify-between gap-4 border-b py-5">
				<Link className="inline-flex items-center gap-2 font-semibold" href="/">
					<CodeXml aria-hidden="true" className="size-5 text-primary" />
					GitSpace
				</Link>
				<Link
					className="text-muted-foreground text-sm underline-offset-4 hover:text-foreground hover:underline"
					href="/"
				>
					打开网页版
				</Link>
			</header>

			<section aria-labelledby="download-heading" className="py-12 sm:py-20">
				<h1
					className="font-semibold text-4xl tracking-tight sm:text-5xl"
					id="download-heading"
				>
					下载 GitSpace
				</h1>
				<p className="mt-4 text-muted-foreground">
					选择设备系统，查看对应的安装方式。
				</p>

				<ul className="mt-8 grid gap-4 sm:mt-10 md:grid-cols-3">
					{platforms.map(
						({ action, channel, description, href, icon: Icon, name }) => (
							<li
								className="flex flex-col rounded-2xl border bg-card p-6 text-card-foreground"
								key={name}
							>
								<div className="mb-5 flex size-11 items-center justify-center rounded-xl bg-primary/10 text-primary">
									<Icon aria-hidden="true" className="size-6" />
								</div>
								<h2 className="font-semibold text-xl">{name}</h2>
								<p className="mt-1 font-medium text-sm">{channel}</p>
								<p className="mt-3 mb-6 text-muted-foreground text-sm leading-relaxed">
									{description}
								</p>
								{href ? (
									<a
										className="mt-auto inline-flex min-h-11 items-center justify-center gap-2 rounded-lg bg-primary px-4 py-2 font-medium text-primary-foreground text-sm hover:bg-primary/85 focus-visible:outline-2 focus-visible:outline-ring focus-visible:outline-offset-2"
										href={href}
									>
										{action}
										<ArrowRight aria-hidden="true" className="size-4" />
									</a>
								) : (
									<p className="mt-auto flex min-h-11 items-center border-t pt-3 text-muted-foreground text-sm">
										{name} 版尚未发布
									</p>
								)}
							</li>
						)
					)}
				</ul>
			</section>
		</div>
	);
}

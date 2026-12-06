import type { Metadata } from "next";
import Link from "next/link";

export const metadata: Metadata = {
	description:
		"了解 GitSpace 如何处理账号、开发者名单和安全日志，以及如何注销账号。",
	title: "GitSpace 隐私政策",
};

export default function PrivacyPage() {
	return (
		<article className="mx-auto flex w-full max-w-2xl flex-col gap-8 px-6 py-12 sm:py-16">
			<header className="flex flex-col gap-3">
				<Link
					className="inline-flex min-h-11 items-center self-start rounded-sm font-medium text-primary text-sm underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-ring focus-visible:outline-offset-2"
					href="/"
				>
					返回首页
				</Link>
				<h1 className="font-semibold text-3xl tracking-tight">
					GitSpace 隐私政策
				</h1>
				<p className="text-muted-foreground text-sm">
					更新日期：2026 年 12 月 5 日
				</p>
				<p className="leading-relaxed">
					本政策适用于 GitSpace 网页和移动应用。GitSpace 用于搜索 GitHub
					的公开开发者资料，并用备注和标签整理名单。
				</p>
			</header>

			<section className="flex flex-col gap-3">
				<h2 className="font-semibold text-xl">我们处理的信息</h2>
				<ul className="list-disc space-y-2 pl-5 leading-relaxed">
					<li>
						账号信息包括注册时提供的姓名、邮箱和密码。服务器保存密码的哈希值，用于验证登录。
					</li>
					<li>
						登录会话、浏览器或设备提供的 User-Agent、IP
						地址及安全日志用于保持登录、限制异常请求和排查故障。
					</li>
					<li>
						搜索词和查询的用户名由服务器发送给
						GitHub。保存或同步记录时，GitSpace 保存 GitHub
						返回的公开资料和你填写的备注、标签。每个账号只能访问自己的名单。
					</li>
					<li>你通过联系页面提交的邮箱和留言用于处理问题和回复。</li>
				</ul>
			</section>

			<section className="flex flex-col gap-3">
				<h2 className="font-semibold text-xl">服务提供方</h2>
				<p className="leading-relaxed">
					GitSpace 使用 GitHub API 查询公开资料，使用 Amazon Web Services 运行
					API 和存储数据，使用 Cloudflare 提供网页和 API
					的访问入口。这些服务会在完成相应服务所需的范围内处理请求或数据。
				</p>
			</section>

			<section className="flex flex-col gap-3">
				<h2 className="font-semibold text-xl">保留和删除信息</h2>
				<p className="leading-relaxed">
					账号信息在账号存续期间保留。你可以在 App 的「我的 → 注销账号」或
					<Link
						className="mx-1 text-primary underline underline-offset-4"
						href="/account-deletion"
					>
						网页注销入口
					</Link>
					登录后验证当前密码，永久删除账号、登录凭据和个人名单。所有设备上的登录会话会失效。安全日志和备份会按各自的保留周期过期。
				</p>
				<p className="leading-relaxed">
					联系请求中的邮箱和留言在处理问题及必要的后续联络期间保留。
				</p>
			</section>

			<section className="flex flex-col gap-3">
				<h2 className="font-semibold text-xl">联系 GitSpace</h2>
				<p className="leading-relaxed">
					对数据处理或账号注销有疑问时，可以通过
					<Link
						className="mx-1 text-primary underline underline-offset-4"
						href="/support"
					>
						GitSpace 联系页面
					</Link>
					提交请求。
				</p>
			</section>
		</article>
	);
}

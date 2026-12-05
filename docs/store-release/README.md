# GitSpace 商店送审材料

## Google Play

| 字段 | 内容 |
| --- | --- |
| 应用名称 | GitSpace |
| 短描述 | 搜索 GitHub 开发者，用备注和标签整理名单。 |
| 应用 ID | `izyk.gitspace` |
| 隐私政策网址 | `https://admin.izyk.online/privacy` |
| 账号删除网址 | `https://admin.izyk.online/account-deletion` |
| 支持网址 | `https://admin.izyk.online/support` |

**完整描述**

GitSpace 是一款开发者资料整理工具。搜索 GitHub 上的公开资料，将值得关注的开发者保存到个人名单，用备注和标签记录关注原因。

- 按关键词发现开发者，查看公开简介、公司和主页。
- 查看已保存的名单，按关键词或标签筛选。
- 编辑备注和标签，按需从 GitHub 同步公开资料。
- 使用邮箱登录，在个人中心管理账号和外观设置。

## App Store

| 字段 | 内容 |
| --- | --- |
| 应用名称 | GitSpace |
| 副标题 | 发现并整理开发者资料 |
| 关键词 | 开发者,名单,标签,资料,搜索 |
| Bundle ID | `izyk.gitspace` |
| 隐私政策网址 | `https://admin.izyk.online/privacy` |
| 支持网址 | `https://admin.izyk.online/support` |

**描述**

在 GitSpace 搜索 GitHub 开发者，将公开资料保存到名单，再用备注和标签整理。你可以在名单中按关键词或标签查找记录，打开详情并按需同步开发者资料。

## 上传素材

| 用途 | 文件 |
| --- | --- |
| Google Play 应用图标（512 × 512） | [应用图标](google-play-icon.png) |
| Google Play 宣传图（1024 × 500） | [宣传图](google-play-feature-graphic.png) |
| Android 手机（1080 × 2160） | [名单](screenshots/android/01-list.png)、[开发者详情](screenshots/android/02-details.png) |
| iPhone 大屏（1320 × 2868） | [名单](screenshots/iphone/01-list.png)、[开发者详情](screenshots/iphone/02-details.png) |
| iPad 13 英寸（2064 × 2752） | [名单](screenshots/ipad/01-list.png)、[开发者详情](screenshots/ipad/02-details.png) |

截图来自运行中的 GitSpace，使用虚构演示记录。各商店的隐私声明与审核账号填写完成后，用商店构建在设备上检查图片所示功能。

## 审核账号和操作说明

在 Play Console 的「应用访问权限」和 App Store Connect 的「App 审核信息」中填写各自的有效测试账号。审核账号使用专门的演示记录。登录凭据只填到各商店的审核字段。

**Review notes**

1. Use the supplied email and password to sign in. The app interface is in Simplified Chinese.
2. Open the **名单** tab to browse the saved developer list. Tap a sample record to view its details and edit a note or tag.
3. Open the **发现** tab to search GitHub public profiles. For example, search for `octocat`.
4. In **我的 → 注销账号**, users can enter their current password to permanently delete their account. This action deletes the review account if used. The same flow is available from the public account-deletion URL.

## 隐私填报前核对

- 邮箱和姓名用于注册、登录和账号管理。密码在服务端以哈希值保存。
- 用户搜索词由服务端发送给 GitHub。公开 GitHub 资料、备注和标签在保存后存入数据库。
- 会话和安全相关请求信息用于身份验证、限流与故障排查。按生产环境的实际数据处理情况填写 App Privacy 和 Data safety。
- 提交前从未登录的浏览器打开上述 URL，验证隐私政策可阅读、联系页面可提交、注销页面可登录。使用专门的测试账号确认审核路径。

## 联系请求处理

运营人员通过现有的受限 PostgreSQL 连接检查最新请求，通过留言中的邮箱回复。处理完成且无需继续联系后，从数据库清理该请求。

```sql
SELECT id, email, message, "createdAt"
FROM support_request
ORDER BY "createdAt" DESC
LIMIT 20;
```

## 生产发布

生产 API 部署时执行 Prisma 迁移，Web 部署提供隐私政策、联系页和账号注销页。现有名单记录按添加者账号归属，缺少归属的历史记录不会展示给普通用户。Android 和 iOS 审核账号分别创建，并且只放入演示数据。

在 `apps/native` 目录中，使用同一商店配置构建 Android AAB 和 iOS 审核包。

```sh
eas build --profile store-release --platform all
```

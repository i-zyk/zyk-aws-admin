# Android 应用

安卓端沿用 GitSpace 界面，现已接入与 Web 相同的 Hono / tRPC / Better Auth 服务。

## 已接入的流程

- 邮箱注册、登录、退出，以及启动时恢复会话。
- 未登录时保护名单、发现和详情页；会话失效后返回登录。
- 个人名单支持关键字搜索、标签筛选、排序、20 条分页和下拉刷新。
- GitHub 用户搜索及分页、完整资料预览、加入名单、识别已保存用户。
- 数据库记录详情、备注和标签编辑、从 GitHub 同步、单条删除。
- 本页勾选与全选、批量删除、删除后的页码纠正。
- 个人中心显示账号信息、名单人数、标签数量；支持浅色和深色模式。
- 在「个人中心 → 注销账号」输入当前密码，可永久删除 GitSpace 账号、登录凭据和个人名单，使所有设备上的会话失效。

每个账号只能读写自己的名单。Web 和移动端使用同一套名单数据。
GitHub 请求仍由服务端完成，移动端不持有 GitHub Token。

网页注销入口为 `/account-deletion`。用户可以直接在浏览器登录并注销账号。Web 和 API 部署后，可以将 `https://admin.izyk.online/account-deletion` 填到 Play Console 的账号删除链接字段。

## 本地运行

先在仓库根目录启动后端：

```sh
pnpm run db:generate
pnpm run dev:server
```

Android 官方模拟器可以用 `10.0.2.2` 访问宿主机。以下设置仅对这次启动有效，不修改 `.env`：

```sh
EXPO_PUBLIC_SERVER_URL=http://10.0.2.2:3000 pnpm -F native exec expo start --clear --go --android
```

也可以保持 `apps/native/.env` 中的 `EXPO_PUBLIC_SERVER_URL=http://localhost:3000`，使用 ADB 转发后端端口：

```sh
adb reverse tcp:3000 tcp:3000
pnpm -F native exec expo start --clear --go --android
```

模拟器重启或 ADB 连接重置后需要重新转发。实体设备使用 USB 转发，或把
`EXPO_PUBLIC_SERVER_URL` 配置为设备可访问的后端局域网 / HTTPS 地址。
更改地址后使用 `--clear` 重新启动 Expo，避免复用旧地址的打包缓存。`10.0.2.2` 只适用于 Android 官方模拟器。

## 数据和失败处理

- 名单、标签和资料来自 TanStack Query，查询数据保存在内存中。
- 返回前台时刷新查询和会话；断网后保留已加载的数据，不提供离线写入队列。
- 备注保存失败时保留草稿并显示错误，恢复连接后可再次保存。
- 写操作进行中禁用重复提交，删除操作需要确认。
- 登录成功、退出登录和会话失效时清理上一会话的查询缓存。
- GitHub 限流按后端错误码显示重试时间；搜索在提交时请求，不逐字调用 API。

## 验证命令

```sh
pnpm run check
pnpm -F native run check-types
pnpm -F native run test
pnpm -F native exec expo export --platform android --output-dir /tmp/gitspace-android-export
```

## Android APK 下载发布

使用 EAS 的 `apk-release` 构建配置。它沿用 `izyk.gitspace` 的 EAS 远程签名，
自动递增 Android `versionCode`，并连接生产 API `https://admin.izyk.online`。
构建成功后，发布脚本从 EAS 取安装包，核对签名与版本，分段上传到私有 S3，
用条件写入发布版本文件，从 CloudFront 下载并比对文件，再更新下载页。

首次部署下载资源时，在仓库根目录执行：

```sh
aws cloudformation deploy --region us-east-2 --profile zyk-iam \
  --stack-name zyk-aws-admin-android-downloads \
  --template-file infra/android-release/template.yaml
```

每次发版时，先用有 Expo 项目权限的账号登录 EAS CLI，然后构建：

```sh
cd apps/native
eas build --platform android --profile apk-release --non-interactive
```

构建完成后复制 EAS Build ID，回到仓库根目录执行：

```sh
gitspace_build_id="替换成 EAS Build ID"
AWS_PROFILE=zyk-iam bash infra/android-release/publish.sh "$gitspace_build_id"
```

发布需要 AWS CLI、`jq`、`curl`、`shasum`、Java 及 Android SDK Build Tools。
如果 `aapt` 和 `apksigner` 不在 `PATH`，将 `ANDROID_BUILD_TOOLS` 设置为对应的
`build-tools/<版本>` 目录。可用 `EAS_CLI` 指定 EAS CLI 的完整路径。
替换签名证书时需核对应用的升级兼容性，并更新发布脚本中记录的公开证书指纹。

CloudFormation 的 `DownloadSiteUrl` 是稳定下载入口。每个 APK 保留独立链接，
下载页会指向成功发布的最新构建。同一个构建可重试发布。

# GitSpace for HarmonyOS

ArkTS 和 ArkUI 应用使用现有 GitSpace 账号及接口，支持邮箱注册、登录、个人名单、GitHub 搜索和收藏、编辑备注及标签、同步公开资料、移除记录和注销账号。会话凭据由鸿蒙 Asset Store 保存。

## 本地构建

使用华为官方 DevEco Studio 或 Command Line Tools 26.0.0 及以上版本。工程最低兼容版本设为 HarmonyOS 5.0.0（API 12），构建目标设为 26.0.0。使用 DevEco Studio 时可直接打开本目录。命令行构建使用工具自带的 SDK，建议使用 JDK 21。将命令行工具的 `bin` 加入 `PATH` 后构建。

```sh
cd apps/harmony
hvigorw assembleHap --mode module -p product=default -p buildMode=debug --no-daemon
```

调试包输出在 `entry/build/default/outputs/default/`。模拟器可安装未签名的调试包。要安装到真机，请在 DevEco Studio 为实际设备设置调试签名，再用 **Run** 安装。签名凭据和签名后的本地配置留在开发机。

正式发布的 App Pack 可从同一目录执行 `hvigorw assembleApp --mode project -p product=default -p buildMode=release --no-daemon` 构建，输出在 `build/outputs/default/`。未配置发布签名时，构建会输出 `harmony-default-unsigned.app`。

应用当前连接 `https://admin.izyk.online`。用预览环境验收时，将 `GitSpaceApi.ets` 中的 `GITSPACE_ORIGIN` 改为对应的 HTTPS 预览地址。正式打包前恢复生产地址。生产环境需先上线个人名单、隐私政策和注销功能。

## 发布与接入下载页

1. 用两个测试账号在鸿蒙真机上分别登录，验证名单隔离。检查搜索、收藏、修改备注和标签、注销及会话失效。
2. 在 AppGallery Connect 创建包名为 `online.izyk.gitspace` 的 HarmonyOS 应用，完成发布签名。包名以实际注册结果为准。
3. 在 DevEco Studio 生成签名的 App Pack（`.app`），上传 AppGallery Connect 并提交审核。上架后复制应用详情页链接。
4. 在 Web 的 `apps/web/src/app/download/page.tsx` 中为鸿蒙增加 `href`，并在真机上验证下载页可打开正确的应用详情。

[官方命令行构建指南](https://developer.huawei.com/consumer/en/doc/harmonyos-guides/ide-command-line-building-app/) · [DevEco Studio 发布指南](https://developer.huawei.com/consumer/en/doc/doccenter-deveco-studio/ide-publish-app)

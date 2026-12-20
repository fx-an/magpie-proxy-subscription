# 候选版安装、升级与移除

当前候选归档标为 `release-candidate`，版本为 `0.1.0-rc.1`。本文给出已经验证的本地安装方式，不代表正式版本已发布。本机及候选提交六个平台的官方 Magpie `0.1.6758` 隔离安装、原路径升级及移除均已通过，当前状态见[验收矩阵](acceptance-matrix.md)。

## 安装前

- 使用可信来源的插件归档，核对对应 SHA-256。当前候选归档由 `scripts/package-plugin.mjs` 生成，不会自动上传，包内含独立使用说明。
- 归档已包含固定 `yaml@2.9.1` 依赖及 ISC 声明，无须在解压目录运行 `npm install`。
- 需要 Bun 1.4.2 执行配对 CLI。可以使用 Magpie 已下载的对应运行时。本机 macOS 路径为 `$HOME/.cache/magpie/bun/1.4.2/magpie-bun`，自定义缓存目录或 `MAGPIE_BUN` 环境下应使用实际路径。
- 代理内核不随插件分发。只支持手动导入当前平台的固定官方 Mihomo v1.19.35 归档，页面会显示文件名、大小和 SHA-256 并重新验证。它不会自动下载、选择或启动。
- 插件只使用本机回环端口，不设置系统代理或 TUN。固定本地入口不保证公网出口 IP 永久不变。

## 首次本地安装

将归档解压到一个长期保留的绝对路径。以下以新安装目录为例，已有安装应保留原路径并按升级步骤操作。

```sh
install_dir="$HOME/Applications/magpie-proxy-subscription"
mkdir -p "$install_dir"
tar -xzf /absolute/path/to/verified-plugin.tgz -C "$install_dir"
plugin_dir="$install_dir/package"
magpie plugin add "$plugin_dir"
```

Magpie 将本地路径插件按其完整路径识别。后续 options、on、off 和 rm 命令都使用相同的 `"$plugin_dir"`。在本机验证中，仅传包名 `magpie-proxy-subscription` 会提示找不到插件。

新安装默认不创建 profile、不访问系统凭据、不启动服务或内核。需要使用功能时，在 Magpie 的插件 Options 中配置，或显式执行以下首次配置命令。

```sh
magpie plugin options "$plugin_dir" \
  '{"experimentalPageService":true,"profileEnabled":true,"runtimeEnabled":true,"accountsEnabled":true,"port":3477}'
```

该命令设置本插件的整个 options 对象。已有配置应先读取并保留实际端口和所需开关，不要用示例覆盖自己的配置。开关仅开放后台能力，不能替代独立配对授权，不会自动启动出口或抓取订阅。

## 使用与授权

打开 Magpie 的代理订阅页面。配置数据位于 Magpie 当前 settings 目录下的 `magpie-proxy-subscription/default`，与安装包分开保存，敏感字段加密。系统凭据保存 profile 密钥，页面不取得该密钥。

使用安装目录中的 `pair.mjs` 签发配对码。以下是 macOS 常见路径，XDG、自定义设置目录或其他端口应改为实际路径。

```sh
BUN="$HOME/.cache/magpie/bun/1.4.2/magpie-bun"
handoff="${XDG_CONFIG_HOME:-$HOME/.config}/magpie/magpie-proxy-subscription/page-service-3477.json"
"$BUN" "$plugin_dir/pair.mjs" "$handoff"
"$BUN" "$plugin_dir/pair.mjs" --manage "$handoff"
"$BUN" "$plugin_dir/pair.mjs" --operate "$handoff"
```

三个命令分别签发只读、配置管理及运行配对码，按当次需要选择执行。码两分钟内有效，会话十五分钟。配置管理和运行流程见[页面管理说明](page-management.md)。

账号代理另用[账号管理配对](page-accounts.md)。须先获得用户授予的原版 `admin local` 专用网关密钥，保存在私有目录中的独立私有文件，再由本机配对 CLI 读取。管理权限覆盖范围大于账号代理，插件不会自动创建该密钥。

## 原路径升级

1. 阅读候选版迁移和兼容性说明。当前原路径升级实验只覆盖相同数据库格式的两个合成开发包，不代表所有未来版本都可以直接回退。
2. 在运行配对页面停止调度器，再使用停止全部内核并释放持有权，等待完成。现有账号代理映射会保留，升级期间可能无法连接。需要恢复原代理时应另外预览和确认，原代理可能是继承或直连。
3. 关闭相关页面并停用插件，避免替换仍在运行的代码。

```sh
magpie plugin off "$plugin_dir"
```

4. 在另一个目录解压并校验新归档。保留旧包供核对，在插件停用后将新包移到原 `"$plugin_dir"` 路径。保留 Magpie settings 目录下的 profile、端口记录及系统凭据，不将其放入新包或覆盖。
5. 再启用同一路径。

```sh
magpie plugin on "$plugin_dir"
```

6. 重新打开页面、配对并读取状态。重新选择或启动出口、启动调度器均需明确操作，不会自动恢复运行。账号记录要求核对时先读回，不重放未知操作。

复制 `profile.sqlite` 不等同可迁移备份。已有后台加密备份恢复能力依赖原 profile 系统密钥，跨机器或丢失该密钥不能保证恢复。升级前应保留恢复材料，不删除系统凭据。未来 schema 已升级时，不要直接用旧包打开新数据库。

## 停用与移除

移除前先在账号页面读取实际状态。仍由插件托管的账号应预览并确认恢复原代理，再解除本地引用。外部修改或未知结果应保留现场并核对，不能强制覆盖。恢复可能重新跟随 Magpie 全局设置或直连，需用户明确接受。

随后停止调度器、停止全部内核并释放持有权，再停用和移除注册。

```sh
magpie plugin off "$plugin_dir"
magpie plugin rm "$plugin_dir"
```

本机官方 CLI 实验确认，移除本地路径插件注册会保留用户拥有的包目录及 profile 恢复数据。它不会自动解绑账号、撤销用户的管理密钥或删除系统凭据。核对所有引用已恢复后，再按用户意图单独撤销专用管理密钥和清理其独立文件。

## 失败与恢复

- 端口占用时先检查其他实例和本插件已有服务，不改用系统代理或任意地址。
- 密钥丢失、profile 不完整或未知运行持有权时保留原目录，不重建数据库，不猜 PID 或删除未知锁。
- 页面失联先查询同一回执，重启后没有回执时读取最新配置与加密未决记录，再明确决定下一步。
- 缺少原 profile 系统凭据时停止恢复操作。不要通过新建密钥掩盖旧数据解密失败。

## 本机证据

`test/package-install-isolated.mjs` 使用官方已安装 Magpie、全新临时 HOME 和设置目录，OS 沙箱拒绝真实 HOME 访问及所有出站网络。三个检查分别覆盖解压包首次注册且默认入口保持静默、原路径升级保留 options 与加密 profile、停用和移除保留用户文件及恢复数据。

首轮因误用包名设置本地路径插件而失败，修正为完整路径后重新完整通过。加入最终 manifest 选项示例后也已完整复跑。最终日志为 `runtime/package-install-isolated-final.log`，证据为 `runtime/package-install-proof.json`，原目录为临时目录 `mps-package-install-JCQpUq`。本实验未连接真实账号、真实订阅或内核，也没有验证迁移到不同 schema 的正式升级。

2026-12-20，候选提交 `71f5bf3` 的六平台运行 `50558227921` 全部成功。每个平台以固定官方程序安装候选包、原路径升级至合成 `rc.2` 并移除，三项断言均通过。Windows 使用 runner 临时配置和私有 ACL，Linux 使用临时配置，macOS 另有 OS 沙箱。完整日志为 `runtime/ci-rc-50558227921.log`。跨平台 CI 不能扩大为每个用户环境都已验收。

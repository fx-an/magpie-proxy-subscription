# Magpie Proxy Subscription

当前版本为 `0.1.0-rc.1`，尚未正式发布。它是独立维护的第三方插件。旧候选归档使用官方 Magpie `0.1.6758` 和 Bun `1.4.2` 验证。当前源码改为免密码管理页，旧归档字节保持原样，未将源码更新写入旧包。

## 功能和限制

- 导入包含 HTTP、SOCKS5 节点的受限 YAML、JSON、URI 列表或单层 Base64。支持解析嵌套手选组，出口使用固定节点快照。
- 管理订阅、显式或定时刷新，以及最多五条独立启用的出口。刷新目录不会替换现有出口快照。
- 账号绑定经原版正式 Management API 完成，需用户独立授予管理密钥。支持通过严格身份和配置检查的原生账号、API Key 及认证插件身份。显式模型选择、身份歧义和未知 DTO 会拒绝写入。
- 内核不随包分发。只接受当前平台固定官方 Mihomo `v1.19.35` 归档，文件名、大小和 SHA-256 在运行页面显示。
- 不修改系统代理或 TUN。插件出口失败时拒绝连接，Magpie 自身的账号池或供应商故障转移仍由 Magpie 控制。
- 运行前须明确启动。打开内嵌页或本机浏览器管理地址后自动连接，无需管理密码或初始化码。异常退出后保留运行持有权并拒绝自动接管，不能通过猜 PID 或删除未知锁恢复。
- 管理密钥的原版权限广于代理配置。账号操作前后会核对完整公开范围，仍应避免同时在原版界面或其他客户端修改同一供应商。未知保存结果先只读核对，不能重复提交。
- Claude 的原版保存可能同步其托管客户端代理环境，最后解绑时可能移除托管变量。恢复原代理也可能恢复继承或直连。

## 安装与首次配置

核对归档 SHA-256 后，将其解压到长期保留的绝对路径。包内已有运行依赖，无须执行网络安装。

```sh
install_dir="$HOME/Applications/magpie-proxy-subscription"
mkdir -p "$install_dir"
tar -xzf /absolute/path/to/verified-plugin.tgz -C "$install_dir"
plugin_dir="$install_dir/package"
magpie plugin add "$plugin_dir"
magpie plugin options "$plugin_dir" \
  '{"experimentalPageService":true,"profileEnabled":true,"runtimeEnabled":true,"accountsEnabled":true,"port":3477}'
```

命令中的 options 会替换本插件的整个配置。已有安装须保留实际端口及其他选项。Windows 应在自己的长期目录解压，并在 Magpie 中以完整路径注册和配置同一插件。插件默认所有功能关闭，不会自动抓取、启动出口或修改账号。

## 页面与操作

启用管理页面后，打开 Magpie 的代理订阅页面即可使用。无需设置管理密码、取得初始化码或记住登录。勾选“在浏览器中打开管理页面”选择本机浏览器入口，取消后在 Magpie 内使用。两种入口共享订阅和配置，分别维护页面连接。断开后点击“重新连接”，页面会重新打开并自动连接。

本机管理页信任能够访问本机服务的用户和程序。打开管理页即可获得插件已启用的配置管理能力，不提供同机不可信程序之间的权限隔离。请在可信电脑上使用。后台保留 Host、Origin、CSP、页面会话、HttpOnly Cookie 和 CSRF 校验。HTML 导航携带短期单次凭据，不向其他不透明来源开放读取，凭据不会进入 URL、插件选项或日志。

已有密码状态会在首次自动连接时迁移，清除旧密码校验值并撤销旧会话，保留订阅、打开方式、专用账号管理密钥及未完成授权记录。打开页面不会自动创建账号管理密钥、绑定账号、抓取订阅或启动出口。旧候选归档不包含此源码更新。

页面右上角问号集中提供双入口、重新连接及访问范围说明，支持 Esc 关闭并返回原按钮。账号管理权限范围与确认保留在操作位置。

在“连接 Magpie 账号管理”区域勾选确认后，后台通过官方 CLI 创建并安全保存插件专用密钥。该密钥禁止模型和 MCP，授予 `admin local`，其权限包含供应商、账号和网关密钥管理。连接本身不会绑定账号或启动出口。结果未知时先只读核对或清理，断开前先恢复原代理并解除本地绑定，后台只撤销归属明确的专用密钥。账号代理变更继续要求预览和确认，不再重复输入密码。

兼容模式保留一次性配对工具，正常免密码管理页无需使用。打开 Magpie 的代理订阅页面。使用 Bun 1.4.2 运行包内 `pair.mjs`。以下为 macOS 常见位置，其他系统或自定义 XDG 配置应使用自己的真实路径。

```sh
BUN="$HOME/.cache/magpie/bun/1.4.2/magpie-bun"
handoff="${XDG_CONFIG_HOME:-$HOME/.config}/magpie/magpie-proxy-subscription/page-service-3477.json"
"$BUN" "$plugin_dir/pair.mjs" "$handoff"
"$BUN" "$plugin_dir/pair.mjs" --manage "$handoff"
"$BUN" "$plugin_dir/pair.mjs" --operate "$handoff"
```

按当次需要选择一个命令。它们分别签发只读、配置管理和运行配对码，码两分钟有效，会话十五分钟。配置管理用于添加订阅和固定出口，运行配对用于导入并选择内核、启停出口和调度器。绑定账号前先确认所选出口已按需运行。

Magpie 重载或升级时，新旧宿主可能短暂并存。管理服务仅对同一回环端口的 `EADDRINUSE` 最多等待 5 秒重试。持续占用、权限不足及其他监听失败会保留经过筛选的错误码，不改用其他端口，也不连接占用该端口的其他服务。

高级配对的账号管理另用用户提供的专用 `admin local` 网关密钥。将该密钥单独保存在当前用户私有目录的独立私有文件中，文件只含一条密钥。不要把整份 Magpie 密钥配置交给插件，也不要把密钥写入 options、命令行参数或 URL。

```sh
"$BUN" "$plugin_dir/pair.mjs" --accounts "$handoff" \
  http://127.0.0.1:3425 /absolute/private/credentials/admin.key
```

此高级入口仅提供配对码及短期会话，用户提供的管理密钥只留后台当前会话内存，由用户维护。供应商 ID 与完整公开账号标识必须准确，API Key 使用公开 KeyID。先读取、保存草稿、预览，再确认绑定。绑定不会启动出口。

## 升级、移除和恢复

升级前停止调度器，停止全部内核并释放持有权，然后停用插件。解压并核对新包后，在原插件路径替换包目录，再启用并打开管理页面。保留旧包与恢复材料，未来 schema 升级后不能直接用旧包打开新数据库。已验证的安装升级实验使用相同 schema 的合成候选包。

移除前读取实际账号状态，预览并确认恢复原代理，解除本地引用。外部更改或未知结果须保留现场核对。随后停止调度器、停止全部内核并释放持有权，再执行下列命令。

```sh
magpie plugin off "$plugin_dir"
magpie plugin rm "$plugin_dir"
```

移除注册会保留用户包目录、加密 profile 和恢复数据，不会自动解绑、撤销专用管理密钥或删除系统凭据。敏感配置依赖原 profile 系统凭据，缺失时应停止恢复，不能新建密钥来掩盖解密失败。Linux 需可用的 Secret Service。

MIT 许可见 `LICENSE`，YAML ISC 和单独管理的 Mihomo 来源见 `THIRD_PARTY_NOTICES.md`。完整源代码和逐项验收记录位于 `fx-an/magpie-proxy-subscription` 仓库。`DISTRIBUTION.json` 标记候选阶段并列出文件摘要，不表示已经发布或适用于所有账号状态。

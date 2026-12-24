# 安装、升级与移除

`0.1.0-rc.2` 已在 GitHub 预发布，`0.1.0-rc.3` 已发布到 npm 并通过真实来源隔离安装。快捷安装及 npm 分发改造已合入 main，旧 GitHub 归档和标签保持原样。详细状态见 [npm 发布记录](npm-release-validation.md)。旧 `rc.1` 手工配对流程保留在 Git 历史及高级配对文档中。

## 快捷安装（推荐）

打开 Magpie **插件 → 添加插件**，输入 `github:fx-an/magpie-proxy-subscription`，点击安装。喜欢命令行也只需一条命令，macOS、Linux、Windows 使用相同来源：

```sh
magpie plugin add github:fx-an/magpie-proxy-subscription
```

随后打开 **插件 → 代理订阅**；看不到入口时刷新 Magpie 窗口。Magpie 使用自带的 Bun 安装插件及依赖，不需要另装 Node.js、手工解压或执行 `npm install`，首次可能需要 Magpie 下载 Bun。

新版在没有保存选项时直接开启页面、配置、运行与账号能力，无需先填写四个布尔开关。开启能力不等于授权账号：首次连接仍须明确确认；没有既有配置时不会下载内核、抓取订阅、启动代理或修改账号。旧安装中明确设置的 `false` 继续保留，不自动覆盖。

GitHub 方式跟随仓库源码，现有 `v0.1.0-rc.2` 标签不含此次改造，不应给快捷命令附加这个旧标签。npm 可使用 `npm:magpie-proxy-subscription@next`，或固定为 `npm:magpie-proxy-subscription@0.1.0-rc.3`。当前尚无稳定版，首次建包额外生成的 latest 也指向 rc.3。

## 离线归档安装（含已发布 rc.2）

- 取得可信来源的归档和完整 SHA-256，核对后解压。
- 保留解压目录，Magpie 以完整路径识别插件。归档已含 YAML 依赖，不需要 `npm install`。
- 正常页面使用 Magpie 自带的 Bun，无需自行运行 `pair.mjs`。
- 内核不随包分发，可在页面下载固定 Mihomo `v1.19.35` 或离线导入。
- Linux 需已解锁且可用的 Secret Service。已有系统凭据不可用时不能通过新建密钥或数据库掩盖故障。

### macOS 与 Linux

先将计算出的完整 SHA-256 与可信来源给出的校验值比对，再解压。

```sh
archive="/absolute/path/to/verified-plugin.tgz"
shasum -a 256 "$archive"
install_dir="$HOME/Applications/magpie-proxy-subscription"
mkdir -p "$install_dir"
tar -xzf "$archive" -C "$install_dir"
plugin_dir="$install_dir/package"
magpie plugin add "$plugin_dir"
```

Linux 没有 `shasum` 时可用 `sha256sum`。macOS CLI 不在 PATH 时，使用 `/Applications/magpie.app/Contents/MacOS/magpie`。其他安装位置使用实际官方可执行文件。

**仅旧 rc.2 归档或明确关闭过能力的旧安装**需要在 Magpie 插件选项中启用页面、配置、运行及账号四个开关：`experimentalPageService`、`profileEnabled`、`runtimeEnabled`、`accountsEnabled`。新版源码构建的归档无需这一步。不要用示例 `plugin options` 整体覆盖已有端口或其他选项。

### Windows

PowerShell 新安装示例，替换实际归档和官方 `magpie.exe` 路径。

```powershell
$archive = 'C:\Downloads\verified-plugin.tgz'
Get-FileHash -Algorithm SHA256 -LiteralPath $archive
$installDir = Join-Path $HOME 'Applications\magpie-proxy-subscription'
New-Item -ItemType Directory -Force -Path $installDir | Out-Null
tar.exe -xzf $archive -C $installDir
$pluginDir = Join-Path $installDir 'package'
magpie.exe plugin add $pluginDir
```

核对 SHA-256 后再执行解压。旧归档按上文在图形选项中开启四个能力，新版源码归档直接打开页面。默认端口 `3477`，只在端口冲突时改为空闲端口。

后续启用、停用、配置与移除使用同一个完整 `$pluginDir`，不要只传包名。

## 首次配置

1. 打开 Magpie「代理订阅」，自动连接，无需管理密码、初始化码或手工配对。
2. 在「代理」中添加 HTTPS 订阅，名称可留空自动获取。查看导入详情与节点。
3. 点击订阅区「测试连接」验证节点。测试结果不代表模型业务已验收。
4. 在「账号配置」中连接账号管理，阅读并勾选授权，后台通过官方 CLI 创建专用 `admin local` 密钥，禁止模型和 MCP。
5. 选择账号与节点后保存，首次按提示下载内核并继续分配。无法访问 GitHub 时展开离线导入。
6. 如需默认代理，在「代理」页设置。已有独立账号和供应商代理保持优先。

授权连接本身不绑定账号，选择节点保存才准备代理和保存账号。未知配置或身份不满足条件的账号只读。右上角设置可选择本机浏览器或内嵌页，问号内提供帮助。

## 升级

### GitHub 安装

在 Magpie 插件页更新本插件，或使用 `magpie plugin update` 检查所有插件更新。升级前仍须按下文保留恢复材料并停止调度器与内核；升级可能中断代理连接。配置位于 Magpie settings 下，独立于安装目录，不用重新添加订阅或授权账号。

已有本地路径安装优先继续原路径升级。切换安装来源前先停用旧插件，并确认 Magpie 最终只注册一份「代理订阅」；不要同时运行两份副本。

### 本地路径安装

1. 阅读新版本说明，保留旧插件包和恢复材料，确认原系统凭据可用。配置数据位于 Magpie settings 下的 `magpie-proxy-subscription`，不得用新包覆盖。
2. 停止调度器、全部内核并释放运行权。账号映射仍保留，维护期间可能无法连接。
3. 关闭页面并执行 `magpie plugin off "$plugin_dir"`。
4. 在独立目录校验和解压新包，保留旧包，将新 `package` 放回原插件路径。
5. 执行 `magpie plugin on "$plugin_dir"`，重开页面核对账号、默认代理及运行状态。

已确认且仍启用的账号出口及匹配默认代理会恢复，草稿、冲突、停用和未决结果不会自动启动。恢复不重放账号保存。

当前 schema 为 10。安装升级实验覆盖相同 schema 的合成候选包。跨 schema 回退未全面验收，不能用 `rc.1` 直接打开新库。SQLite 副本不能替代原系统凭据，也不等同跨机器可恢复备份。

旧 v1 运行记录无法仅凭新版系统锁证明旧进程已退出。出现 `RUNTIME_OWNER_UNAVAILABLE` 时保留目录，核对旧后台与内核退出情况后排查，不能删除锁绕过判断。

## 停用与卸载

1. 读回账号配置，确认恢复所有托管账号的原代理并解除引用，原值可能为继承或直连。
2. 在「代理」页恢复原默认代理并确认结果。外部更改或未知结果先核对，不强行覆盖。
3. 在设置中断开账号管理，后台只撤销归属明确的插件专用密钥。有绑定或未决结果时先处理。
4. 停止调度器、全部内核并释放运行权，停用并移除同一路径。

```sh
magpie plugin off magpie-proxy-subscription
magpie plugin rm magpie-proxy-subscription
```

上面适用于 GitHub 安装，本地路径安装用原 `$plugin_dir` 替换包名。移除注册不会自动恢复账号或撤销授权；加密配置与系统凭据保留，本地路径安装还保留原包目录。确认无引用后再单独决定数据清理，不能先删数据再恢复账号。

## 失败恢复

- 页面加载失败时先重开页面，检查端口与本机服务。旧安装如明确关闭过能力，需在插件选项重新开启。重载期间相同端口占用最多等待五秒，不自动接入其他服务。
- 订阅失败查看具体原因，上次成功目录与固定出口保留。
- 结果未知时查原回执或读回未决记录，不重复提交。
- 系统凭据、数据库或运行记录异常时保留现场，不重建数据库、不猜 PID、不删锁。
- 反馈版本、系统架构、步骤和脱敏错误码，移除订阅令牌、服务器和凭据、账号标识、密钥与个人路径。

## 验证方式

`test/package.test.mjs` 验证根目录包的真实打包结果、嵌套资源与依赖解析，并在临时目录以未设置能力选项的状态打开页面，检查无系统凭据访问、无账号授权、无内核下载。`test/package-install-isolated.mjs` 使用全新临时 HOME、设置目录和解压包运行官方 CLI，验证免选项注册、显式关闭仍有效、同路径升级保留 options 与加密 profile、移除保留用户文件。macOS 另有 OS 沙箱拒绝日常 HOME 和出站网络。测试不访问真实账号或订阅；本地打包与目录注册不等同远程 GitHub 拉取已经验收。

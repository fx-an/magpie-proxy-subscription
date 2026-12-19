# Magpie Management API 适配器

本适配器调用原版 Magpie 的正式接口 `/v1/magpie/admin/`。它不使用页面 SDK、插件页面配对码、Codex 登录 token 或账号系统钥匙串内容。

## 为什么需要网关密钥

原版 Magpie 在本机 `0.1.6758` 的 `GET /v1/magpie/admin/providers` 无授权请求返回 `401 admin_key_required`。响应要求调用者携带一个可以管理 Magpie 的网关密钥。原版提供的授权命令是：

```sh
magpie gateway-key admin <id> local
```

`local` 限制调用来源为本机。插件页面会话只授权插件自己的服务，不能替代这个密钥。适配器不创建密钥，也不把密钥放进页面选项或浏览器请求。

## 适配器边界

`plugin/src/magpie-admin.mjs` 当前实现 Codex 原生订阅的后台读回和受限代理保存。它还没有接入产品页面、加密绑定记录或绑定生命周期。

- 只接受 loopback HTTP 或 HTTPS 地址。
- 只调用 `GET /providers` 和 `POST /provider/save`。
- 账号身份来自公开 `account.logins[].user`，按原版代理键规则做 lower 和 trim。要求登录身份唯一、启用且 active。不会读取或返回账号 token。
- 拒绝重复、暂停、过期、缺失或不可选择的登录身份。
- 拒绝未知公开字段、非空 `chosen`、未知代理 map 键、非小写代理 map 键和非规范代理值。
- 保存前重新读取供应商并比较完整公开配置范围和目标账号当前代理值。发生变化时拒绝保存。
- 保存请求只发送 `id` 和 `accountProxies`。Magpie 公开 DTO 的 `models` 是可用模型目录，不是用户已选模型。依照原版保存处理器对省略字段的保留规则，避免提交或重置模型、代理商账号、限额和其他设置。
- 只允许插件生成的 `http://magpie:<auth>@127.0.0.1:<port>` 代理值，恢复继承时只删除目标账号的映射。
- 保存后重新读取并返回脱敏观察结果。未知或冲突不会自动重试或回滚。

完整的加密绑定记录、待核对操作和恢复规则仍由 `store.mjs` 负责。适配器的保存调用需要在绑定记录进入 `applying` 后执行，之后必须用新鲜读回调用 `resolveBindingOperation`。

## 当前验证

`test/magpie-admin.test.mjs` 使用固定合成 Management API 响应通过五项测试，覆盖唯一身份、最小写入字段、只删除目标映射、畸形 DTO 拒绝和保存前冲突拒写。分发归档的三项测试也通过。

本机 `anfengx@gmail.com · Team` 已通过适配器只读确认存在、active、可选，账号级代理当前为继承。曾按授权创建临时 `admin local` 密钥并尝试一次绑定。写请求失败，适配器没有保留服务端错误正文。紧接着的独立读回仍为继承，确认账号配置没有改变。随后已删除临时管理密钥和本机临时文件。

该失败不代表真实绑定或恢复验收通过。为避免重放真实账号写入，本轮没有再次尝试。下一步要先在隔离的 Magpie 配置上用本机真实 Management API 还原并排查保存拒绝原因，再完成真实账号绑定、读回和恢复。插件页面、加密绑定记录和绑定操作还没有接线，不能发布。

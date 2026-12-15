# 兼容性证据的含义与缺口

状态：**源审计记录，不是最低版本或发布支持声明。** 2026-12-15。

## 已知的测试基线

P0 使用官方固定归档 `d4ac6cbfb02321df7bcb1f2f4dc88d2eca110bcf`，归档 SHA-256 为 `26d762f18e75280640f3a8943781d26a889d15b58266030ca0be2794d39108a3`。根在 P0-E 中对比全部 14,240 个归档普通文件，缓存 stock 源码均字节相同；Go overlay 只增加测试文件，不替换 stock handler 或模块。

因此可以说“这个固定源码及明确测试环境中的某些路径已经验证”。不能说“用户安装的旧版本已兼容”“所有更新版本都兼容”，也不能只凭某个公开 JSON schema 相同就认证整个保存语义相同。

## 普通版本字符串不是源码认证

- stock [main.go](https://github.com/yetone/magpie/blob/d4ac6cbfb02321df7bcb1f2f4dc88d2eca110bcf/main.go#L14-L16) 的 version 默认 dev，可通过构建 ldflags 设置。
- 网关现有 [GET /api/hello](https://github.com/yetone/magpie/blob/d4ac6cbfb02321df7bcb1f2f4dc88d2eca110bcf/internal/gateway/gateway.go#L1373-L1375) 返回 name/version 字符串，不含源码 SHA、dirty 状态或构建证明。
- 已审查的 [管理 API 白名单](https://github.com/yetone/magpie/blob/d4ac6cbfb02321df7bcb1f2f4dc88d2eca110bcf/internal/gui/admin.go#L39-L57) 未暴露独立 build/source identity 入口；插件页面 SDK 的主题/上下文/service 也不是构建身份声明。
- [engines.magpie](https://github.com/yetone/magpie/blob/d4ac6cbfb02321df7bcb1f2f4dc88d2eca110bcf/internal/plugin/needs.go#L11-L27) 是最低版本机制，非完整行为探针；dev 构建也不会因版本门禁被拒绝。不能把 manifest 能加载当作账号写入安全证明。

这些是当前现有路径的审计结果，不是声称任何操作序列都不可能取得更完整的构建信息。首版不新增上游 API，也不靠字符串冒充加密证明。

本轮另只读查询了 [官方 v0.1.6497 发布元数据](https://api.github.com/repos/yetone/magpie-releases/releases/482557002)：2026-12-15 发布，列出平台资产及 SHA256SUMS/签名，但其普通 release body/asset metadata 未直接命名本项目已审查的 d4ac6cbf 完整 SHA。这里只能记录“该发布存在”，不能推断它等同测试源码或把它填作最低版本。没有下载、安装或运行该 Magpie 资产；也没有据此断言其他证明路径不存在。

## 支持版本放行还需要什么

1. 将选定官方发布版本/平台资产与审查源码建立可核对的映射，并在独立临时环境验证实际加载与受支持操作。未知或自行修改的构建不能被顺手称为已经验证。
2. 正式设计区分“检测到版本/能力”“该版本已测试”“当前账号状态可准入”三层。严格 schema 拒绝未知字段只能发现一部分变化，不是未来行为兼容性保证。
3. 版本或模式变化后重新核对，不能沿用过期“配置已核对”；错误/不确定不重试可能已提交的操作，也不为了继续工作更改用户模型/隔离模式。
4. 在上述结果形成前，保留最低 release/支持矩阵待定。项目所有者允许补齐固定 Go 构建缓存，不等于允许安装或升级用户现有 Magpie。

当前相关门禁及实际结果见 [验收矩阵](acceptance-matrix.md)、[P0-E](p0-e-findings.md)、[设计提案](design.md#5-平台和兼容性)。

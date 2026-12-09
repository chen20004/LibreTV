# LibreTV Open Media Adapter（实验版）

## 接口

部署后，点播源 API 地址填写：

`https://你的 Netlify 域名/api/open-media`

接口兼容 LibreTV 当前 Apple CMS 采集站调用方式：

- 探活/搜索：`?ac=videolist&wd=关键词&pg=1`
- 详情：`?ac=videolist&ids=ia_...`

## 添加步骤

1. 将本目录源码提交到 `chen20004/LibreTV` 的目标分支。
2. 等 Netlify 完成部署。
3. 打开网站 → 设置 → 源管理 → 点播源 → 添加 API。
4. 名称填写 `Internet Archive（开放授权）`。
5. API 地址填写 `https://你的 Netlify 域名/api/open-media`。
6. 详情页地址留空，成人内容源不要勾选。
7. 添加后点击闪电图标测试；再搜索一个明确的经典电影英文片名进行验证。

## 当前范围和限制

- 首版只接 Internet Archive，不包含 PeerTube / Wikimedia。
- 只收录元数据中明确标注 Creative Commons 或 Public Domain 授权、并且存在 MP4/M4V/WebM/OGV 视频文件的条目。
- 不包含商业院线片、热门国产剧或 Netflix 等商业平台片库。
- 返回 Internet Archive 原始文件直链，不代理或转存视频。
- 上游资源可能撤下、限流或在特定网络环境不可用；请逐条检查原始条目和许可条件。

## 测试 URL

- 搜索：`https://你的域名/api/open-media?ac=videolist&wd=night%20of%20the%20living%20dead&pg=1`
- 详情：从搜索 JSON 的 `list[0].vod_id` 取 ID，访问 `?ac=videolist&ids=该ID`

搜索结果可能为空；这不代表接口格式错误。点播源管理的探活使用 `wd=test`，如果返回 HTTP 200 且 JSON 含 `list`，即通过接口格式探活。

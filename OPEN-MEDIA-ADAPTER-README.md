# LibreTV Open Media Adapter v2

`/api/open-media` 保持原路径与 Apple CMS 兼容参数，v1.1 的 `ia_` 影片 ID 仍可读取。

## 当前接入源

| 来源 | 资源类型 | 播放方式 | 授权策略 |
|---|---|---|---|
| Internet Archive | 电影、纪录片及视频 | MP4/M4V/WebM/OGV 直链 | 只接受明确标注 CC / Public Domain 的条目；排除 no-audio 文件名 |
| PeerTube / SepiaSearch | 创作者视频、独立电影、纪录片、节目 | 优先 HLS，其次 MP4/WebM | 只接受 PeerTube licence ID 2/3/4/8（BY、BY-SA、BY-ND、CC0/PD）；排除 NC 许可 |
| Wikimedia Commons | 公共文化影像、历史视频、开放视频 | MP4/WebM/OGV 直链 | 必须有可识别的 CC / Public Domain 机器可读许可 |
| YouTube Data API（可选） | 官方频道公开视频、节目、电影片段 | YouTube 官方 no-cookie iframe | 只检索允许嵌入的视频；不提取或代理 YouTube 媒体文件 |

YouTube 需要在 Netlify 环境变量配置 `YOUTUBE_API_KEY` 才启用。未配置时会自动跳过，不影响其他来源。YouTube Data API 的 search.list 有独立的每日配额限制；默认项目额度有限，适合低频个人搜索。

## 接口格式

- 搜索：`/api/open-media?ac=videolist&wd=关键词&pg=1`
- 详情：`/api/open-media?ac=videolist&ids=ia_...`、`pt_...`、`wm_...` 或 `yt_...`
- 探活：`/api/open-media?ac=videolist&wd=test`

旧 v1.1 的 `ia_` ID 编码格式保持兼容。搜索结果按提供方隔离失败：某个上游超时或限流，不会让其他上游结果整体丢失。响应 `msg` 会列出本次不可用的提供方。

## YouTube 配置

1. 在 Google Cloud Console 创建项目并启用 YouTube Data API v3。
2. 创建 API Key，并按 Google 建议限制 API 和来源。
3. 在 Netlify → Site configuration → Environment variables 添加 `YOUTUBE_API_KEY`。
4. 触发重新部署。

YouTube 播放通过官方 iframe，LibreTV 对 `youtube-nocookie.com/embed/VIDEO_ID` 使用 iframe 展示；其他视频继续使用原 ArtPlayer/hls.js 播放链路。

## 部署步骤

1. 将完整源码更新到 `chen20004/LibreTV` 的 `main` 分支。
2. 等 Netlify 自动部署完成。
3. 原有点播源不需要改地址，仍填写 `https://你的域名/api/open-media`。
4. 测试搜索、详情，并分别验证 MP4/HLS 与 YouTube 官方嵌入播放。

## 重要范围说明

- 这是合法开放媒体聚合器，不是商业影视版权库。不能保证收录热门国产剧、院线电影、Netflix/腾讯/爱奇艺/优酷等付费内容。
- TMDB/TVmaze 等资料库只能提供标题、海报、演员和分集元数据，不提供正片播放授权或视频地址；本版本不把它们伪装成播放源。
- PeerTube 的许可字段由上传者声明，适配器按声明筛选并保留来源链接，但不代表平台替上传者完成版权审查。使用者仍应检查原视频页面与许可条件。
- Wikimedia Commons 的授权信息依赖文件页机器可读元数据；缺少许可信息的文件会被跳过。
- YouTube 仅使用官方嵌入播放，不提取视频流、不绕过地区限制、年龄限制、会员限制或 DRM。部分视频可能禁用嵌入、下架或在特定地区不可用。
- 各公共服务可能限流、调整 API 或撤下内容；搜索结果与播放可用性会随时间变化。

## 官方文档

- PeerTube REST API：<https://docs.joinpeertube.org/api-rest-reference.html>
- SepiaSearch：<https://sepiasearch.org/>
- Wikimedia Action API / Imageinfo：<https://www.mediawiki.org/wiki/API:Imageinfo>
- YouTube Data API：<https://developers.google.com/youtube/v3>
- YouTube iframe player：<https://developers.google.com/youtube/iframe_api_reference>

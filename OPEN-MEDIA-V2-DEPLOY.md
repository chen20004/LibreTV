# LibreTV Open Media v2 部署说明

## 本次变更

- `/api/open-media` 原路径不变，继续兼容 LibreTV 点播源管理。
- 保留 v1.1 Internet Archive `ia_` 资源 ID。
- 新增 PeerTube/SepiaSearch 与 Wikimedia Commons 可播放视频检索。
- 新增可选 YouTube Data API 官方嵌入播放；不配置密钥时自动关闭。
- 播放页识别严格限定的 `youtube-nocookie.com/embed/{11位ID}` 地址并使用 iframe；MP4/HLS 仍由原播放器处理。

## 更新仓库

1. 解压完整 ZIP。
2. 将解压后的项目文件更新到 `chen20004/LibreTV` 的 `main` 分支（不要把 ZIP 文件本身提交到仓库）。
3. 等 Netlify 自动部署成功。
4. LibreTV 中原点播源地址保持：`https://sparkly-selkie-ed8c2c.netlify.app/api/open-media`。

## 可选启用 YouTube

如果希望搜索官方频道的免费公开视频并通过 YouTube 官方播放器观看：

1. 在 Google Cloud Console 创建项目。
2. 启用 YouTube Data API v3。
3. 创建 API Key，并限制只能调用 YouTube Data API v3。
4. 在 Netlify 网站环境变量中新增 `YOUTUBE_API_KEY`。
5. 重新部署。

YouTube 搜索配额由 Google 项目控制；默认额度较低，不适合高频全站搜索。视频是否可嵌入、是否在你所在地区可播放，仍由上传者和 YouTube 决定。

## 部署后测试

- 探活：`/api/open-media?ac=videolist&wd=test`
- PeerTube：`/api/open-media?ac=videolist&wd=creative%20commons`
- Wikimedia：`/api/open-media?ac=videolist&wd=historical%20film`
- Archive：`/api/open-media?ac=videolist&wd=night%20of%20the%20living%20dead`

从搜索结果 JSON 复制 `list[n].vod_id`，调用 `/api/open-media?ac=videolist&ids=...` 测试详情。注意某些搜索词没有开放许可视频是正常的，不代表接口故障。

## 验收标准

- 每个上游独立失败；某个源 429/超时不应阻断其他来源。
- 详情必须返回真实 HTTPS 视频地址或官方 YouTube iframe 地址。
- 逐条检查授权和原始页面；PeerTube 许可是上传者声明，不能视为平台对版权的保证。
- 不能将 TMDB、TVmaze 等资料 API 的海报或详情误认为正片资源。

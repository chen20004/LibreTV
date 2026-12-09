# Open Media Adapter Changelog

## v2.0.0

- 保留 `/api/open-media` Apple CMS 接口路径与 v1.1 Internet Archive `ia_` ID 格式。
- 新增 PeerTube SepiaSearch 聚合搜索；详情时回源获取 HLS 或直链文件。
- 新增 Wikimedia Commons 视频文件搜索，并校验机器可读授权。
- 新增可选 YouTube Data API 搜索；只使用官方可嵌入播放器，不提取视频文件。
- LibreTV 播放页增加 YouTube no-cookie iframe 分支，其他资源仍走 ArtPlayer/hls.js。
- 上游采用独立失败隔离，单一提供方超时或限流不影响其他来源。
- 过滤明确的无声文件名；PeerTube 默认排除非商业许可变体。

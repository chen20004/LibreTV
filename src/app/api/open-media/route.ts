import { NextResponse } from 'next/server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * LibreTV Open Media Adapter v2
 * Apple CMS compatible aggregator. Sources:
 * - Internet Archive: explicit CC / public-domain metadata + direct media file
 * - PeerTube SepiaSearch: explicit reusable CC / public-domain licence + direct HLS/file
 * - Wikimedia Commons: video file + machine-readable CC / public-domain licence
 * - YouTube Data API: optional official embeddable player (requires YOUTUBE_API_KEY)
 *
 * This adapter does not resolve DRM, bypass paywalls, or turn catalogue metadata
 * into playback URLs. YouTube results are played in YouTube's official iframe.
 */

const IA_ADVANCED_SEARCH = 'https://archive.org/advancedsearch.php';
const IA_METADATA = 'https://archive.org/metadata/';
const IA_DOWNLOAD = 'https://archive.org/download/';
const PEERTUBE_SEARCH = 'https://sepiasearch.org/api/v1/search/videos';
const COMMONS_API = 'https://commons.wikimedia.org/w/api.php';
const YOUTUBE_API = 'https://www.googleapis.com/youtube/v3';
const PAGE_SIZE = 8;
const MAX_PAGE = 20;
const REQUEST_TIMEOUT_MS = 4_000;
const UA = 'LibreTV-OpenMediaAdapter/2.0 (personal non-commercial media discovery)';

type JsonRecord = Record<string, unknown>;
interface IASearchDoc { identifier?: string; title?: string; year?: string | number; creator?: string | string[]; description?: string | string[]; licenseurl?: string; }
interface IAMetadataResponse { metadata?: JsonRecord; files?: JsonRecord[]; }
interface Candidate { identifier: string; title: string; year?: string; creator?: string; description?: string; licenseurl?: string; }

function jsonError(message: string, status: number) {
  return NextResponse.json({ code: 0, msg: message, list: [] }, { status });
}
function asText(value: unknown): string | undefined {
  if (typeof value === 'string' && value.trim()) return value.trim();
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  if (Array.isArray(value)) return value.map(asText).filter(Boolean).join(' / ') || undefined;
  return undefined;
}
function cleanText(value: unknown, max = 1200): string | undefined {
  const text = asText(value)?.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
  return text ? text.slice(0, max) : undefined;
}
function isOpenLicense(value: unknown): boolean {
  const license = asText(value)?.toLowerCase();
  if (!license) return false;
  if (/creativecommons\.org\/licenses\/by-nc(?:-|\/)|\bcc\s*-?by-nc\b|\bby-nc\b/i.test(license)) return false;
  return license.includes('creativecommons.org/licenses/') ||
    license.includes('creativecommons.org/publicdomain/') ||
    /\b(public domain|cc0|cc by|cc-by|cc by-sa|cc-by-sa)\b/i.test(license);
}
function isAllowedPeerTubeLicense(value: unknown): boolean {
  // PeerTube licence IDs: 2 BY, 3 BY-SA, 4 BY-ND, 8 CC0/Public Domain.
  // Exclude non-commercial variants (5-7) from this general-purpose feed.
  const raw = value && typeof value === 'object' ? (value as { id?: unknown }).id : value;
  const id = Number(raw);
  return [2, 3, 4, 8].includes(id);
}
function safeId(prefix: string, value: string): string {
  return `${prefix}_${Buffer.from(value, 'utf8').toString('base64url')}`;
}
function decodeId(raw: string, prefix: string): string | null {
  if (!raw.startsWith(`${prefix}_`)) return null;
  const encoded = raw.slice(prefix.length + 1);
  if (!/^[A-Za-z0-9_-]{1,1200}$/.test(encoded)) return null;
  try { return Buffer.from(encoded, 'base64url').toString('utf8') || null; } catch { return null; }
}
async function fetchJson<T>(url: string, headers: Record<string, string> = {}): Promise<T> {
  const response = await fetch(url, {
    headers: { Accept: 'application/json', 'User-Agent': UA, ...headers },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    cache: 'no-store',
  });
  if (!response.ok) throw new Error(`上游 HTTP ${response.status}`);
  return response.json() as Promise<T>;
}
async function mapWithConcurrency<T, R>(items: T[], concurrency: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (true) { const index = next++; if (index >= items.length) return; results[index] = await fn(items[index]); }
  }));
  return results;
}
function categoryFor(title: string, description = ''): string {
  const text = `${title} ${description}`.toLowerCase();
  if (/综艺|真人秀|脱口秀|游戏节目|variety show|reality show|talk show|game show/.test(text)) return '开放授权综艺';
  if (/电视剧|剧集|第\s*\d+\s*集|season\s*\d|episode\s*\d|tv series|web series/.test(text)) return '开放授权剧集';
  if (/纪录片|documentary/.test(text)) return '开放授权纪录片';
  return '开放授权电影/视频';
}
function mediaUrlOkay(value: unknown): value is string {
  if (typeof value !== 'string' || !/^https:\/\//i.test(value)) return false;
  try { const u = new URL(value); return !u.username && !u.password; } catch { return false; }
}

// Chinese aliases are intentionally conservative; unknown terms are searched as-is.
const SEARCH_ALIASES: Record<string, string[]> = {
  '活死人之夜': ['Night of the Living Dead', 'Night of the Living Dead 1968'],
  '活死人之夜 1968': ['Night of the Living Dead', 'Night of the Living Dead 1968'],
  '不死族': ['Night of the Living Dead'],
};
function searchTerms(keyword: string): string[] {
  const normalized = keyword.trim().toLocaleLowerCase();
  const aliases = Object.entries(SEARCH_ALIASES).filter(([key]) => key.toLocaleLowerCase() === normalized).flatMap(([, values]) => values);
  return [...new Set([keyword.trim(), ...aliases].filter(Boolean))];
}
function displayTitle(keyword: string, title: string): string {
  const normalized = keyword.trim().toLocaleLowerCase();
  const hasAlias = Object.entries(SEARCH_ALIASES).some(([key]) => key.toLocaleLowerCase() === normalized);
  return hasAlias && !title.toLocaleLowerCase().includes(normalized) ? `${keyword.trim()}（${title}）` : title;
}

// ---------------- Internet Archive ----------------
function pickIAFile(files: JsonRecord[] = []) {
  const list = files.map((f) => ({ name: asText(f.name), format: asText(f.format), size: Number(f.size || 0) }))
    .filter((f) => {
      if (!f.name || f.size <= 0 || /no[-_ ]?audio|silent[-_ ]?video/i.test(f.name)) return false;
      return /\.(mp4|m4v|webm|ogv)$/i.test(f.name) || /mpeg4|mpeg-4|h\.264|webm|ogg video/i.test(f.format || '');
    });
  list.sort((a, b) => {
    const rank = (name: string) => /\.(mp4|m4v)$/i.test(name) ? 0 : /\.webm$/i.test(name) ? 1 : 2;
    return rank(a.name || '') - rank(b.name || '') || b.size - a.size;
  });
  return list[0];
}
async function getIA(identifier: string) { return fetchJson<IAMetadataResponse>(`${IA_METADATA}${encodeURIComponent(identifier)}`); }
async function searchArchiveTerm(term: string, page: number) {
  const escaped = term.replace(/[+\-!(){}\[\]^"~*?:\\/]/g, '\\$&');
  const params = new URLSearchParams({ q: `mediatype:movies AND (title:"${escaped}" OR identifier:"${escaped}")`, rows: String(PAGE_SIZE), page: String(page), output: 'json' });
  for (const field of ['identifier', 'title', 'year', 'creator', 'description', 'licenseurl']) params.append('fl[]', field);
  return fetchJson<{ response?: { numFound?: number; docs?: IASearchDoc[] } }>(`${IA_ADVANCED_SEARCH}?${params}`);
}
async function searchArchive(keyword: string, page: number) {
  const responses = await Promise.all(searchTerms(keyword).map((term) => searchArchiveTerm(term, page)));
  const docs = [...new Map(responses.flatMap((r) => r.response?.docs || []).filter((d) => d.identifier).map((d) => [d.identifier!, d] as const)).values()];
  const verified = await mapWithConcurrency(docs.slice(0, PAGE_SIZE), 4, async (doc) => {
    try {
      const item = await getIA(doc.identifier!); const license = doc.licenseurl || asText(item.metadata?.licenseurl); const file = pickIAFile(item.files);
      if (!isOpenLicense(license) || !file?.name) return null;
      const candidate: Candidate = { identifier: doc.identifier!, title: cleanText(doc.title, 240) || doc.identifier!, year: asText(doc.year), creator: cleanText(doc.creator, 300), description: cleanText(doc.description, 1000), licenseurl: license };
      return { candidate, file, license };
    } catch { return null; }
  });
  return verified.filter(Boolean).slice(0, PAGE_SIZE).map((entry) => {
    const { candidate, file, license } = entry!;
    return {
      vod_id: safeId('ia', candidate.identifier), vod_name: displayTitle(keyword, candidate.title),
      vod_pic: `https://archive.org/services/img/${encodeURIComponent(candidate.identifier)}`,
      type_name: categoryFor(candidate.title, candidate.description), vod_year: candidate.year || '', vod_area: '国际',
      vod_remarks: 'Internet Archive · 开放许可', vod_content: `${candidate.description || ''}\n创作者：${candidate.creator || '未注明'}\n许可：${license}`,
      _provider: 'Internet Archive',
    };
  });
}
async function detailIA(rawId: string) {
  const identifier = decodeId(rawId, 'ia'); if (!identifier || !/^[A-Za-z0-9._-]{1,200}$/.test(identifier)) return null;
  const item = await getIA(identifier); const metadata = item.metadata || {}; const license = asText(metadata.licenseurl); const file = pickIAFile(item.files);
  if (!isOpenLicense(license) || !file?.name) return null;
  const directUrl = `${IA_DOWNLOAD}${encodeURIComponent(identifier)}/${file.name.split('/').map(encodeURIComponent).join('/')}`;
  return { vod_id: rawId, vod_name: cleanText(metadata.title, 240) || identifier, vod_pic: `https://archive.org/services/img/${encodeURIComponent(identifier)}`, type_name: categoryFor(asText(metadata.title) || '', asText(metadata.description) || ''), vod_year: asText(metadata.year) || '', vod_area: '国际', vod_remarks: file.format || '可播放视频文件', vod_content: `${cleanText(metadata.description, 2500) || ''}\n许可：${license}`, vod_play_from: 'Internet Archive', vod_play_url: `正片$${directUrl}` };
}

// ---------------- PeerTube / SepiaSearch ----------------
interface PTSearchResult extends JsonRecord { uuid?: string; url?: string; name?: string; licence?: number; host?: string; }
interface PTFile extends JsonRecord { fileUrl?: string; resolution?: { id?: number; label?: string }; size?: number; hasAudio?: boolean; hasVideo?: boolean; }
interface PTDetail extends JsonRecord { uuid?: string; url?: string; name?: string; description?: string; licence?: number; thumbnailPath?: string; previewPath?: string; duration?: number; files?: PTFile[]; streamingPlaylists?: Array<{ playlistUrl?: string; files?: PTFile[] }>; }
function ptOrigin(result: PTSearchResult): string | null {
  const candidate = asText(result.url); if (!candidate) return null;
  try { const u = new URL(candidate); return u.protocol === 'https:' ? u.origin : null; } catch { return null; }
}
function ptPlayable(detail: PTDetail): string | null {
  const playlists = detail.streamingPlaylists || [];
  const hls = playlists.find((p) => mediaUrlOkay(p.playlistUrl) && !(p.files || []).some((f) => f.hasAudio === false))?.playlistUrl;
  if (hls) return hls;
  const files = [...(detail.files || []), ...playlists.flatMap((p) => p.files || [])]
    .filter((f) => mediaUrlOkay(f.fileUrl) && f.hasVideo !== false && f.hasAudio !== false)
    .sort((a, b) => Number(b.resolution?.id || 0) - Number(a.resolution?.id || 0));
  return files[0]?.fileUrl || null;
}
async function getPTDetail(origin: string, uuid: string) {
  return fetchJson<PTDetail>(`${origin}/api/v1/videos/${encodeURIComponent(uuid)}`);
}
async function searchPeerTube(keyword: string, page: number) {
  const start = (page - 1) * PAGE_SIZE;
  const responses = await Promise.all(searchTerms(keyword).map(async (term) => {
    const params = new URLSearchParams({ search: term, start: String(start), count: String(PAGE_SIZE), sort: '-match', nsfw: 'false' });
    return fetchJson<{ data?: PTSearchResult[] }>(`${PEERTUBE_SEARCH}?${params}`);
  }));
  const results = [...new Map(responses.flatMap((r) => r.data || []).filter((v) => v.uuid && v.url).map((v) => [v.uuid!, v] as const)).values()];
  const verified = await mapWithConcurrency(results.slice(0, PAGE_SIZE), 4, async (result) => {
    try {
      if (!isAllowedPeerTubeLicense(result.licence)) return null;
      const origin = ptOrigin(result); if (!origin) return null;
      const detail = await getPTDetail(origin, result.uuid!);
      if (!isAllowedPeerTubeLicense(detail.licence)) return null;
      const play = ptPlayable(detail); if (!play) return null;
      return { result, detail, origin, play };
    } catch { return null; }
  });
  return verified.filter(Boolean).map((entry) => {
    const { result, detail, origin } = entry!;
    const title = cleanText(detail.name || result.name, 240) || result.uuid!;
    const thumb = asText(detail.thumbnailPath);
    const cover = thumb ? new URL(thumb, origin).toString() : undefined;
    return { vod_id: safeId('pt', `${origin}|${result.uuid}`), vod_name: displayTitle(keyword, title), vod_pic: cover, type_name: categoryFor(title, cleanText(detail.description, 500)), vod_year: '', vod_area: '国际/全球', vod_remarks: `PeerTube · CC 授权 · ${Math.floor(Number(detail.duration || 0) / 60)} 分钟`, vod_content: `${cleanText(detail.description, 1800) || ''}\n许可编号：${detail.licence}\n来源：${asText(detail.url) || asText(result.url)}`, _provider: 'PeerTube' };
  });
}
async function detailPeerTube(rawId: string) {
  const decoded = decodeId(rawId, 'pt'); if (!decoded) return null;
  const [origin, uuid] = decoded.split('|'); if (!origin || !uuid) return null;
  let parsed: URL; try { parsed = new URL(origin); } catch { return null; }
  if (parsed.protocol !== 'https:' || parsed.origin !== origin) return null;
  const detail = await getPTDetail(origin, uuid);
  if (!isAllowedPeerTubeLicense(detail.licence)) return null;
  const play = ptPlayable(detail); if (!play) return null;
  const title = cleanText(detail.name, 240) || uuid;
  return { vod_id: rawId, vod_name: title, vod_pic: detail.thumbnailPath ? new URL(String(detail.thumbnailPath), origin).toString() : '', type_name: categoryFor(title, cleanText(detail.description, 500)), vod_area: '国际/全球', vod_remarks: 'PeerTube · 开放许可', vod_content: `${cleanText(detail.description, 2500) || ''}\n许可编号：${detail.licence}\n来源：${asText(detail.url) || origin}`, vod_play_from: 'PeerTube', vod_play_url: `正片$${play}` };
}

// ---------------- Wikimedia Commons ----------------
interface CommonsSearchPage { query?: { search?: Array<{ title?: string }> }; }
interface CommonsImageInfo { url?: string; thumburl?: string; descriptionurl?: string; mime?: string; mediatype?: string; extmetadata?: Record<string, { value?: string }>; }
interface CommonsResponse { query?: { pages?: Record<string, { title?: string; imageinfo?: CommonsImageInfo[] }> }; }
function commonsLicense(info: CommonsImageInfo): string | undefined {
  return info.extmetadata?.LicenseUrl?.value || info.extmetadata?.LicenseShortName?.value;
}
async function searchCommons(keyword: string, page: number) {
  const terms = searchTerms(keyword);
  const searches = await Promise.all(terms.map(async (term) => {
    const searchParams = new URLSearchParams({ action: 'query', list: 'search', srnamespace: '6', srsearch: `${term} filemime:video`, srlimit: String(PAGE_SIZE), sroffset: String((page - 1) * PAGE_SIZE), format: 'json', origin: '*' });
    return fetchJson<CommonsSearchPage>(`${COMMONS_API}?${searchParams}`);
  }));
  const titles = [...new Set(searches.flatMap((search) => (search.query?.search || []).map((x) => x.title).filter(Boolean) as string[]))].slice(0, PAGE_SIZE * 2);
  if (!titles.length) return [];
  const infoParams = new URLSearchParams({ action: 'query', prop: 'imageinfo', titles: titles.join('|'), iiprop: 'url|thumburl|mime|mediatype|extmetadata', iiurlwidth: '400', format: 'json', origin: '*' });
  const info = await fetchJson<CommonsResponse>(`${COMMONS_API}?${infoParams}`);
  return Object.values(info.query?.pages || {}).flatMap((pageInfo) => {
    const image = pageInfo.imageinfo?.[0]; const license = image && commonsLicense(image);
    if (!image || image.mediatype !== 'VIDEO' || !mediaUrlOkay(image.url) || !isOpenLicense(license)) return [];
    if (!/\.(mp4|webm|ogv|ogg)$/i.test(new URL(image.url).pathname)) return [];
    const fileTitle = pageInfo.title || '';
    return [{ vod_id: safeId('wm', fileTitle), vod_name: displayTitle(keyword, fileTitle.replace(/^File:/, '').replace(/\.[^.]+$/, '').replace(/_/g, ' ')), vod_pic: image.thumburl || '', type_name: categoryFor(fileTitle), vod_area: '全球', vod_remarks: 'Wikimedia Commons · 开放许可', vod_content: `来源：${image.descriptionurl || ''}\n许可：${license || ''}`, _provider: 'Wikimedia Commons' }];
  });
}
async function detailCommons(rawId: string) {
  const title = decodeId(rawId, 'wm'); if (!title || !title.startsWith('File:')) return null;
  const params = new URLSearchParams({ action: 'query', prop: 'imageinfo', titles: title, iiprop: 'url|mime|mediatype|extmetadata', format: 'json', origin: '*' });
  const data = await fetchJson<CommonsResponse>(`${COMMONS_API}?${params}`);
  const page = Object.values(data.query?.pages || {})[0]; const image = page?.imageinfo?.[0]; const license = image && commonsLicense(image);
  if (!image || image.mediatype !== 'VIDEO' || !mediaUrlOkay(image.url) || !isOpenLicense(license) || !/\.(mp4|webm|ogv|ogg)$/i.test(new URL(image.url).pathname)) return null;
  const name = (page?.title || title).replace(/^File:/, '').replace(/\.[^.]+$/, '').replace(/_/g, ' ');
  return { vod_id: rawId, vod_name: name, vod_pic: '', type_name: categoryFor(name), vod_area: '全球', vod_remarks: 'Wikimedia Commons · 开放许可', vod_content: `来源：${image.descriptionurl || ''}\n许可：${license}`, vod_play_from: 'Wikimedia Commons', vod_play_url: `正片$${image.url}` };
}

// ---------------- YouTube official embed (optional API key) ----------------
interface YouTubeItem { id?: { videoId?: string }; snippet?: { title?: string; description?: string; thumbnails?: { medium?: { url?: string }; default?: { url?: string } }; channelTitle?: string; publishedAt?: string; }; }
async function searchYouTube(keyword: string, page: number) {
  const key = process.env.YOUTUBE_API_KEY; if (!key) return [];
  const params = new URLSearchParams({ part: 'snippet', type: 'video', q: searchTerms(keyword)[0], maxResults: String(PAGE_SIZE), videoEmbeddable: 'true', key });
  const data = await fetchJson<{ items?: YouTubeItem[] }>(`${YOUTUBE_API}/search?${params}`);
  return (data.items || []).flatMap((item) => {
    const id = item.id?.videoId; const snippet = item.snippet; if (!id || !/^[A-Za-z0-9_-]{11}$/.test(id)) return [];
    const title = cleanText(snippet?.title, 240) || id;
    return [{ vod_id: safeId('yt', id), vod_name: displayTitle(keyword, title), vod_pic: snippet?.thumbnails?.medium?.url || snippet?.thumbnails?.default?.url || '', type_name: categoryFor(title, snippet?.description), vod_year: snippet?.publishedAt?.slice(0, 4) || '', vod_area: 'YouTube', vod_remarks: `官方嵌入播放 · ${snippet?.channelTitle || 'YouTube'}`, vod_content: `${cleanText(snippet?.description, 1500) || ''}\n频道：${snippet?.channelTitle || ''}\n播放方式：YouTube 官方嵌入播放器`, _provider: 'YouTube' }];
  });
}
async function detailYouTube(rawId: string) {
  const id = decodeId(rawId, 'yt'); if (!id || !/^[A-Za-z0-9_-]{11}$/.test(id)) return null;
  const key = process.env.YOUTUBE_API_KEY; if (!key) return null;
  const params = new URLSearchParams({ part: 'snippet', id, key });
  const data = await fetchJson<{ items?: Array<{ snippet?: YouTubeItem['snippet'] }> }>(`${YOUTUBE_API}/videos?${params}`);
  const snippet = data.items?.[0]?.snippet; if (!snippet) return null;
  const title = cleanText(snippet.title, 240) || id;
  return { vod_id: rawId, vod_name: title, vod_pic: snippet.thumbnails?.medium?.url || '', type_name: categoryFor(title, snippet.description), vod_year: snippet.publishedAt?.slice(0, 4) || '', vod_area: 'YouTube', vod_remarks: `官方嵌入播放 · ${snippet.channelTitle || 'YouTube'}`, vod_content: `${cleanText(snippet.description, 2000) || ''}\n频道：${snippet.channelTitle || ''}`, vod_play_from: 'YouTube 官方播放器', vod_play_url: `正片$https://www.youtube-nocookie.com/embed/${id}?rel=0` };
}

export async function GET(req: Request) {
  const url = new URL(req.url);
  const action = url.searchParams.get('ac') || 'videolist';
  const keyword = (url.searchParams.get('wd') || '').trim().slice(0, 100);
  const rawIds = (url.searchParams.get('ids') || '').trim();
  const page = Math.min(MAX_PAGE, Math.max(1, Number.parseInt(url.searchParams.get('pg') || '1', 10) || 1));
  try {
    if (rawIds) {
      const prefix = rawIds.split('_', 1)[0];
      const detail = prefix === 'ia' ? await detailIA(rawIds) : prefix === 'pt' ? await detailPeerTube(rawIds) : prefix === 'wm' ? await detailCommons(rawIds) : prefix === 'yt' ? await detailYouTube(rawIds) : null;
      if (!detail) return jsonError('未找到符合许可条件或可播放的资源', 404);
      return NextResponse.json({ code: 1, msg: 'ok', page: 1, pagecount: 1, limit: 1, total: 1, list: [detail] });
    }
    if (action !== 'videolist') return jsonError('仅支持 videolist', 400);
    if (!keyword) return NextResponse.json({ code: 1, msg: 'ok', page, pagecount: 1, limit: PAGE_SIZE, total: 0, list: [] });

    // Isolate provider failures: a 429/timeout from one upstream must not blank the other sources.
    const providers = await Promise.allSettled([
      searchArchive(keyword, page),
      searchPeerTube(keyword, page),
      searchCommons(keyword, page),
      searchYouTube(keyword, page),
    ]);
    const lists = providers.map((p) => p.status === 'fulfilled' ? p.value : []);
    const merged = lists.flat();
    const unique = [...new Map(merged.map((item) => [item.vod_id, item])).values()];
    const list = unique.map(({ _provider, ...item }) => item);
    const failures = providers.flatMap((p, index) => p.status === 'rejected' ? [['Internet Archive', 'PeerTube', 'Wikimedia Commons', 'YouTube'][index]] : []);
    return NextResponse.json({ code: 1, msg: failures.length ? `ok; unavailable providers: ${failures.join(', ')}` : 'ok', page, pagecount: 1, limit: list.length, total: list.length, list });
  } catch (error) {
    const message = error instanceof Error ? error.message : '开放资源检索失败';
    return jsonError(message, 502);
  }
}

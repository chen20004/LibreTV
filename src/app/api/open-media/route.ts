import { NextResponse } from 'next/server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * LibreTV Open Media Adapter
 *
 * Exposes an Apple CMS-compatible read-only endpoint backed by Internet Archive.
 * Only items with an explicit Public Domain or Creative Commons license are
 * returned. This is a small, conservative first adapter, not a commercial
 * movie/TV catalog.
 *
 * Add to LibreTV as:
 *   https://YOUR-SITE.netlify.app/api/open-media
 */

const IA_ADVANCED_SEARCH = 'https://archive.org/advancedsearch.php';
const IA_METADATA = 'https://archive.org/metadata/';
const IA_DOWNLOAD = 'https://archive.org/download/';
const PAGE_SIZE = 12;
const MAX_PAGE = 20;
const REQUEST_TIMEOUT_MS = 8_000;

interface IASearchDoc {
  identifier?: string;
  title?: string;
  year?: string | number;
  creator?: string | string[];
  description?: string | string[];
  licenseurl?: string;
}

interface IAMetadataResponse {
  metadata?: Record<string, unknown>;
  files?: Array<Record<string, unknown>>;
}

interface Candidate {
  identifier: string;
  title: string;
  year?: string;
  creator?: string;
  description?: string;
  licenseurl?: string;
}

function jsonError(message: string, status: number) {
  return NextResponse.json({ code: 0, msg: message, list: [] }, { status });
}

function asText(value: unknown): string | undefined {
  if (typeof value === 'string' && value.trim()) return value.trim();
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  if (Array.isArray(value)) {
    const joined = value.map(asText).filter(Boolean).join(' / ');
    return joined || undefined;
  }
  return undefined;
}

function cleanText(value: unknown, max = 1200): string | undefined {
  const text = asText(value)?.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
  return text ? text.slice(0, max) : undefined;
}

/** Only explicitly declared Public Domain / Creative Commons licenses pass. */
function isOpenLicense(value: unknown): boolean {
  const license = asText(value)?.toLowerCase();
  if (!license) return false;
  return (
    license.includes('creativecommons.org/licenses/') ||
    license.includes('creativecommons.org/publicdomain/') ||
    license.includes('creativecommons.org/publicdomain/mark/')
  );
}

function safeIdentifier(value: string): string {
  // The LibreTV detail route accepts only word characters and hyphens in IDs.
  return `ia_${Buffer.from(value, 'utf8').toString('base64url')}`;
}

function decodeIdentifier(value: string): string | null {
  if (!value.startsWith('ia_')) return null;
  const encoded = value.slice(3);
  if (!/^[A-Za-z0-9_-]{1,300}$/.test(encoded)) return null;
  try {
    const decoded = Buffer.from(encoded, 'base64url').toString('utf8');
    if (!decoded || !/^[A-Za-z0-9._-]{1,200}$/.test(decoded)) return null;
    return decoded;
  } catch {
    return null;
  }
}

async function fetchJson<T>(url: string): Promise<T> {
  const response = await fetch(url, {
    headers: { Accept: 'application/json', 'User-Agent': 'LibreTV-OpenMediaAdapter/1.0' },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    cache: 'no-store',
  });
  if (!response.ok) throw new Error(`上游 HTTP ${response.status}`);
  return (await response.json()) as T;
}

async function getItem(identifier: string): Promise<IAMetadataResponse> {
  return fetchJson<IAMetadataResponse>(`${IA_METADATA}${encodeURIComponent(identifier)}`);
}

function pickPlayableFile(files: Array<Record<string, unknown>> = []) {
  const playable = files
    .map((file) => ({
      name: asText(file.name),
      format: asText(file.format),
      size: Number(file.size || 0),
    }))
    .filter((file) => {
      if (!file.name) return false;
      const name = file.name.toLowerCase();
      if (/no[-_ ]?audio|silent[-_ ]?video/.test(name)) return false;
      const format = (file.format || '').toLowerCase();
      const extension = /\.(mp4|m4v|webm|ogv)$/.test(name);
      const knownVideo = /mpeg4|mpeg-4|h\.264|webm|ogg video/.test(format);
      return (extension || knownVideo) && file.size > 0;
    });

  // Prefer MP4 for the broadest browser compatibility, then WebM, then OGV.
  playable.sort((a, b) => {
    const rank = (name: string) => name.endsWith('.mp4') || name.endsWith('.m4v') ? 0 : name.endsWith('.webm') ? 1 : 2;
    return rank(a.name || '') - rank(b.name || '') || b.size - a.size;
  });
  return playable[0];
}

async function mapWithConcurrency<T, R>(items: T[], concurrency: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (true) {
      const index = next++;
      if (index >= items.length) return;
      results[index] = await fn(items[index]);
    }
  }));
  return results;
}

/**
 * Archive.org does not translate Chinese titles. Keep a small, explicit alias
 * dictionary for well-known public-domain/open-culture titles. Unknown Chinese
 * queries are still sent as-is, but are unlikely to match English metadata.
 */
const SEARCH_ALIASES: Record<string, string[]> = {
  '活死人之夜': ['Night of the Living Dead', 'Night of the Living Dead 1968'],
  '活死人之夜 1968': ['Night of the Living Dead', 'Night of the Living Dead 1968'],
  '不死族': ['Night of the Living Dead'],
};

function searchTerms(keyword: string): string[] {
  const normalized = keyword.trim().toLocaleLowerCase();
  const aliases = Object.entries(SEARCH_ALIASES)
    .filter(([key]) => key.toLocaleLowerCase() === normalized)
    .flatMap(([, values]) => values);
  return [...new Set([keyword.trim(), ...aliases].filter(Boolean))];
}

function displayTitle(keyword: string, originalTitle: string): string {
  // LibreTV performs a second relevance filter against the user's original
  // keyword. Include the Chinese query in the CMS title so an English Archive
  // title is not discarded after the upstream alias search succeeds.
  const normalized = keyword.trim().toLocaleLowerCase();
  const hasAlias = Object.entries(SEARCH_ALIASES).some(
    ([key, values]) => key.toLocaleLowerCase() === normalized && values.length > 0
  );
  return hasAlias ? `${keyword.trim()}（${originalTitle}）` : originalTitle;
}

async function searchArchiveTerm(term: string, page: number) {
  // Search titles and identifiers first. Description-only matches are noisy and
  // often surface unrelated newsreels or incidental mentions.
  const escaped = term.replace(/[+\-!(){}\[\]^"~*?:\\/]/g, '\\$&');
  const query = `mediatype:movies AND (title:"${escaped}" OR identifier:"${escaped}")`;
  const params = new URLSearchParams({
    q: query,
    rows: String(PAGE_SIZE),
    page: String(page),
    output: 'json',
  });
  for (const field of ['identifier', 'title', 'year', 'creator', 'description', 'licenseurl']) {
    params.append('fl[]', field);
  }
  return fetchJson<{ response?: { numFound?: number; docs?: IASearchDoc[] } }>(`${IA_ADVANCED_SEARCH}?${params}`);
}

async function searchItems(keyword: string, page: number) {
  // Query original wording plus known Chinese-to-English title aliases.
  const responses = await Promise.all(searchTerms(keyword).map((term) => searchArchiveTerm(term, page)));
  const docs = responses.flatMap((data) => data.response?.docs || []);
  const uniqueDocs = [...new Map(docs
    .filter((doc) => typeof doc.identifier === 'string')
    .map((doc) => [doc.identifier!, doc])).values()];
  const candidates: Candidate[] = uniqueDocs
    .filter((doc) => typeof doc.identifier === 'string' && typeof doc.title === 'string')
    .map((doc) => ({
      identifier: doc.identifier!,
      title: cleanText(doc.title, 240) || doc.identifier!,
      year: asText(doc.year),
      creator: cleanText(doc.creator, 500),
      description: cleanText(doc.description, 1200),
      licenseurl: asText(doc.licenseurl),
    }));

  // Search metadata can omit licenseurl. Verify each candidate against its item metadata.
  const verified = await mapWithConcurrency(candidates, 4, async (candidate) => {
    try {
      const item = await getItem(candidate.identifier);
      const metadata = item.metadata || {};
      const license = candidate.licenseurl || asText(metadata.licenseurl);
      const file = pickPlayableFile(item.files);
      if (!isOpenLicense(license) || !file) return null;
      return { candidate, license, file };
    } catch {
      return null;
    }
  });

  const list = verified.filter(Boolean).map((entry) => {
    const { candidate, license, file } = entry!;
    return {
      vod_id: safeIdentifier(candidate.identifier),
      vod_name: displayTitle(keyword, candidate.title),
      vod_pic: `https://archive.org/services/img/${encodeURIComponent(candidate.identifier)}`,
      type_name: '开放授权电影',
      vod_year: candidate.year || '',
      vod_area: '国际',
      vod_remarks: 'Internet Archive · 开放授权',
      vod_content: `${candidate.description || ''}\n\n创作者：${candidate.creator || '未注明'}\n许可：${license}`.trim(),
      vod_play_from: 'Internet Archive',
      // The detail endpoint resolves the selected file again and returns its direct URL.
      _has_playable_file: Boolean(file),
    };
  });

  return { list, total: Math.max(list.length, ...responses.map((data) => data.response?.numFound || 0)) };
}

async function detailItem(rawId: string) {
  const identifier = decodeIdentifier(rawId);
  if (!identifier) return null;
  const item = await getItem(identifier);
  const metadata = item.metadata || {};
  const license = asText(metadata.licenseurl);
  const file = pickPlayableFile(item.files);
  if (!isOpenLicense(license) || !file?.name) return null;

  const title = cleanText(metadata.title, 240) || identifier;
  const description = cleanText(metadata.description, 3000) || '';
  const creator = cleanText(metadata.creator, 500) || '未注明';
  const year = asText(metadata.year) || '';
  const directUrl = `${IA_DOWNLOAD}${encodeURIComponent(identifier)}/${file.name.split('/').map(encodeURIComponent).join('/')}`;

  return {
    vod_id: rawId,
    vod_name: title,
    vod_pic: `https://archive.org/services/img/${encodeURIComponent(identifier)}`,
    type_name: '开放授权电影',
    vod_year: year,
    vod_area: '国际',
    vod_remarks: file.format || '可播放视频文件',
    vod_content: `${description}\n\n创作者：${creator}\n许可：${license}`.trim(),
    vod_play_from: 'Internet Archive',
    vod_play_url: `正片$${directUrl}`,
  };
}

export async function GET(req: Request) {
  const url = new URL(req.url);
  const action = url.searchParams.get('ac') || 'videolist';
  const keyword = (url.searchParams.get('wd') || '').trim().slice(0, 100);
  const rawIds = (url.searchParams.get('ids') || '').trim();
  const page = Math.min(MAX_PAGE, Math.max(1, Number.parseInt(url.searchParams.get('pg') || '1', 10) || 1));

  try {
    if (rawIds) {
      const detail = await detailItem(rawIds);
      if (!detail) return jsonError('未找到具有明确开放许可且包含可播放视频文件的条目', 404);
      return NextResponse.json({
        code: 1,
        msg: 'ok',
        page: 1,
        pagecount: 1,
        limit: 1,
        total: 1,
        list: [detail],
      });
    }

    if (action !== 'videolist') return jsonError('仅支持 videolist', 400);
    if (!keyword) {
      return NextResponse.json({ code: 1, msg: 'ok', page, pagecount: 1, limit: PAGE_SIZE, total: 0, list: [] });
    }

    const result = await searchItems(keyword, page);
    // Remove the internal helper field; the CMS consumer only needs standard fields.
    const list = result.list.map(({ _has_playable_file: _ignored, ...item }) => item);
    return NextResponse.json({
      code: 1,
      msg: 'ok',
      page,
      pagecount: Math.max(1, Math.ceil(result.total / PAGE_SIZE)),
      limit: PAGE_SIZE,
      total: list.length,
      list,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : '开放资源检索失败';
    return jsonError(message, 502);
  }
}

import express, { type Request, type Response, type NextFunction } from 'express';
import { timingSafeEqual } from 'node:crypto';
import { lookup } from 'node:dns/promises';
import { BlockList } from 'node:net';
import { JSDOM } from 'jsdom';
import { Readability } from '@mozilla/readability';
import TurndownService from 'turndown';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { z } from 'zod';

const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || '0.0.0.0';
const BASE = (process.env.SEARXNG_BASE_URL || 'https://search.zyrn.web.id').replace(/\/+$/, '');
const TOKEN = process.env.MCP_AUTH_TOKEN || '';
const TIMEOUT = Number(process.env.REQUEST_TIMEOUT_MS || 20000);
const MAX_RESULTS = Number(process.env.MAX_RESULTS || 20);
const USER_AGENT = process.env.USER_AGENT || 'TamaSearXNGMCP/1.0 (+https://search.zyrn.web.id)';

if (!TOKEN || TOKEN.length < 24) {
  console.error('FATAL: MCP_AUTH_TOKEN wajib diisi dan minimal 24 karakter.');
  process.exit(1);
}

const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: '1mb' }));

function safeEqual(a: string, b: string): boolean {
  const aa = Buffer.from(a); const bb = Buffer.from(b);
  return aa.length === bb.length && timingSafeEqual(aa, bb);
}
function auth(req: Request, res: Response, next: NextFunction) {
  const header = req.header('authorization') || '';
  const match = /^Bearer\s+(.+)$/i.exec(header);
  if (!match || !safeEqual(match[1], TOKEN)) {
    res.setHeader('WWW-Authenticate', 'Bearer realm="Tama SearXNG MCP"');
    res.status(401).json({ error: 'Unauthorized', message: 'Bearer token tidak valid atau tidak diberikan.' });
    return;
  }
  next();
}

async function fetchJson(url: URL) {
  const response = await fetch(url, { headers: { 'User-Agent': USER_AGENT, 'Accept': 'application/json' }, signal: AbortSignal.timeout(TIMEOUT) });
  if (!response.ok) {
    const body = (await response.text()).slice(0, 500);
    throw new Error(`SearXNG HTTP ${response.status}: ${body || response.statusText}`);
  }
  return response.json() as Promise<any>;
}
async function search(params: {
  query: string; categories?: string; engines?: string; language?: string;
  page?: number; time_range?: string; safesearch?: number; results?: number;
}) {
  const url = new URL(`${BASE}/search`);
  url.searchParams.set('q', params.query);
  url.searchParams.set('format', 'json');
  if (params.categories) url.searchParams.set('categories', params.categories);
  if (params.engines) url.searchParams.set('engines', params.engines);
  if (params.language) url.searchParams.set('language', params.language);
  if (params.page) url.searchParams.set('pageno', String(params.page));
  if (params.time_range) url.searchParams.set('time_range', params.time_range);
  if (params.safesearch !== undefined) url.searchParams.set('safesearch', String(params.safesearch));
  const data = await fetchJson(url);
  const limit = Math.min(Math.max(params.results ?? 10, 1), MAX_RESULTS);
  return {
    query: data.query ?? params.query,
    number_of_results: data.number_of_results ?? null,
    page: params.page ?? 1,
    results: (data.results ?? []).slice(0, limit).map((r: any) => ({
      title: r.title ?? '', url: r.url ?? '', content: r.content ?? '', engine: r.engine ?? '',
      category: r.category ?? '', publishedDate: r.publishedDate ?? null,
      score: r.score ?? null, thumbnail: r.thumbnail ?? null, img_src: r.img_src ?? null
    })),
    answers: data.answers ?? [], suggestions: data.suggestions ?? [],
    infoboxes: data.infoboxes ?? [], corrections: data.corrections ?? [],
    unresponsive_engines: data.unresponsive_engines ?? []
  };
}
function output(data: unknown) {
  return { content: [{ type: 'text' as const, text: JSON.stringify(data, null, 2) }] };
}
function errorOutput(error: unknown) {
  return { isError: true, content: [{ type: 'text' as const, text: error instanceof Error ? error.message : String(error) }] };
}
function addTool(server: McpServer, name: string, description: string, schema: Record<string, z.ZodTypeAny>, handler: (args: any) => Promise<unknown>) {
  server.tool(name, description, schema, async (args: any) => {
    try { return output(await handler(args)); }
    catch (error) { return errorOutput(error); }
  });
}

function buildServer() {
  const server = new McpServer({ name: 'tama-searxng-mcp', version: '1.0.0' });
  const query = z.string().min(1).max(500).describe('Kata kunci atau pertanyaan pencarian.');
  const resultCount = z.number().int().min(1).max(MAX_RESULTS).default(10);
  const page = z.number().int().min(1).max(20).default(1);
  const language = z.string().optional().describe('Kode bahasa, misalnya id-ID, en-US, atau all.');
  const safe = z.number().int().min(0).max(2).default(1);

  addTool(server, 'web_search', 'Pencarian web umum. Mengembalikan judul, URL, snippet, mesin pencari, skor, dan jawaban instan jika tersedia.', {
    query, language, page, safesearch: safe, results: resultCount, time_range: z.enum(['day','week','month','year']).optional()
  }, a => search({ query:a.query, language:a.language, page:a.page, safesearch:a.safesearch, results:a.results, time_range:a.time_range }));

  addTool(server, 'image_search', 'Mencari gambar berdasarkan kata kunci. Hasil dapat berisi URL gambar dan thumbnail jika engine menyediakannya.', {
    query, language, page, safesearch: safe, results: resultCount, engines: z.string().optional()
  }, a => search({ ...a, categories:'images' }));

  addTool(server, 'news_search', 'Mencari artikel berita. Dapat difilter berdasarkan rentang waktu.', {
    query, language, page, safesearch: safe, results: resultCount, time_range: z.enum(['day','week','month','year']).optional(), engines: z.string().optional()
  }, a => search({ ...a, categories:'news' }));

  addTool(server, 'video_search', 'Mencari video yang relevan dengan kata kunci.', {
    query, language, page, safesearch: safe, results: resultCount, engines: z.string().optional()
  }, a => search({ ...a, categories:'videos' }));

  addTool(server, 'map_search', 'Mencari tempat, lokasi, dan informasi geografis melalui engine kategori map yang tersedia di instance.', {
    query, language, page, results: resultCount, engines: z.string().optional()
  }, a => search({ ...a, categories:'map' }));

  addTool(server, 'file_search', 'Mencari dokumen dan file yang terindeks oleh engine SearXNG.', {
    query, language, page, safesearch: safe, results: resultCount, engines: z.string().optional()
  }, a => search({ ...a, categories:'files' }));

  addTool(server, 'music_search', 'Mencari musik dan konten audio melalui kategori music jika tersedia.', {
    query, language, page, safesearch: safe, results: resultCount, engines: z.string().optional()
  }, a => search({ ...a, categories:'music' }));

  addTool(server, 'search_by_engine', 'Menjalankan pencarian dengan daftar engine tertentu, dipisahkan koma. Contoh: google,bing,duckduckgo.', {
    query, engines: z.string().min(1), language, page, safesearch: safe, results: resultCount
  }, a => search(a));

  addTool(server, 'search_by_category', 'Pencarian pada kategori SearXNG tertentu. Kategori umum: general, news, images, videos, music, files, map.', {
    query, categories: z.string().min(1), language, page, safesearch: safe, results: resultCount, engines: z.string().optional()
  }, a => search(a));

  addTool(server, 'search_with_filters', 'Pencarian web dengan filter bahasa, rentang waktu, safe search, engine, dan jumlah hasil.', {
    query, language, time_range: z.enum(['day','week','month','year']).optional(), safesearch: safe,
    engines: z.string().optional(), page, results: resultCount
  }, a => search(a));

  addTool(server, 'search_multiple_pages', 'Mengambil beberapa halaman hasil pencarian secara berurutan. Batasi jumlah halaman agar tidak membebani instance.', {
    query, categories: z.string().optional(), language, start_page: z.number().int().min(1).max(10).default(1),
    pages: z.number().int().min(1).max(5).default(2), results_per_page: z.number().int().min(1).max(20).default(10),
    time_range: z.enum(['day','week','month','year']).optional()
  }, async a => {
    const outputPages = [];
    for (let p=a.start_page; p<a.start_page+a.pages; p++) outputPages.push(await search({ query:a.query, categories:a.categories, language:a.language, page:p, results:a.results_per_page, time_range:a.time_range }));
    return { query:a.query, pages:outputPages };
  });

  addTool(server, 'search_suggestions', 'Mendapatkan autocomplete atau saran query dari endpoint SearXNG /autocompleter.', {
    query
  }, async a => {
    const url = new URL(`${BASE}/autocompleter`); url.searchParams.set('q', a.query); url.searchParams.set('format','json');
    const response = await fetch(url, { headers:{'User-Agent':USER_AGENT}, signal:AbortSignal.timeout(TIMEOUT) });
    if (!response.ok) throw new Error(`Autocomplete HTTP ${response.status}`);
    return response.json();
  });

  addTool(server, 'read_url', 'Mengambil isi halaman HTTP/HTTPS dan mengubah artikel utama menjadi Markdown. Hanya URL publik; alamat lokal/private diblokir.', {
    url: z.string().url(), max_chars: z.number().int().min(1000).max(30000).default(12000)
  }, async a => readPage(a.url, a.max_chars));

  addTool(server, 'extract_page_metadata', 'Mengambil metadata halaman: title, description, canonical URL, Open Graph, dan bahasa.', {
    url: z.string().url()
  }, async a => readMetadata(a.url));

  addTool(server, 'search_and_read', 'Workflow riset: cari web, ambil beberapa halaman teratas, lalu kembalikan snippet dan konten Markdown untuk dianalisis AI.', {
    query, language, results: z.number().int().min(1).max(5).default(3), max_chars_per_page: z.number().int().min(1000).max(12000).default(6000),
    time_range: z.enum(['day','week','month','year']).optional()
  }, async a => {
    const found = await search({ query:a.query, language:a.language, results:a.results, time_range:a.time_range });
    const pages = await Promise.all(found.results.slice(0,a.results).map(async (r:any) => {
      try { return { url:r.url, title:r.title, page:await readPage(r.url,a.max_chars_per_page) }; }
      catch (e) { return { url:r.url, title:r.title, error:e instanceof Error?e.message:String(e), snippet:r.content }; }
    }));
    return { query:a.query, search_results:found.results, pages };
  });

  addTool(server, 'searxng_health', 'Memeriksa apakah instance SearXNG dapat dijangkau dan API pencarian JSON berfungsi.', {}, async () => {
    const url = new URL(`${BASE}/search`); url.searchParams.set('q','health check'); url.searchParams.set('format','json'); url.searchParams.set('pageno','1');
    const data = await fetchJson(url);
    return { status:'ok', base_url:BASE, json_api:true, result_count:Array.isArray(data.results)?data.results.length:0 };
  });

  addTool(server, 'search_raw', 'Pencarian lanjutan dengan parameter SearXNG yang didukung. Gunakan kategori, engine, bahasa, halaman, time range, dan safesearch.', {
    query, categories:z.string().optional(), engines:z.string().optional(), language, page,
    time_range:z.enum(['day','week','month','year']).optional(), safesearch:safe, results:resultCount
  }, a => search(a));

  return server;
}

const blocked = new BlockList();
for (const [net, bits] of [['0.0.0.0',8],['10.0.0.0',8],['100.64.0.0',10],['127.0.0.0',8],['169.254.0.0',16],['172.16.0.0',12],['192.168.0.0',16],['198.18.0.0',15],['224.0.0.0',3]] as const) blocked.addSubnet(net, bits, 'ipv4');
for (const [net, bits] of [['::',127],['fc00::',7],['fe80::',10],['ff00::',8]] as const) blocked.addSubnet(net, bits, 'ipv6');

async function validatePublicUrl(raw: string): Promise<URL> {
  const url = new URL(raw);
  if (!['http:','https:'].includes(url.protocol)) throw new Error('Hanya URL HTTP/HTTPS yang diizinkan.');
  const host = url.hostname.replace(/^\[|\]$/g, '');
  const addresses = await lookup(host, { all: true });
  if (addresses.some(a => blocked.check(a.address, a.family === 6 ? 'ipv6' : 'ipv4'))) throw new Error('URL ke jaringan lokal/private diblokir.');
  return url;
}
async function getHtml(raw: string) {
  let current = await validatePublicUrl(raw);
  let response: globalThis.Response | undefined;
  // Handle redirects manually so every redirect target is validated before it is fetched.
  for (let hop = 0; hop <= 5; hop++) {
    response = await fetch(current, { headers:{'User-Agent':USER_AGENT,'Accept':'text/html,application/xhtml+xml'}, redirect:'manual', signal:AbortSignal.timeout(TIMEOUT) });
    if ([301,302,303,307,308].includes(response.status)) {
      const location = response.headers.get('location');
      if (!location) throw new Error('Redirect tanpa Location header.');
      if (hop === 5) throw new Error('Terlalu banyak redirect.');
      current = await validatePublicUrl(new URL(location, current).href);
      continue;
    }
    break;
  }
  if (!response || !response.ok) throw new Error(`URL HTTP ${response?.status ?? 'unknown'}`);
  const type = response.headers.get('content-type') || '';
  if (!type.includes('text/html') && !type.includes('application/xhtml+xml')) throw new Error(`Content-Type tidak didukung: ${type}`);
  const html = await response.text();
  if (html.length > 5_000_000) throw new Error('Halaman terlalu besar (maksimum 5 MB).');
  return { html, url:current.href };
}
async function readPage(raw: string, maxChars: number) {
  const {html,url } = await getHtml(raw);
  const dom = new JSDOM(html,{url});
  const article = new Readability(dom.window.document).parse();
  const content = article?.content || dom.window.document.body?.innerHTML || '';
  const markdown = new TurndownService({headingStyle:'atx',codeBlockStyle:'fenced'}).turndown(content);
  return { url, title:article?.title || dom.window.document.title || '', byline:article?.byline || null,
    excerpt:article?.excerpt || null, markdown:markdown.slice(0,maxChars), truncated:markdown.length>maxChars, total_chars:markdown.length };
}
async function readMetadata(raw: string) {
  const {html,url} = await getHtml(raw); const dom = new JSDOM(html,{url}); const d=dom.window.document;
  const meta=(name:string)=>d.querySelector(`meta[name="${name}"],meta[property="${name}"]`)?.getAttribute('content') || null;
  return { url, title:d.title || null, description:meta('description'), canonical:d.querySelector('link[rel="canonical"]')?.getAttribute('href') || null,
    language:d.documentElement.lang || null, og_title:meta('og:title'), og_description:meta('og:description'), og_image:meta('og:image'), site_name:meta('og:site_name') };
}

app.get('/health', (_req,res) => res.json({ status:'ok', service:'tama-searxng-mcp', version:'1.0.0' }));
app.all('/mcp', auth, async (req,res) => {
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
  const server = buildServer();
  res.on('close', () => { void transport.close(); void server.close(); });
  try {
    await server.connect(transport);
    await transport.handleRequest(req,res,req.body);
  } catch (error) {
    console.error('MCP request error:',error);
    if (!res.headersSent) res.status(500).json({ error:'MCP internal error' });
  }
});
app.use((_req,res)=>res.status(404).json({error:'Not found'}));
app.listen(PORT,HOST,()=>console.log(`Tama SearXNG MCP listening on ${HOST}:${PORT}; MCP endpoint /mcp; SearXNG ${BASE}`));

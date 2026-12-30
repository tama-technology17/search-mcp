# Tama SearXNG MCP

Backend-only MCP server that exposes a SearXNG instance through **Streamable HTTP** with mandatory Bearer-token authentication.

## MCP tools (17)

1. `web_search` — general web search.
2. `image_search` — image search.
3. `news_search` — news search with time filter.
4. `video_search` — video search.
5. `map_search` — map/location category (if enabled by configured engines).
6. `file_search` — file/document category (if supported by configured engines).
7. `music_search` — music category (if supported by configured engines).
8. `search_by_engine` — select specific engines.
9. `search_by_category` — search a chosen SearXNG category.
10. `search_with_filters` — language, time range, safe search, engines.
11. `search_multiple_pages` — retrieve up to five result pages.
12. `search_suggestions` — autocomplete via `/autocompleter`.
13. `read_url` — extract article content and convert to Markdown.
14. `extract_page_metadata` — title, description, canonical and Open Graph metadata.
15. `search_and_read` — search, then read up to five result pages.
16. `searxng_health` — verify SearXNG JSON API.
17. `search_raw` — advanced search parameters.

Some categories depend on the engines/categories configured in your SearXNG instance. The server does not promise results when no engine supports a category.

## Requirements

- SearXNG JSON output must be enabled in `settings.yml`:

```yaml
search:
  formats:
    - html
    - json
```

- Node.js 22+ (Docker image uses Node 22).

## Deploy in Coolify

1. Push this folder to a private GitHub repository.
2. In Coolify, create **New Resource → Dockerfile** and select the repository.
3. Do not publish port 3000 publicly unless needed; Coolify can route the service through its proxy.
4. Set environment variables:

```env
SEARXNG_BASE_URL=https://search.zyrn.web.id
PORT=3000
HOST=0.0.0.0
MCP_AUTH_TOKEN=PASTE_A_LONG_RANDOM_SECRET
REQUEST_TIMEOUT_MS=20000
MAX_RESULTS=20
```

5. Deploy. Configure the service domain if you want a public HTTPS MCP endpoint.
6. Health check: `https://YOUR-MCP-DOMAIN/health`
7. MCP URL: `https://YOUR-MCP-DOMAIN/mcp`

Use a unique token of at least 24 characters. Generate one with:

```bash
openssl rand -hex 32
```

## Test

```bash
curl -i https://YOUR-MCP-DOMAIN/health

curl -i https://YOUR-MCP-DOMAIN/mcp \
  -H 'Authorization: Bearer YOUR_TOKEN' \
  -H 'Content-Type: application/json' \
  -H 'Accept: application/json, text/event-stream' \
  -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-03-26","capabilities":{},"clientInfo":{"name":"curl-test","version":"1.0"}}}'
```

## Security notes

- Every `/mcp` request requires `Authorization: Bearer <token>`.
- `/health` is intentionally public and reveals only service status/version.
- The token is never returned by the service. Do not commit `.env` or tokens to Git.
- `read_url` blocks common private/local IPv4 ranges and localhost. For production, consider network-level egress restrictions as an additional SSRF defense.
- This server is stateless: clients should initialize a new MCP session per connection according to their MCP client's Streamable HTTP support.

## Local development

```bash
cp .env.example .env
# edit MCP_AUTH_TOKEN
npm install
npm run dev
```

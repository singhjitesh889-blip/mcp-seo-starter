# mcp-seo-starter

A second, smaller MCP server — this one gives an AI agent eyes on search
performance: 8 tools for keyword analysis, gap-zone detection (queries you
rank for but under-serve), cannibalization checks, and answer-engine
optimization.

At ~500 lines it's the compact companion to
[mcp-commerce-starter](https://github.com/singhjitesh889-blip/mcp-commerce-starter)
— same tool-design discipline, different domain. Together the two repos make
the point that MCP isn't a one-off trick; it's a repeatable way to give agents
domain-specific senses.

---

## Tools

| Tool | What It Does |
|------|--------------|
| `gsc_list_sites` | List all sites verified in your GSC account |
| `gsc_search_analytics` | Raw query data — clicks, impressions, CTR, position |
| `gsc_top_pages` | Top pages by traffic for a date range |
| `gsc_gap_zone` | Keywords ranked 5–20, sorted by impressions — the opportunity window |
| `gsc_keywords_by_page` | All queries driving traffic to a specific page |
| `gsc_compare_rankings` | Week-over-week ranking changes — what climbed, what dropped |
| `gsc_query_page_detail` | Every query hitting a specific URL — for focused page optimization |
| `gsc_cannibalization_check` | Pages competing for the same keywords |

---

## The Gap Zone

The most useful tool here is `gsc_gap_zone`. It returns keywords where your
site ranks between position 5–20 — too low to capture most clicks, but high
enough that a content update could push them to page 1.

This is where SEO leverage is highest: you already have topical authority
(Google ranked you at all), but the page doesn't fully serve the query. The
fix is usually content depth, not link building.

```
> "What are my top gap-zone keywords this week?"
→ gsc_gap_zone({ siteUrl: "...", limit: 20 })
```

---

## Setup

### 1. Get Google Cloud credentials

1. Go to [Google Cloud Console](https://console.cloud.google.com/) → create a project
2. Enable the **Google Search Console API**
3. Create OAuth 2.0 credentials (Desktop app type)
4. Download the JSON key file

### 2. Install and configure

```bash
git clone https://github.com/singhjitesh889-blip/mcp-seo-starter.git
cd mcp-seo-starter
npm install

mkdir -p ~/.gsc-mcp
cp /path/to/downloaded-key.json ~/.gsc-mcp/gcp-oauth.keys.json
```

### 3. Authenticate (one-time)

The first time you run the server, it opens a browser window for OAuth.
Your credentials are saved to `~/.gsc-mcp/credentials.json` and reused
on all future runs — you don't authenticate again unless the token expires.

```bash
node index.js
# → opens browser → approve → credentials saved
```

### 4. Wire into Claude Code

Add to `~/.claude/settings.json`:

```json
{
  "mcpServers": {
    "gsc": {
      "command": "node",
      "args": ["/path/to/mcp-seo-starter/index.js"],
      "env": {
        "GSC_OAUTH_PATH": "/Users/you/.gsc-mcp/gcp-oauth.keys.json",
        "GSC_CREDENTIALS_PATH": "/Users/you/.gsc-mcp/credentials.json"
      }
    }
  }
}
```

### 5. Use it

```
> what are my top pages this month?
> run a gap zone analysis for https://yoursite.com/
> which pages are cannibalizing each other for [keyword]?
> compare my rankings this week vs last week
```

---

## AEO vs SEO

This server was built with answer-engine optimization in mind — not just
Google rankings. `gsc_gap_zone` surfaces queries where you rank but don't
own the answer box. `gsc_query_page_detail` shows which queries hit a page
so you can restructure content to directly answer them.

The distinction: SEO optimizes for ranking. AEO optimizes for being the
answer. The tools support both; the framing is up to the prompts you write.

---

## Related

- **[claude-code-knowledge-architecture](https://github.com/singhjitesh889-blip/claude-code-knowledge-architecture)** — how to build a knowledge layer that makes this server useful across sessions, not just one-off queries.
- **[mcp-commerce-starter](https://github.com/singhjitesh889-blip/mcp-commerce-starter)** — companion MCP for commerce data.

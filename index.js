import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";
import { google } from "googleapis";
import fs from "fs";
import path from "path";
import http from "http";
import open from "open";

// --- Config ---
const OAUTH_PATH = process.env.GSC_OAUTH_PATH || path.join(process.env.HOME, ".gsc-mcp", "gcp-oauth.keys.json");
const CREDS_PATH = process.env.GSC_CREDENTIALS_PATH || path.join(process.env.HOME, ".gsc-mcp", "credentials.json");
const SCOPES = ["https://www.googleapis.com/auth/webmasters.readonly"];
const REDIRECT_PORT = 3456;
const REDIRECT_URI = `http://localhost:${REDIRECT_PORT}`;

// --- Auth helpers ---
function loadOAuthKeys() {
  const raw = JSON.parse(fs.readFileSync(OAUTH_PATH, "utf-8"));
  return raw.installed || raw.web;
}

function getOAuth2Client() {
  const keys = loadOAuthKeys();
  return new google.auth.OAuth2(keys.client_id, keys.client_secret, REDIRECT_URI);
}

async function getAuthenticatedClient() {
  const oauth2 = getOAuth2Client();

  // Try loading saved credentials
  if (fs.existsSync(CREDS_PATH)) {
    const creds = JSON.parse(fs.readFileSync(CREDS_PATH, "utf-8"));
    oauth2.setCredentials(creds);

    // Check if token needs refresh
    if (creds.expiry_date && creds.expiry_date < Date.now() + 60000) {
      try {
        const { credentials } = await oauth2.refreshAccessToken();
        oauth2.setCredentials(credentials);
        fs.writeFileSync(CREDS_PATH, JSON.stringify(credentials, null, 2));
      } catch (e) {
        // Refresh failed — need re-auth
        return await doInteractiveAuth(oauth2);
      }
    }
    return oauth2;
  }

  // No saved credentials — interactive auth
  return await doInteractiveAuth(oauth2);
}

async function doInteractiveAuth(oauth2) {
  const authUrl = oauth2.generateAuthUrl({
    access_type: "offline",
    scope: SCOPES,
    prompt: "consent",
  });

  return new Promise((resolve, reject) => {
    const server = http.createServer(async (req, res) => {
      const url = new URL(req.url, `http://localhost:${REDIRECT_PORT}`);
      const code = url.searchParams.get("code");

      if (code) {
        try {
          const { tokens } = await oauth2.getToken(code);
          oauth2.setCredentials(tokens);

          // Save tokens
          const dir = path.dirname(CREDS_PATH);
          if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
          fs.writeFileSync(CREDS_PATH, JSON.stringify(tokens, null, 2));

          res.writeHead(200, { "Content-Type": "text/html" });
          res.end("<h1>GSC MCP authorized!</h1><p>You can close this tab and go back to Claude Code.</p>");
          server.close();
          resolve(oauth2);
        } catch (err) {
          res.writeHead(500);
          res.end("Auth failed: " + err.message);
          server.close();
          reject(err);
        }
      } else {
        res.writeHead(400);
        res.end("No auth code received");
      }
    });

    server.listen(REDIRECT_PORT, () => {
      console.error(`\n🔐 Opening browser for GSC authorization...\n${authUrl}\n`);
      open(authUrl);
    });
  });
}

// --- GSC API helpers ---
async function getSearchConsole() {
  const auth = await getAuthenticatedClient();
  return google.searchconsole({ version: "v1", auth });
}

async function getWebmasters() {
  const auth = await getAuthenticatedClient();
  return google.webmasters({ version: "v3", auth });
}

// --- Tool implementations ---
async function listSites() {
  const wm = await getWebmasters();
  const res = await wm.sites.list();
  return res.data.siteEntry || [];
}

async function querySearchAnalytics({ siteUrl, startDate, endDate, dimensions, rowLimit, dimensionFilterGroups, type }) {
  const sc = await getSearchConsole();
  const body = {
    startDate,
    endDate,
    dimensions: dimensions || ["query"],
    rowLimit: rowLimit || 100,
    type: type || "web",
  };
  if (dimensionFilterGroups) {
    body.dimensionFilterGroups = dimensionFilterGroups;
  }
  const res = await sc.searchanalytics.query({ siteUrl, requestBody: body });
  return res.data.rows || [];
}

async function getTopPages({ siteUrl, startDate, endDate, rowLimit }) {
  return querySearchAnalytics({
    siteUrl,
    startDate,
    endDate,
    dimensions: ["page"],
    rowLimit: rowLimit || 50,
  });
}

async function getQueryByPage({ siteUrl, startDate, endDate, pageUrl, rowLimit }) {
  return querySearchAnalytics({
    siteUrl,
    startDate,
    endDate,
    dimensions: ["query"],
    rowLimit: rowLimit || 100,
    dimensionFilterGroups: [
      {
        filters: [
          {
            dimension: "page",
            operator: "equals",
            expression: pageUrl,
          },
        ],
      },
    ],
  });
}

async function getGapZoneKeywords({ siteUrl, startDate, endDate, rowLimit }) {
  const rows = await querySearchAnalytics({
    siteUrl,
    startDate,
    endDate,
    dimensions: ["query"],
    rowLimit: rowLimit || 500,
  });

  // Filter gap zone: position 5-20, sort by impressions desc
  const gapZone = rows
    .filter((r) => r.position >= 5 && r.position <= 20)
    .sort((a, b) => b.impressions - a.impressions);

  return gapZone;
}

async function getKeywordsByPage({ siteUrl, startDate, endDate, rowLimit }) {
  const rows = await querySearchAnalytics({
    siteUrl,
    startDate,
    endDate,
    dimensions: ["query", "page"],
    rowLimit: rowLimit || 1000,
  });
  return rows;
}

async function compareRankings({ siteUrl, period1Start, period1End, period2Start, period2End, rowLimit }) {
  const [period1, period2] = await Promise.all([
    querySearchAnalytics({
      siteUrl,
      startDate: period1Start,
      endDate: period1End,
      dimensions: ["query"],
      rowLimit: rowLimit || 500,
    }),
    querySearchAnalytics({
      siteUrl,
      startDate: period2Start,
      endDate: period2End,
      dimensions: ["query"],
      rowLimit: rowLimit || 500,
    }),
  ]);

  // Build lookup for period 1
  const p1Map = {};
  for (const r of period1) {
    p1Map[r.keys[0]] = r;
  }

  // Compare
  const movements = [];
  for (const r of period2) {
    const keyword = r.keys[0];
    const prev = p1Map[keyword];
    if (prev) {
      const posChange = prev.position - r.position; // positive = improved
      if (Math.abs(posChange) >= 1) {
        movements.push({
          keyword,
          previousPosition: Math.round(prev.position * 10) / 10,
          currentPosition: Math.round(r.position * 10) / 10,
          change: Math.round(posChange * 10) / 10,
          impressions: r.impressions,
          clicks: r.clicks,
        });
      }
    }
  }

  movements.sort((a, b) => Math.abs(b.change) - Math.abs(a.change));
  return movements;
}

// --- MCP Server ---
const server = new Server(
  { name: "gsc-mcp", version: "1.0.0" },
  { capabilities: { tools: {} } }
);

server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: [
    {
      name: "gsc_list_sites",
      description: "List all sites verified in Google Search Console",
      inputSchema: { type: "object", properties: {} },
    },
    {
      name: "gsc_search_analytics",
      description: "Query search analytics data from GSC. Returns clicks, impressions, CTR, position for queries/pages. Supports filtering by page URL.",
      inputSchema: {
        type: "object",
        properties: {
          siteUrl: { type: "string", description: "Site URL as registered in GSC (e.g., https://www.example.com or sc-domain:example.com)" },
          startDate: { type: "string", description: "Start date (YYYY-MM-DD). Default: 90 days ago" },
          endDate: { type: "string", description: "End date (YYYY-MM-DD). Default: 3 days ago (latest reliable data)" },
          dimensions: {
            type: "array",
            items: { type: "string", enum: ["query", "page", "country", "device", "date"] },
            description: "Dimensions to group by. Default: ['query']",
          },
          rowLimit: { type: "number", description: "Max rows to return (1-25000). Default: 100" },
          pageFilter: { type: "string", description: "Optional: filter results to a specific page URL" },
        },
        required: ["siteUrl"],
      },
    },
    {
      name: "gsc_top_pages",
      description: "Get top performing pages by clicks/impressions from GSC",
      inputSchema: {
        type: "object",
        properties: {
          siteUrl: { type: "string", description: "Site URL as registered in GSC" },
          startDate: { type: "string", description: "Start date (YYYY-MM-DD)" },
          endDate: { type: "string", description: "End date (YYYY-MM-DD)" },
          rowLimit: { type: "number", description: "Max rows. Default: 50" },
        },
        required: ["siteUrl"],
      },
    },
    {
      name: "gsc_gap_zone",
      description: "Find 'gap zone' keywords — ranked positions 5-20 with high impressions. These are your best opportunities to reach page 1 with targeted effort.",
      inputSchema: {
        type: "object",
        properties: {
          siteUrl: { type: "string", description: "Site URL as registered in GSC" },
          startDate: { type: "string", description: "Start date (YYYY-MM-DD)" },
          endDate: { type: "string", description: "End date (YYYY-MM-DD)" },
          rowLimit: { type: "number", description: "Max rows to scan. Default: 500" },
        },
        required: ["siteUrl"],
      },
    },
    {
      name: "gsc_keywords_by_page",
      description: "Get keywords grouped by page — shows which queries each page ranks for. Useful for finding cannibalization and content gaps.",
      inputSchema: {
        type: "object",
        properties: {
          siteUrl: { type: "string", description: "Site URL as registered in GSC" },
          startDate: { type: "string", description: "Start date (YYYY-MM-DD)" },
          endDate: { type: "string", description: "End date (YYYY-MM-DD)" },
          rowLimit: { type: "number", description: "Max rows. Default: 1000" },
        },
        required: ["siteUrl"],
      },
    },
    {
      name: "gsc_compare_rankings",
      description: "Compare keyword rankings between two time periods. Shows which keywords improved, declined, or are new. Essential for weekly tracking.",
      inputSchema: {
        type: "object",
        properties: {
          siteUrl: { type: "string", description: "Site URL as registered in GSC" },
          period1Start: { type: "string", description: "First period start (YYYY-MM-DD) — the older period" },
          period1End: { type: "string", description: "First period end (YYYY-MM-DD)" },
          period2Start: { type: "string", description: "Second period start (YYYY-MM-DD) — the recent period" },
          period2End: { type: "string", description: "Second period end (YYYY-MM-DD)" },
          rowLimit: { type: "number", description: "Max rows per period. Default: 500" },
        },
        required: ["siteUrl", "period1Start", "period1End", "period2Start", "period2End"],
      },
    },
    {
      name: "gsc_query_page_detail",
      description: "Get all queries driving traffic to a specific page URL. Useful for understanding what a page ranks for and finding optimization opportunities.",
      inputSchema: {
        type: "object",
        properties: {
          siteUrl: { type: "string", description: "Site URL as registered in GSC" },
          pageUrl: { type: "string", description: "The full page URL to analyze" },
          startDate: { type: "string", description: "Start date (YYYY-MM-DD)" },
          endDate: { type: "string", description: "End date (YYYY-MM-DD)" },
          rowLimit: { type: "number", description: "Max rows. Default: 100" },
        },
        required: ["siteUrl", "pageUrl"],
      },
    },
  ],
}));

server.setRequestHandler(CallToolRequestSchema, async (request) => {
  const { name, arguments: args } = request.params;

  // Default dates: 90 days ago to 3 days ago
  const now = new Date();
  const defaultEnd = new Date(now);
  defaultEnd.setDate(defaultEnd.getDate() - 3);
  const defaultStart = new Date(defaultEnd);
  defaultStart.setDate(defaultStart.getDate() - 90);
  const fmt = (d) => d.toISOString().split("T")[0];

  try {
    switch (name) {
      case "gsc_list_sites": {
        const sites = await listSites();
        return {
          content: [{ type: "text", text: JSON.stringify(sites, null, 2) }],
        };
      }

      case "gsc_search_analytics": {
        const filterGroups = args.pageFilter
          ? [{ filters: [{ dimension: "page", operator: "equals", expression: args.pageFilter }] }]
          : undefined;
        const rows = await querySearchAnalytics({
          siteUrl: args.siteUrl,
          startDate: args.startDate || fmt(defaultStart),
          endDate: args.endDate || fmt(defaultEnd),
          dimensions: args.dimensions || ["query"],
          rowLimit: args.rowLimit || 100,
          dimensionFilterGroups: filterGroups,
        });
        return {
          content: [
            {
              type: "text",
              text: `Found ${rows.length} rows for ${args.siteUrl}\n\n${JSON.stringify(rows, null, 2)}`,
            },
          ],
        };
      }

      case "gsc_top_pages": {
        const rows = await getTopPages({
          siteUrl: args.siteUrl,
          startDate: args.startDate || fmt(defaultStart),
          endDate: args.endDate || fmt(defaultEnd),
          rowLimit: args.rowLimit,
        });
        return {
          content: [{ type: "text", text: JSON.stringify(rows, null, 2) }],
        };
      }

      case "gsc_gap_zone": {
        const rows = await getGapZoneKeywords({
          siteUrl: args.siteUrl,
          startDate: args.startDate || fmt(defaultStart),
          endDate: args.endDate || fmt(defaultEnd),
          rowLimit: args.rowLimit,
        });
        return {
          content: [
            {
              type: "text",
              text: `Found ${rows.length} gap zone keywords (position 5-20)\n\n${JSON.stringify(rows, null, 2)}`,
            },
          ],
        };
      }

      case "gsc_keywords_by_page": {
        const rows = await getKeywordsByPage({
          siteUrl: args.siteUrl,
          startDate: args.startDate || fmt(defaultStart),
          endDate: args.endDate || fmt(defaultEnd),
          rowLimit: args.rowLimit,
        });
        return {
          content: [{ type: "text", text: JSON.stringify(rows, null, 2) }],
        };
      }

      case "gsc_compare_rankings": {
        const movements = await compareRankings({
          siteUrl: args.siteUrl,
          period1Start: args.period1Start,
          period1End: args.period1End,
          period2Start: args.period2Start,
          period2End: args.period2End,
          rowLimit: args.rowLimit,
        });
        const improved = movements.filter((m) => m.change > 0);
        const declined = movements.filter((m) => m.change < 0);
        return {
          content: [
            {
              type: "text",
              text: `Ranking changes: ${improved.length} improved, ${declined.length} declined\n\n${JSON.stringify(movements, null, 2)}`,
            },
          ],
        };
      }

      case "gsc_query_page_detail": {
        const rows = await getQueryByPage({
          siteUrl: args.siteUrl,
          startDate: args.startDate || fmt(defaultStart),
          endDate: args.endDate || fmt(defaultEnd),
          pageUrl: args.pageUrl,
          rowLimit: args.rowLimit,
        });
        return {
          content: [
            {
              type: "text",
              text: `Found ${rows.length} queries for ${args.pageUrl}\n\n${JSON.stringify(rows, null, 2)}`,
            },
          ],
        };
      }

      default:
        return {
          content: [{ type: "text", text: `Unknown tool: ${name}` }],
          isError: true,
        };
    }
  } catch (error) {
    return {
      content: [{ type: "text", text: `Error: ${error.message}` }],
      isError: true,
    };
  }
});

// --- Start ---
async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error("GSC MCP server running");
}

main().catch(console.error);

// index.mjs - Rights MCP (v0.3 simple & lenient)
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import * as cheerio from "cheerio";

const UA = "rights-mcp/0.3 (+contact@example.com)";
const server = new McpServer({ name: "rights-mcp", version: "0.3.0" });

// --- utils ---
async function fetchHtml(url) {
  const res = await fetch(url, { headers: { "User-Agent": UA } });
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
  return await res.text();
}
const norm = (t="") => t.replace(/\s+/g, " ").trim();
const badHref = h => !h || h === "#" || h.toLowerCase().startsWith("javascript:");
const isPdf = u => /\.pdf(\?|$)/i.test(u);
const sameHost = (base, u) => { try {
  const b = new URL(base); const c = new URL(u, base); return b.host === c.host;
} catch { return false; }};

// זיהוי "נראה כמו עמוד טפסים/קטגוריה" בצורה רכה
const looksLikeFormsPage = u => /\/Forms\//i.test(u) || /formsonline/i.test(u) || /form|forms/i.test(u);
const looksLikeFormLink = (u, title) => {
  if (isPdf(u)) return {match:true, type:"pdf"};
  const t = (title||"").toLowerCase();
  const l = u.toLowerCase();
  const hit = looksLikeFormsPage(u) || /(טופס|טפסים|בקשה|הגשה)/.test(title||"") || /apply|application|submit|online/.test(t) || /apply|application|submit|online/.test(l);
  return {match:hit, type: hit ? "link" : null};
};

function uniqBy(arr, keyFn){ const s=new Set(), out=[]; for(const x of arr){const k=keyFn(x); if(!s.has(k)){s.add(k); out.push(x);} } return out; }

// --- tools ---
server.registerTool(
  "hello_world",
  { title:"Hello World", description:"בדיקה פשוטה", inputSchema:{} },
  async () => ({ content:[{type:"text", text:"Hello from rights-mcp 🎉"}] })
);

server.registerTool(
  "extract_forms",
  {
    title: "Extract forms/links (lenient)",
    description: "שולף קישורי טפסים מעמוד. פרמטרים: url (חובה), depth=0|1, only=['pdf'|'link']",
    inputSchema: { url: z.string().url(), depth: z.number().int().min(0).max(1).optional(), only: z.array(z.enum(["pdf","link"])).optional() }
  },
  async ({ url, depth = 0, only }) => {
    const visited = new Set(); const results = [];
    async function scrape(pageUrl){
      if(visited.has(pageUrl)) return; visited.add(pageUrl);
      const html = await fetchHtml(pageUrl);
      const $ = cheerio.load(html);

      $("a").each((_, a)=>{
        const title = norm($(a).text());
        const href = $(a).attr("href") || "";
        if (badHref(href)) return;

        const abs = new URL(href, pageUrl).href;
        const {match, type} = looksLikeFormLink(abs, title);
        if(!match) return;

        results.push({ title, url: abs, type: isPdf(abs) ? "pdf" : (type || "link") });
      });
    }

    // עמוד ראשי
    await scrape(url);

    // עומק 1: כנס לעמודי קטגוריות מאותו דומיין בלבד
    if (depth === 1) {
      const cats = uniqBy(
        results.filter(it => it.type==="link" && sameHost(url, it.url) && looksLikeFormsPage(it.url)),
        it => it.url
      );
      for (const c of cats) {
        try { await scrape(c.url); await new Promise(r=>setTimeout(r,150)); } catch {}
      }
    }

    let items = uniqBy(results, it => it.title + "|" + it.url);
    if (only?.length) { const allow = new Set(only); items = items.filter(it => allow.has(it.type)); }

    return { content:[{ type:"text", text: JSON.stringify({ source:url, depth, count:items.length, items }, null, 2) }] };
  }
);

server.registerTool(
  "search_in_page",
  {
    title:"Search text in page",
    description:"מוצא קטע טקסט רלוונטי בעמוד",
    inputSchema:{ url:z.string().url(), query:z.string().min(2) }
  },
  async ({url, query})=>{
    const html = await fetchHtml(url);
    const $ = cheerio.load(html);
    const text = $("body").text().replace(/\s+/g," ").trim();
    const idx = text.toLowerCase().indexOf(query.toLowerCase());
    const snippet = idx>=0 ? text.slice(Math.max(0, idx-120), Math.min(text.length, idx+120)) : null;
    return { content:[{type:"text", text: JSON.stringify({found: idx>=0, snippet}, null, 2)}] };
  }
);

// --- run ---
const transport = new StdioServerTransport();
await server.connect(transport);

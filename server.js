import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, normalize, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { ORDER_SCHEMA, SYSTEM_PROMPT, normalizeOrder, parseModelJson } from "./lib/order.js";

const root = fileURLToPath(new URL(".", import.meta.url));
const publicDir = join(root, "public");
const samplesPath = join(root, "samples", "index.json");

await loadEnvFile(join(root, ".env"));

const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || "127.0.0.1";
const MODEL = process.env.GROK_MODEL || "grok-4.7";
const API_URL = "https://api.x.ai/v1/chat/completions";
const MAX_EMAIL_CHARS = 40_000;
const REQUEST_TIMEOUT_MS = 90_000;

const catalog = JSON.parse(await readFile(samplesPath, "utf8"));
if (!Array.isArray(catalog) || catalog.length === 0) {
  throw new Error("samples/index.json must list at least one sample email.");
}
for (const entry of catalog) {
  await readFile(sampleFile(entry), "utf8");
}

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".svg": "image/svg+xml",
};

const SECURITY_HEADERS = {
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "Content-Security-Policy": [
    "default-src 'self'",
    "style-src 'self' https://fonts.googleapis.com",
    "font-src https://fonts.gstatic.com",
    "img-src 'self'",
    "script-src 'self'",
    "connect-src 'self'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join("; "),
};

const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);
    if (url.pathname === "/api/health" && req.method === "GET") {
      return sendJson(res, 200, {
        ok: true,
        hasKey: Boolean(process.env.XAI_API_KEY?.trim()),
        model: MODEL,
      });
    }
    if (url.pathname === "/api/samples" && req.method === "GET") {
      return sendJson(
        res,
        200,
        catalog.map(({ id, label, blurb }) => ({ id, label, blurb })),
      );
    }
    if (url.pathname.startsWith("/api/samples/") && req.method === "GET") {
      let sampleId = "";
      try {
        sampleId = decodeURIComponent(url.pathname.slice("/api/samples/".length));
      } catch {
        return sendJson(res, 400, { error: "Bad sample id." });
      }
      return sendSample(res, sampleId);
    }
    if (url.pathname === "/api/extract" && req.method === "POST") {
      return sendExtract(req, res);
    }
    if (url.pathname.startsWith("/api/")) {
      return sendJson(res, 404, { error: "Not found." });
    }
    if (req.method !== "GET" && req.method !== "HEAD") {
      return sendJson(res, 405, { error: "Method not allowed." });
    }
    return sendStatic(req, res, url.pathname);
  } catch (error) {
    if (res.headersSent) return;
    const status = error.status || 500;
    console.error(error instanceof Error ? error.message : "Request failed");
    return sendJson(res, status, { error: status === 500 ? "Something went wrong." : error.message });
  }
});

server.listen(PORT, HOST, () => {
  console.log(`Order Brief listening on http://${HOST}:${PORT}`);
  console.log(`Loaded ${catalog.length} sample emails. Model: ${MODEL}.`);
  if (!process.env.XAI_API_KEY?.trim()) {
    console.warn("XAI_API_KEY is not set. Copy .env.example to .env and add a key.");
  }
});

async function sendExtract(req, res) {
  const raw = await readBody(req, 1_000_000);
  let body;
  try {
    body = JSON.parse(raw || "{}");
  } catch {
    return sendJson(res, 400, { error: "Send the email as JSON: { \"email\": \"...\" }." });
  }
  const email = typeof body.email === "string" ? body.email.trim() : "";
  if (!email) return sendJson(res, 400, { error: "Paste an email first." });
  if (email.length > MAX_EMAIL_CHARS) {
    return sendJson(res, 413, { error: "That email is too long for this demo (40,000 characters)." });
  }

  try {
    const order = await extractOrder(email);
    return sendJson(res, 200, { order, model: MODEL });
  } catch (error) {
    const status = error.status || 502;
    console.error(`extract failed (${status}): ${error.message}`);
    return sendJson(res, status, { error: error.message, code: error.code || "upstream" });
  }
}

async function extractOrder(email) {
  const key = process.env.XAI_API_KEY?.trim();
  if (!key) {
    throw Object.assign(
      new Error("No API key yet. Add XAI_API_KEY to .env and restart the server."),
      { status: 503, code: "missing_key" },
    );
  }

  let result = await complete(key, email, "schema");
  if (result.status === 400 || result.status === 422) {
    result = await complete(key, email, "json");
  }
  if (result.status === 401 || result.status === 403) {
    throw Object.assign(new Error("The API key was rejected. Check XAI_API_KEY and restart."), {
      status: 502,
      code: "rejected_key",
    });
  }
  if (result.status === 429) {
    throw Object.assign(new Error("Grok is rate limiting requests. Wait a moment and try again."), {
      status: 502,
      code: "rate_limit",
    });
  }
  if (!result.ok) {
    throw Object.assign(new Error(upstreamMessage(result.payload, result.status)), {
      status: 502,
      code: "upstream",
    });
  }

  const text = messageText(result.payload?.choices?.[0]?.message);
  let parsed;
  try {
    parsed = parseModelJson(text);
  } catch {
    throw Object.assign(new Error("Grok returned something that was not an order card."), {
      status: 502,
      code: "bad_json",
    });
  }
  return normalizeOrder(parsed);
}

async function complete(key, email, mode) {
  const body = {
    model: MODEL,
    temperature: 0,
    messages: [
      {
        role: "system",
        content:
          mode === "schema"
            ? SYSTEM_PROMPT
            : `${SYSTEM_PROMPT}\n\nRespond with a single JSON object and no other text.`,
      },
      { role: "user", content: email },
    ],
    response_format:
      mode === "schema"
        ? {
            type: "json_schema",
            json_schema: { name: "order_brief", strict: true, schema: ORDER_SCHEMA },
          }
        : { type: "json_object" },
  };
  if (mode === "schema") body.reasoning_effort = "low";

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const response = await fetch(API_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${key}`,
      },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    const payload = await response.json().catch(() => ({}));
    console.log(`grok ${mode} ${response.status} (${email.length} chars)`);
    return { ok: response.ok, status: response.status, payload };
  } catch (error) {
    if (error?.name === "AbortError") {
      throw Object.assign(new Error("The Grok request timed out. Try again."), {
        status: 504,
        code: "timeout",
      });
    }
    throw Object.assign(new Error("Could not reach the Grok API."), { status: 502, code: "network" });
  } finally {
    clearTimeout(timer);
  }
}

function messageText(message) {
  if (!message) return "";
  if (typeof message.refusal === "string" && message.refusal.trim()) {
    throw Object.assign(new Error("Grok declined to read that email."), { status: 502, code: "refusal" });
  }
  const { content } = message;
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content.map((part) => part?.text || part?.content || "").join("");
  }
  return "";
}

function upstreamMessage(payload, status) {
  const message = payload?.error?.message || payload?.error || payload?.message;
  if (typeof message === "string" && message.length > 0 && message.length < 300 && !/bearer|api[_-]?key/i.test(message)) {
    return message;
  }
  return `Grok request failed (${status}).`;
}

async function sendSample(res, id) {
  if (!/^[\w-]+$/.test(id)) return sendJson(res, 404, { error: "Sample not found." });
  const entry = catalog.find((sample) => sample.id === id);
  if (!entry) return sendJson(res, 404, { error: "Sample not found." });
  const text = await readFile(sampleFile(entry), "utf8");
  res.writeHead(200, {
    ...SECURITY_HEADERS,
    "Content-Type": "text/plain; charset=utf-8",
    "Cache-Control": "no-store",
  });
  res.end(text);
}

function sampleFile(entry) {
  const base = entry?.file;
  if (typeof base !== "string" || !/^[\w.-]+$/.test(base)) {
    throw Object.assign(new Error("Sample catalog is invalid."), { status: 500 });
  }
  return join(root, "samples", base);
}

async function sendStatic(req, res, pathname) {
  const rel = pathname === "/" ? "index.html" : pathname.replace(/^\/+/, "");
  if (!rel || rel.split("/").some((part) => part === ".." || part === "." || part === "")) {
    return sendJson(res, 404, { error: "Not found." });
  }
  const filePath = normalize(join(publicDir, rel));
  if (filePath !== publicDir && !filePath.startsWith(publicDir + sep)) {
    return sendJson(res, 404, { error: "Not found." });
  }
  const type = MIME[extname(filePath)];
  if (!type) return sendJson(res, 404, { error: "Not found." });
  try {
    const body = await readFile(filePath);
    res.writeHead(200, {
      ...SECURITY_HEADERS,
      "Content-Type": type,
      "Cache-Control": "no-store",
    });
    if (req.method === "HEAD") res.end();
    else res.end(body);
  } catch {
    sendJson(res, 404, { error: "Not found." });
  }
}

function sendJson(res, status, payload) {
  res.writeHead(status, {
    ...SECURITY_HEADERS,
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
  });
  res.end(JSON.stringify(payload));
}

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let settled = false;
    const fail = (error) => {
      if (settled) return;
      settled = true;
      reject(error);
    };
    const ok = (value) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > limit) {
        fail(Object.assign(new Error("Request body is too large."), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => ok(Buffer.concat(chunks).toString("utf8")));
    req.on("error", fail);
  });
}

async function loadEnvFile(filePath) {
  let text;
  try {
    text = await readFile(filePath, "utf8");
  } catch {
    return;
  }
  for (const line of text.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq <= 0) continue;
    const key = trimmed.slice(0, eq).trim().replace(/^export\s+/, "");
    let value = trimmed.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (!process.env[key]) process.env[key] = value;
  }
}

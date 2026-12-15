import express from "express";
import cors from "cors";
import crypto from "node:crypto";

const app = express();
const PORT = process.env.PORT || 8080;
const MAX_BYTES = 2 * 1024 * 1024 * 1024;
const CATEGORIES = new Set(["SAFAR", "PATHSHALA", "TRAVEL_EXPLORATION", "COMMUNITY"]);
const ALLOWED_ORIGINS = new Set(
  (process.env.ALLOWED_ORIGINS || "").split(",").map(x => x.trim()).filter(Boolean)
);
const secret = () => process.env.INVITE_SIGNING_SECRET || "";
const adminKey = () => process.env.ADMIN_KEY || "";

app.disable("x-powered-by");
app.use((req, res, next) => {
  res.set({
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Referrer-Policy": "no-referrer",
    "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
    "Cache-Control": "no-store"
  });
  next();
});
app.use(cors({
  origin(origin, callback) {
    if (!origin) return callback(null, false);
    return callback(null, ALLOWED_ORIGINS.has(origin));
  },
  methods: ["GET", "POST"],
  allowedHeaders: ["Content-Type", "x-admin-key"],
  maxAge: 600
}));
app.use(express.json({ limit: "32kb", strict: true }));

function requireAllowedBrowserOrigin(req, res, next) {
  const origin = req.get("Origin");
  if (!origin || !ALLOWED_ORIGINS.has(origin)) {
    return res.status(403).json({ error: "This website origin is not authorised." });
  }
  next();
}

const b64 = value => Buffer.from(value).toString("base64url");
const safeEqual = (a, b) => {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
};

function requireSecret(value, name) {
  if (typeof value !== "string" || Buffer.byteLength(value, "utf8") < 32) {
    throw new Error(name + " must be configured as a random secret of at least 32 bytes.");
  }
}
function sign(payload) {
  requireSecret(secret(), "INVITE_SIGNING_SECRET");
  const body = b64(JSON.stringify(payload));
  const sig = crypto.createHmac("sha256", secret()).update(body).digest("base64url");
  return body + "." + sig;
}
function readInvite(token) {
  requireSecret(secret(), "INVITE_SIGNING_SECRET");
  if (typeof token !== "string" || token.length > 4096) throw new Error("Invalid invitation link.");
  const [body, sig, extra] = token.split(".");
  if (!body || !sig || extra) throw new Error("Invalid invitation link.");
  const expected = crypto.createHmac("sha256", secret()).update(body).digest("base64url");
  if (!safeEqual(sig, expected)) throw new Error("Invalid invitation link.");
  const data = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
  if (!data.exp || !Number.isFinite(data.exp) || data.exp < Date.now()) throw new Error("This invitation has expired.");
  if (typeof data.id !== "string" || !/^[0-9a-f-]{36}$/i.test(data.id)) throw new Error("Invalid invitation link.");
  if (typeof data.guest !== "string" || !data.guest.trim() || data.guest.length > 100) throw new Error("Invalid invitation link.");
  if (!CATEGORIES.has(data.category)) throw new Error("Invalid submission category.");
  return data;
}

// Best-effort per-invitation throttling. For multi-instance deployments, add a
// shared limiter (for example Memorystore/Redis) before increasing traffic.
const inviteWindows = new Map();
function consumeInviteLimit(inviteId) {
  const now = Date.now();
  const windowMs = 15 * 60 * 1000;
  const limit = 20;
  let entry = inviteWindows.get(inviteId);
  if (!entry || now >= entry.resetAt) {
    entry = { count: 0, resetAt: now + windowMs };
    inviteWindows.set(inviteId, entry);
  }
  // Bound memory and discard expired entries.
  if (inviteWindows.size > 5000) {
    for (const [key, value] of inviteWindows) {
      if (now >= value.resetAt) inviteWindows.delete(key);
    }
  }
  entry.count += 1;
  return entry.count <= limit;
}

let cachedAccessToken = null;
let tokenExpiresAt = 0;
async function accessToken() {
  if (cachedAccessToken && Date.now() < tokenExpiresAt - 60000) return cachedAccessToken;
  const form = new URLSearchParams({
    client_id: process.env.GOOGLE_CLIENT_ID || "",
    client_secret: process.env.GOOGLE_CLIENT_SECRET || "",
    refresh_token: process.env.GOOGLE_REFRESH_TOKEN || "",
    grant_type: "refresh_token"
  });
  if (!form.get("client_id") || !form.get("client_secret") || !form.get("refresh_token")) {
    throw new Error("Google Drive credentials are not configured.");
  }
  const r = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: form,
    signal: AbortSignal.timeout(15000)
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error("Google Drive authorisation failed (" + r.status + ").");
  if (!data.access_token) throw new Error("Google did not return an access token.");
  cachedAccessToken = data.access_token;
  tokenExpiresAt = Date.now() + (data.expires_in || 3600) * 1000;
  return cachedAccessToken;
}
async function drive(path, options = {}) {
  const token = await accessToken();
  const r = await fetch("https://www.googleapis.com/drive/v3" + path, {
    ...options,
    headers: { Authorization: "Bearer " + token, ...options.headers },
    signal: options.signal || AbortSignal.timeout(20000)
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error("Google Drive request failed (" + r.status + ").");
  return data;
}
const esc = s => String(s).replace(/\\/g, "\\\\").replace(/'/g, "\\'");
const safeFolderName = value => String(value).replace(/[\\/\\\\\\x00-\\x1f\\x7f]/g, " ").replace(/\\s+/g, " ").trim().slice(0, 80);

async function ensureFolder(name, parentId) {
  const safeName = safeFolderName(name);
  if (!safeName) throw new Error("Invalid folder name.");
  const q = "name = '" + esc(safeName) + "' and mimeType = 'application/vnd.google-apps.folder' and '" + parentId + "' in parents and trashed = false";
  const found = await drive("/files?q=" + encodeURIComponent(q) + "&fields=files(id,name)&pageSize=10");
  if (found.files?.length) return found.files[0].id;
  const created = await drive("/files?fields=id,name", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: safeName, mimeType: "application/vnd.google-apps.folder", parents: [parentId] })
  });
  return created.id;
}

app.get("/health", (req, res) => res.json({ ok: true, service: "rumleex-media-upload" }));

app.get("/api/validate", requireAllowedBrowserOrigin, (req, res) => {
  try {
    const invite = readInvite(req.query.invite);
    res.json({ ok: true, guest: invite.guest, category: invite.category, expiresAt: invite.exp });
  } catch {
    res.status(401).json({ error: "Invitation is invalid or expired. Contact RuMLeEx." });
  }
});

// Admin-only endpoint. Keep ADMIN_KEY private and send it only from a trusted admin tool.
app.post("/api/admin/invite", (req, res) => {
  const origin = req.get("Origin");
  if (origin && !ALLOWED_ORIGINS.has(origin)) {
    return res.status(403).json({ error: "This website origin is not authorised." });
  }
  if (!adminKey() || Buffer.byteLength(adminKey(), "utf8") < 32 ||
      !safeEqual(req.get("x-admin-key") || "", adminKey())) {
    return res.status(401).json({ error: "Not authorised." });
  }
  const guest = String(req.body.guest || "").replace(/[\\x00-\\x1f\\x7f]/g, " ").trim().slice(0, 100);
  const category = String(req.body.category || "");
  const days = Math.min(Math.max(Number(req.body.days) || 14, 1), 30);
  if (!guest || !CATEGORIES.has(category)) {
    return res.status(400).json({ error: "Guest name and valid category are required." });
  }
  try {
    const token = sign({ id: crypto.randomUUID(), guest, category, exp: Date.now() + days * 86400000 });
    const site = (process.env.SITE_URL || "https://rumleex.github.io/RuMLeEx-Website").replace(/\\/$/, "");
    res.json({ inviteUrl: site + "/media-submission/?invite=" + encodeURIComponent(token), expiresInDays: days });
  } catch (err) {
    console.error("Invite creation failed:", err.message);
    res.status(503).json({ error: "Invitation service is not configured." });
  }
});

app.post("/api/upload-session", requireAllowedBrowserOrigin, async (req, res) => {
  let invite;
  try {
    invite = readInvite(req.body.invite);
  } catch {
    return res.status(401).json({ error: "Invitation is invalid or expired. Contact RuMLeEx." });
  }
  if (!consumeInviteLimit(invite.id)) {
    return res.status(429).json({ error: "Too many upload attempts for this invitation. Please try again later." });
  }

  const fileName = String(req.body.fileName || "").replace(/[\\/\\\\\\x00-\\x1f\\x7f]/g, "_").trim().slice(0, 180);
  const mimeType = String(req.body.mimeType || "").trim().toLowerCase();
  const size = Number(req.body.size);
  const contributor = String(req.body.contributor || invite.guest).replace(/[\\x00-\\x1f\\x7f]/g, " ").trim().slice(0, 100);
  const notes = String(req.body.notes || "").replace(/[\\x00-\\x08\\x0b\\x0c\\x0e-\\x1f\\x7f]/g, " ").slice(0, 800);

  if (!fileName || !Number.isFinite(size) || size < 1 || size > MAX_BYTES) {
    return res.status(400).json({ error: "File must be between 1 byte and 2 GB." });
  }
  if (!/^video\\/[a-z0-9.+-]{1,90}$/.test(mimeType)) {
    return res.status(400).json({ error: "Video files only." });
  }
  const root = process.env.DRIVE_ROOT_FOLDER_ID;
  if (!root) return res.status(503).json({ error: "Upload service is not configured." });

  try {
    const categoryFolder = await ensureFolder(invite.category, root);
    const guestFolder = await ensureFolder(invite.guest, categoryFolder);
    const metadata = {
      name: fileName,
      mimeType,
      parents: [guestFolder],
      description: "RuMLeEx contributor upload. Review before use. Contributor: " +
        contributor + "; Invite ID: " + invite.id + "; Notes: " + notes
    };
    const token = await accessToken();
    const r = await fetch("https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&fields=id,name,mimeType,size,createdTime", {
      method: "POST",
      headers: {
        Authorization: "Bearer " + token,
        "Content-Type": "application/json; charset=UTF-8",
        "X-Upload-Content-Type": mimeType,
        "X-Upload-Content-Length": String(size)
      },
      body: JSON.stringify(metadata),
      signal: AbortSignal.timeout(20000)
    });
    if (!r.ok) throw new Error("Google Drive upload session request failed (" + r.status + ").");
    const uploadUrl = r.headers.get("location");
    if (!uploadUrl || !uploadUrl.startsWith("https://www.googleapis.com/upload/")) {
      throw new Error("Google Drive returned an unexpected upload URL.");
    }
    res.set("Cache-Control", "no-store, private");
    res.json({ uploadUrl });
  } catch (err) {
    console.error("Upload session creation failed:", err.message);
    res.status(502).json({ error: "Unable to start the upload right now. Please contact RuMLeEx." });
  }
});

app.listen(PORT, () => console.log("RuMLeEx upload backend listening on " + PORT));

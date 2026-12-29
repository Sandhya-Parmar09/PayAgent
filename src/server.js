import "dotenv/config";
import express from "express";
import { fileURLToPath } from "url";
import { dirname, join } from "path";
import { runTurn, confirmAction, resetSession } from "./agent.js";
import { executeTool } from "./tools.js";
import { addPastPayment, overview } from "./clients.js";
import { paypalMeta } from "./paypal.js";
import { initDb } from "./db.js";
import { authRoutes, currentUser, limit, requireUser, run } from "./auth.js";

const publicDir = join(dirname(fileURLToPath(import.meta.url)), "..", "public");
const app = express();
app.set("trust proxy", 1); // Render sits in front and handles https
app.use(express.json());

const REQUIRED = ["DATABASE_URL", "PAYPAL_CLIENT_ID", "PAYPAL_CLIENT_SECRET", "GEMINI_API_KEY"];
const missingConfig = () => REQUIRED.filter((name) => !process.env[name]);

function friendlyError(err) {
  const msg = (err?.message || "").toLowerCase();
  if (msg.includes("fetch failed") || msg.includes("network") || msg.includes("timeout")) {
    return "Couldn't reach Gemini or PayPal. Check your connection and try again.";
  }
  if (msg.includes("503") || msg.includes("unavailable") || msg.includes("high demand") || msg.includes("overloaded")) {
    return "Gemini is busy right now. Try again in a minute.";
  }
  if (msg.includes("currency code is not valid")) {
    return "PayPal can't create an invoice in that currency. Try a supported one like USD, EUR, or GBP (PayPal invoicing doesn't support INR).";
  }
  if (msg.startsWith("paypal") || err?.status) return err.message;
  return "Something went wrong. Try again.";
}

app.get("/", run(async (req, res) => {
  const page = (await currentUser(req)) ? "index.html" : "home.html";
  res.set("Cache-Control", "no-store").sendFile(join(publicDir, page));
}));
app.get(["/login", "/signup"], run(async (req, res) => {
  const user = await currentUser(req);
  if (user && !user.is_guest) return res.redirect("/");
  res.set("Cache-Control", "no-store").sendFile(join(publicDir, "login.html"));
}));
app.use(express.static(publicDir, { index: false }));

app.get("/api/health", (req, res) => {
  const missing = missingConfig();
  res.json({ ok: missing.length === 0, missing, env: paypalMeta.env });
});
app.use("/api", authRoutes);

// Everything below needs a logged-in user and only touches their invoices.
app.use("/api", run(requireUser));

app.get("/api/me", (req, res) => res.json({ name: req.user.name, email: req.user.email, guest: req.user.is_guest }));

app.post("/api/chat", limit(40, 10, (req) => req.user.id), run(async (req, res) => {
  const { sessionId, message, currency } = req.body || {};
  if (!sessionId || !message) return res.status(400).json({ error: "sessionId and message are required" });
  res.json(await runTurn(req.user.id, sessionId, String(message).slice(0, 4000), { defaultCurrency: currency }));
}));

app.post("/api/confirm", run(async (req, res) => {
  const { sessionId, action } = req.body || {};
  if (!sessionId || !action) return res.status(400).json({ error: "sessionId and action are required" });
  res.json({ result: await confirmAction(req.user.id, sessionId, action) });
}));

app.get("/api/invoices", run(async (req, res) => {
  res.json(await overview(req.user.id));
}));

app.post("/api/payments", run(async (req, res) => {
  res.json(await addPastPayment(req.user.id, req.body || {}));
}));

app.get("/api/invoices/:id", run(async (req, res) => {
  res.json(await executeTool(req.user.id, "get_invoice", { invoiceId: req.params.id }));
}));

app.get("/api/insights", run(async (req, res) => {
  res.json(await executeTool(req.user.id, "get_insights"));
}));

app.post("/api/reset", (req, res) => {
  const { sessionId } = req.body || {};
  if (sessionId) resetSession(req.user.id, sessionId);
  res.json({ ok: true });
});

app.use((err, req, res, next) => {
  if (!err.status) console.error(err);
  res.status(err.status || 500).json({ error: friendlyError(err) });
});

if (!process.env.DATABASE_URL) {
  console.error("DATABASE_URL is not set. PayAgent needs a Postgres database (see README).");
  process.exit(1);
}
await initDb();

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  const missing = missingConfig();
  console.log(`PayAgent running on http://localhost:${PORT} (PayPal ${paypalMeta.env})`);
  if (missing.length) console.log(`Missing env vars: ${missing.join(", ")} (see .env.example)`);
});

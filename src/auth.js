import { createHash, randomBytes, scrypt, timingSafeEqual } from "crypto";
import { promisify } from "util";
import express from "express";
import { query } from "./db.js";
import { addHistory, addSamples } from "./demo.js";

const scryptAsync = promisify(scrypt);
const COOKIE = "payagent_login";
const MAX_AGE = 14 * 24 * 60 * 60 * 1000;

async function hashPassword(password) {
  const salt = randomBytes(16);
  const key = await scryptAsync(password, salt, 64);
  return `${salt.toString("hex")}:${key.toString("hex")}`;
}

async function checkPassword(password, stored) {
  const [salt, key] = stored.split(":").map((s) => Buffer.from(s, "hex"));
  return timingSafeEqual(await scryptAsync(password, salt, 64), key);
}

// Checked when the email is unknown, so both failures take the same time.
const dummyHash = await hashPassword(randomBytes(16).toString("hex"));

const hashToken = (token) => createHash("sha256").update(token).digest("hex");

function readToken(req) {
  const match = (req.headers.cookie || "").match(new RegExp(`(?:^|;\\s*)${COOKIE}=([a-f0-9]+)`));
  return match && match[1];
}

// Express 4 doesn't catch errors from async handlers.
export const run = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

export async function currentUser(req) {
  const token = readToken(req);
  if (!token) return null;
  const { rows } = await query(
    `SELECT u.id, u.name, u.email, u.is_guest FROM logins l JOIN users u ON u.id = l.user_id
     WHERE l.token_hash = $1 AND l.expires_at > now()`,
    [hashToken(token)],
  );
  return rows[0] || null;
}

export async function requireUser(req, res, next) {
  req.user = await currentUser(req);
  if (!req.user) return res.status(401).json({ error: "Please log in" });
  next();
}

export function limit(max, minutes, key) {
  const hits = new Map();
  setInterval(() => hits.clear(), minutes * 60_000).unref();
  return (req, res, next) => {
    const k = key(req);
    const n = (hits.get(k) || 0) + 1;
    hits.set(k, n);
    if (n > max) return res.status(429).json({ error: "Too many tries. Wait a few minutes and try again." });
    next();
  };
}

const cookieOptions = (req) => ({ httpOnly: true, sameSite: "lax", secure: req.secure, path: "/" });

async function startLogin(req, res, user) {
  const token = randomBytes(32).toString("hex");
  await query("INSERT INTO logins (token_hash, user_id, expires_at) VALUES ($1, $2, $3)", [
    hashToken(token),
    user.id,
    new Date(Date.now() + MAX_AGE),
  ]);
  res.cookie(COOKIE, token, { ...cookieOptions(req), maxAge: MAX_AGE });
  res.json({ name: user.name, email: user.email });
}

const text = (v) => (typeof v === "string" ? v : "");

export const authRoutes = express.Router();

authRoutes.use(["/signup", "/login"], limit(20, 15, (req) => req.ip));

authRoutes.post("/signup", run(async (req, res) => {
  const name = text(req.body?.name).trim();
  const email = text(req.body?.email).trim().toLowerCase();
  const password = text(req.body?.password);
  if (!name || name.length > 80) return res.status(400).json({ error: "Enter your name" });
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return res.status(400).json({ error: "Enter a valid email address" });
  }
  if (password.length < 8 || password.length > 200) {
    return res.status(400).json({ error: "Use a password with at least 8 characters" });
  }
  const taken = await query("SELECT 1 FROM users WHERE email = $1", [email]);
  const hash = await hashPassword(password);
  const guest = await currentUser(req);
  let rows = [];
  if (!taken.rowCount && guest?.is_guest) {
    // Turn the guest into a real account so they keep their invoices.
    ({ rows } = await query(
      `UPDATE users SET name = $1, email = $2, password_hash = $3, is_guest = false
       WHERE id = $4 AND is_guest RETURNING id, name, email`,
      [name, email, hash, guest.id],
    ));
  } else if (!taken.rowCount) {
    ({ rows } = await query(
      `INSERT INTO users (name, email, password_hash) VALUES ($1, $2, $3)
       ON CONFLICT (email) DO NOTHING RETURNING id, name, email`,
      [name, email, hash],
    ));
  }
  if (!rows[0]) return res.status(409).json({ error: "That email already has an account. Log in instead." });
  await startLogin(req, res, rows[0]);
}));

authRoutes.post("/login", run(async (req, res) => {
  const email = text(req.body?.email).trim().toLowerCase();
  const password = text(req.body?.password).slice(0, 200);
  const { rows } = await query("SELECT * FROM users WHERE email = $1", [email]);
  const ok = await checkPassword(password, rows[0]?.password_hash || dummyHash);
  if (!rows[0] || !ok) return res.status(401).json({ error: "Wrong email or password" });
  await startLogin(req, res, rows[0]);
}));

authRoutes.post("/guest", limit(6, 60, (req) => req.ip), run(async (req, res) => {
  if (await currentUser(req)) return res.json({ ok: true });
  const { rows } = await query(
    `INSERT INTO users (name, email, password_hash, is_guest)
     VALUES ('Guest', $1, $2, true) RETURNING id, name, email`,
    [`guest-${randomBytes(12).toString("hex")}@guest.invalid`, await hashPassword(randomBytes(24).toString("hex"))],
  );
  await addHistory(rows[0].id);
  await startLogin(req, res, rows[0]);
  addSamples(rows[0].id).catch((err) => console.warn("Samples failed:", err.message));
}));

authRoutes.post("/logout", run(async (req, res) => {
  const token = readToken(req);
  if (token) await query("DELETE FROM logins WHERE token_hash = $1", [hashToken(token)]);
  res.clearCookie(COOKIE, cookieOptions(req));
  res.json({ ok: true });
}));

import pg from "pg";

const pool = new pg.Pool({
  connectionString: process.env.DATABASE_URL,
  max: 5,
  connectionTimeoutMillis: 10_000,
});
// Hosted databases close idle connections. The pool reconnects by itself.
pool.on("error", (err) => console.warn("Database connection dropped:", err.message));

export const query = (text, params) => pool.query(text, params);

export async function initDb() {
  await query(`
    CREATE TABLE IF NOT EXISTS users (
      id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      name TEXT NOT NULL,
      email TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    ALTER TABLE users ADD COLUMN IF NOT EXISTS is_guest BOOLEAN NOT NULL DEFAULT false;
    CREATE TABLE IF NOT EXISTS logins (
      token_hash TEXT PRIMARY KEY,
      user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      expires_at TIMESTAMPTZ NOT NULL
    );
    CREATE TABLE IF NOT EXISTS user_invoices (
      invoice_id TEXT PRIMARY KEY,
      user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE INDEX IF NOT EXISTS user_invoices_user ON user_invoices (user_id);
    ALTER TABLE user_invoices ADD COLUMN IF NOT EXISTS reminded_on DATE;
    CREATE TABLE IF NOT EXISTS payments (
      id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      client_email TEXT NOT NULL,
      client_name TEXT,
      invoice_id TEXT UNIQUE,
      late_days INT
    );
    CREATE INDEX IF NOT EXISTS payments_client ON payments (user_id, client_email);
    DELETE FROM logins WHERE expires_at < now();
    DELETE FROM users WHERE is_guest AND created_at < now() - interval '14 days';
  `);
}

export async function addInvoice(userId, invoiceId) {
  await query("INSERT INTO user_invoices (invoice_id, user_id) VALUES ($1, $2)", [invoiceId, userId]);
}

export async function invoiceIds(userId) {
  const { rows } = await query("SELECT invoice_id FROM user_invoices WHERE user_id = $1", [userId]);
  return new Set(rows.map((r) => r.invoice_id));
}

export async function assertOwner(userId, invoiceId) {
  const { rowCount } = await query(
    "SELECT 1 FROM user_invoices WHERE user_id = $1 AND invoice_id = $2",
    [userId, String(invoiceId || "")],
  );
  if (!rowCount) throw Object.assign(new Error("Invoice not found"), { status: 404 });
}

export async function savePayment(userId, { email, name, invoiceId, lateDays }) {
  await query(
    `INSERT INTO payments (user_id, client_email, client_name, invoice_id, late_days)
     VALUES ($1, $2, $3, $4, $5) ON CONFLICT (invoice_id) DO NOTHING`,
    [userId, email.toLowerCase(), name, invoiceId, lateDays],
  );
}

export async function clientPayments(userId, email = null) {
  const { rows } = await query(
    `SELECT client_email, client_name, invoice_id, late_days FROM payments
     WHERE user_id = $1 AND ($2::text IS NULL OR client_email = $2) ORDER BY id`,
    [userId, email],
  );
  return rows;
}

export async function setReminded(userId, invoiceId, day) {
  await query("UPDATE user_invoices SET reminded_on = $3 WHERE user_id = $1 AND invoice_id = $2", [userId, invoiceId, day]);
}

export async function reminderDates(userId) {
  const { rows } = await query(
    "SELECT invoice_id, reminded_on::text AS day FROM user_invoices WHERE user_id = $1 AND reminded_on IS NOT NULL",
    [userId],
  );
  return new Map(rows.map((r) => [r.invoice_id, r.day]));
}

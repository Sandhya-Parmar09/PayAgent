// PayPal REST Invoicing calls (sandbox by default), using the built-in fetch.

import { withRetry } from "./retry.js";

const ENV = process.env.PAYPAL_ENV === "live" ? "live" : "sandbox";
const BASE =
  ENV === "live" ? "https://api-m.paypal.com" : "https://api-m.sandbox.paypal.com";

// Cache the OAuth token so we don't re-auth on every call.
let cachedToken = null;
let tokenExpiresAt = 0;

async function getAccessToken() {
  const now = Date.now();
  if (cachedToken && now < tokenExpiresAt - 60_000) return cachedToken;

  const id = process.env.PAYPAL_CLIENT_ID;
  const secret = process.env.PAYPAL_CLIENT_SECRET;
  if (!id || !secret) {
    throw new Error(
      "Missing PAYPAL_CLIENT_ID / PAYPAL_CLIENT_SECRET. Copy .env.example to .env and fill them in.",
    );
  }

  const auth = Buffer.from(`${id}:${secret}`).toString("base64");
  const res = await withRetry(
    () =>
      fetch(`${BASE}/v1/oauth2/token`, {
        method: "POST",
        headers: {
          Authorization: `Basic ${auth}`,
          "Content-Type": "application/x-www-form-urlencoded",
        },
        body: "grant_type=client_credentials",
      }),
    { label: "PayPal auth" },
  );

  if (!res.ok) {
    throw new Error(`PayPal auth failed (${res.status}): ${await res.text()}`);
  }
  const data = await res.json();
  cachedToken = data.access_token;
  tokenExpiresAt = now + data.expires_in * 1000;
  return cachedToken;
}

async function ppFetch(path, { method = "GET", body } = {}) {
  const token = await getAccessToken();
  const res = await withRetry(
    () =>
      fetch(`${BASE}${path}`, {
        method,
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: body ? JSON.stringify(body) : undefined,
      }),
    { label: `PayPal ${method} ${path}` },
  );

  const text = await res.text();
  const json = text ? JSON.parse(text) : {};
  if (!res.ok) {
    const detail = json?.details?.[0]?.description || json?.message || text;
    throw new Error(`PayPal ${method} ${path} failed (${res.status}): ${detail}`);
  }
  return json;
}

// Pull the invoice id out of PayPal's "self" href, e.g.
// https://api-m.sandbox.paypal.com/v2/invoicing/invoices/INV2-XXXX-...  ->  INV2-XXXX-...
function idFromHref(href) {
  return href ? href.split("/").pop() : null;
}

function formatAmount(value) {
  return Number(value).toFixed(2);
}

// Creates a draft only. sendInvoice is what notifies the client.
export async function createDraftInvoice({
  recipientEmail,
  recipientName,
  itemDescription,
  amount,
  currency = process.env.DEFAULT_CURRENCY || "USD",
  dueDays,
  note,
}) {
  const [given, ...rest] = (recipientName || "").trim().split(/\s+/);
  const detail = { currency_code: currency };
  if (note) detail.note = note;
  if (dueDays != null) {
    const due = new Date(Date.now() + Number(dueDays) * 86_400_000);
    detail.payment_term = { due_date: due.toISOString().slice(0, 10) };
  }

  const payload = {
    detail,
    primary_recipients: [
      {
        billing_info: {
          email_address: recipientEmail,
          ...(recipientName
            ? { name: { given_name: given, surname: rest.join(" ") || given } }
            : {}),
        },
      },
    ],
    items: [
      {
        name: itemDescription || "Services",
        quantity: "1",
        unit_amount: { currency_code: currency, value: formatAmount(amount) },
      },
    ],
  };

  const created = await ppFetch("/v2/invoicing/invoices", {
    method: "POST",
    body: payload,
  });
  const id = created.id || idFromHref(created.href);
  const invoice = await getInvoice(id);
  return summarize(invoice);
}

export async function sendInvoice({ invoiceId }) {
  await ppFetch(`/v2/invoicing/invoices/${invoiceId}/send`, {
    method: "POST",
    body: { send_to_invoicer: false },
  });
  const invoice = await getInvoice(invoiceId);
  return summarize(invoice);
}

export async function sendReminder({ invoiceId, subject, note }) {
  await ppFetch(`/v2/invoicing/invoices/${invoiceId}/remind`, {
    method: "POST",
    body: {
      subject: subject || "Payment reminder",
      note: note || "This is a friendly reminder that your invoice is due.",
    },
  });
  const invoice = await getInvoice(invoiceId);
  return summarize(invoice);
}

// For clients who pay outside PayPal (bank transfer, cash).
export async function recordPayment({ invoiceId }) {
  const invoice = await getInvoice(invoiceId);
  const value =
    invoice?.amount?.value ||
    invoice?.due_amount?.value ||
    invoice?.detail?.total_amount?.value;
  const currency =
    invoice?.amount?.currency_code || invoice?.detail?.currency_code || "USD";

  await ppFetch(`/v2/invoicing/invoices/${invoiceId}/payments`, {
    method: "POST",
    body: {
      method: "BANK_TRANSFER",
      payment_date: new Date().toISOString().slice(0, 10),
      note: "Payment received",
      amount: { currency_code: currency, value: Number(value).toFixed(2) },
    },
  });
  return summarize(await getInvoice(invoiceId));
}

export async function listInvoices({ pageSize = 20 } = {}) {
  const data = await ppFetch(
    `/v2/invoicing/invoices?page_size=${pageSize}&total_required=true`,
  );
  return (data.items || []).map(summarize);
}

export async function getInvoice(invoiceId) {
  if (typeof invoiceId === "object" && invoiceId) invoiceId = invoiceId.invoiceId;
  const invoice = await ppFetch(`/v2/invoicing/invoices/${invoiceId}`);
  return invoice; // raw; callers that want a summary call summarize()
}

// Keep only the fields the dashboard and the model need.
export function summarize(invoice) {
  const recipient = invoice?.primary_recipients?.[0]?.billing_info || {};
  const amt =
    invoice?.amount ||
    invoice?.detail?.total_amount ||
    invoice?.items?.[0]?.unit_amount ||
    {};
  return {
    id: invoice.id,
    status: invoice.status, // DRAFT | SENT | PAID | MARKED_AS_PAID | UNPAID | ...
    recipientEmail: recipient.email_address || null,
    recipientName:
      [recipient?.name?.given_name, recipient?.name?.surname]
        .filter(Boolean)
        .join(" ") || null,
    description: invoice?.items?.[0]?.name || null,
    amount: amt.value || null,
    currency: amt.currency_code || invoice?.detail?.currency_code || null,
    dueDate: invoice?.detail?.payment_term?.due_date || null,
    invoiceNumber: invoice?.detail?.invoice_number || null,
  };
}

// An invoice is overdue when it has been sent, isn't paid, and its due date
// has passed.
function isOverdue(s) {
  if (!["SENT", "UNPAID"].includes(s.status) || !s.dueDate) return false;
  const today = new Date(new Date().toISOString().slice(0, 10));
  return new Date(s.dueDate) < today;
}

export function computeInsights(list) {
  const today = new Date(new Date().toISOString().slice(0, 10));
  let outstanding = 0, overdueAmount = 0, overdueCount = 0, paidTotal = 0, draftCount = 0;
  let oldest = null;
  const currencyCounts = {};

  for (const i of list) {
    const amt = Number(i.amount || 0);
    if (i.currency) currencyCounts[i.currency] = (currencyCounts[i.currency] || 0) + 1;
    if (["SENT", "UNPAID"].includes(i.status)) {
      outstanding += amt;
      if (isOverdue(i)) {
        overdueCount++;
        overdueAmount += amt;
        const days = Math.floor((today - new Date(i.dueDate)) / 86_400_000);
        if (!oldest || days > oldest.days) {
          oldest = { id: i.id, recipient: i.recipientName || i.recipientEmail, days, amount: amt, currency: i.currency };
        }
      }
    }
    if (["PAID", "MARKED_AS_PAID"].includes(i.status)) paidTotal += amt;
    if (i.status === "DRAFT") draftCount++;
  }

  const currency = Object.keys(currencyCounts).sort((a, b) => currencyCounts[b] - currencyCounts[a])[0] || "USD";
  return {
    currency,
    total: list.length,
    outstanding: Number(outstanding.toFixed(2)),
    overdueCount,
    overdueAmount: Number(overdueAmount.toFixed(2)),
    paidTotal: Number(paidTotal.toFixed(2)),
    draftCount,
    oldestOverdue: oldest,
  };
}

export async function getInsights() {
  return computeInsights(await listInvoices({ pageSize: 50 }));
}

export async function remindAllOverdue() {
  const list = await listInvoices({ pageSize: 50 });
  const overdue = list.filter(isOverdue);
  let reminded = 0;
  const failed = [];
  for (const inv of overdue) {
    try {
      await sendReminder({ invoiceId: inv.id });
      reminded++;
    } catch {
      failed.push(inv.id);
    }
  }
  return { overdue: overdue.length, reminded, failed: failed.length };
}

export const paypalMeta = { env: ENV, base: BASE };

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

// Creates a draft and returns its id. sendInvoice is what notifies the client.
export async function createDraft({
  recipientEmail,
  recipientName,
  itemDescription,
  amount,
  currency = process.env.DEFAULT_CURRENCY || "USD",
  dueDays,
  note,
  depositPercent,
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

  if (depositPercent > 0) {
    const deposit = formatAmount((Number(amount) * depositPercent) / 100);
    payload.configuration = {
      partial_payment: {
        allow_partial_payment: true,
        minimum_amount_due: { currency_code: currency, value: deposit },
      },
    };
  }

  const created = await ppFetch("/v2/invoicing/invoices", {
    method: "POST",
    body: payload,
  });
  return created.id || idFromHref(created.href);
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
export async function recordPayment({ invoiceId, paidOn }) {
  const invoice = await getInvoice(invoiceId);
  const value =
    invoice?.due_amount?.value ||
    invoice?.amount?.value ||
    invoice?.detail?.total_amount?.value;
  const currency =
    invoice?.amount?.currency_code || invoice?.detail?.currency_code || "USD";

  await ppFetch(`/v2/invoicing/invoices/${invoiceId}/payments`, {
    method: "POST",
    body: {
      method: "BANK_TRANSFER",
      payment_date: paidOn || new Date().toISOString().slice(0, 10),
      note: "Payment received",
      amount: { currency_code: currency, value: Number(value).toFixed(2) },
    },
  });
  return summarize(await getInvoice(invoiceId));
}

// The PayPal account is shared by every user, so callers pass the ids they own.
export async function listInvoices(ids) {
  const invoices = [];
  let page = 1;
  let pages = 1;
  while (invoices.length < ids.size && page <= pages && page <= 50) {
    const data = await ppFetch(
      `/v2/invoicing/invoices?page=${page}&page_size=100&total_required=true`,
    );
    invoices.push(...(data.items || []).filter((inv) => ids.has(inv.id)));
    pages = data.total_pages || 1;
    page++;
  }
  return invoices.map(summarize);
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
    owed: invoice?.due_amount?.value || amt.value || null,
    deposit: invoice?.configuration?.partial_payment?.minimum_amount_due?.value || null,
    currency: amt.currency_code || invoice?.detail?.currency_code || null,
    dueDate: invoice?.detail?.payment_term?.due_date || null,
    invoiceNumber: invoice?.detail?.invoice_number || null,
    viewUrl: invoice?.detail?.metadata?.recipient_view_url || null,
  };
}

const UNPAID = ["SENT", "UNPAID", "PARTIALLY_PAID"];
const PAID = ["PAID", "MARKED_AS_PAID"];

export const isUnpaid = (inv) => UNPAID.includes(inv.status);

// Day of the last payment on a paid invoice.
export function paidDate(invoice) {
  const dates = (invoice?.payments?.transactions || [])
    .map((t) => String(t.payment_date || "").slice(0, 10))
    .filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d));
  return dates.sort().pop() || null;
}

function isOverdue(inv) {
  const today = new Date().toISOString().slice(0, 10);
  return UNPAID.includes(inv.status) && !!inv.dueDate && inv.dueDate < today;
}

// Amounts are grouped by currency, never added across currencies.
export function computeInsights(list) {
  const totals = {};
  let overdueCount = 0;
  let draftCount = 0;
  let oldestOverdue = null;

  for (const inv of list) {
    if (inv.status === "DRAFT") draftCount++;
    const unpaid = UNPAID.includes(inv.status);
    const paid = PAID.includes(inv.status);
    if (!unpaid && !paid) continue;

    const cur = inv.currency || "USD";
    const t = (totals[cur] ||= { outstanding: 0, overdue: 0, paid: 0 });
    const amount = Number((unpaid ? inv.owed : inv.amount) || 0);
    if (paid) t.paid += amount;
    else {
      t.outstanding += amount;
      t.paid += Number(inv.amount || 0) - amount;
    }
    if (isOverdue(inv)) {
      t.overdue += amount;
      overdueCount++;
      if (!oldestOverdue || inv.dueDate < oldestOverdue.dueDate) {
        oldestOverdue = {
          id: inv.id,
          recipient: inv.recipientName || inv.recipientEmail,
          dueDate: inv.dueDate,
          amount,
          currency: cur,
        };
      }
    }
  }

  for (const t of Object.values(totals)) {
    for (const k of Object.keys(t)) t[k] = Number(t[k].toFixed(2));
  }
  return { total: list.length, totalsByCurrency: totals, overdueCount, draftCount, oldestOverdue };
}

export async function remindAllOverdue(ids) {
  const list = await listInvoices(ids);
  const overdue = list.filter(isOverdue);
  const remindedIds = [];
  const failed = [];
  for (const inv of overdue) {
    try {
      await sendReminder({ invoiceId: inv.id });
      remindedIds.push(inv.id);
    } catch {
      failed.push(inv.id);
    }
  }
  return { overdue: overdue.length, reminded: remindedIds.length, remindedIds, failed: failed.length };
}

export const paypalMeta = { env: ENV, base: BASE };

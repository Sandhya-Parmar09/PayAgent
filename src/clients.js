import {
  clientPayments,
  invoiceIds,
  reminderDates,
  savePayment,
} from "./db.js";
import { getInvoice, isUnpaid, listInvoices, paidDate } from "./paypal.js";

const DAY = 86_400_000;
export const today = () => new Date().toISOString().slice(0, 10);
const addDays = (iso, n) => new Date(Date.parse(iso) + n * DAY).toISOString().slice(0, 10);
export const daysBetween = (from, to) => Math.round((Date.parse(to) - Date.parse(from)) / DAY);
const days = (n) => `${n} day${n === 1 ? "" : "s"}`;

function median(nums) {
  const s = [...nums].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : Math.round((s[mid - 1] + s[mid]) / 2);
}

// Two payments is the least we need before calling something a habit.
export function habit(lateDays) {
  if (lateDays.length < 2) return { known: false, typicalLate: null, deposit: 0 };
  const late = median(lateDays);
  return { known: true, typicalLate: late, deposit: late > 14 ? 50 : late > 7 ? 30 : 0 };
}

export function habitText({ known, typicalLate }, count) {
  if (!known) return count ? "Paid once so far" : "No payments yet";
  if (typicalLate > 1) return `Usually ${days(typicalLate)} late`;
  if (typicalLate < -1) return `Usually ${days(-typicalLate)} early`;
  return "Usually on time";
}

// Slow payers hear from us before the due date, everyone else gets a few days' grace.
export function remindOn(dueDate, h, lastReminded) {
  let day = addDays(dueDate, 3);
  if (h.known && h.typicalLate > 7) day = addDays(dueDate, -3);
  else if (h.known && h.typicalLate > 1) day = dueDate;
  if (lastReminded) {
    const again = addDays(lastReminded, 7);
    const afterDue = addDays(dueDate, 1);
    day = again > afterDue ? again : afterDue;
  }
  return day;
}

function reason(inv, h, now, lastReminded) {
  const late = daysBetween(inv.dueDate, now);
  if (late < 0) return `${habitText(h)}. A reminder before the due date gives them a head start.`;
  if (late === 0) return `${habitText(h)}, and this is due today.`;
  let text = `${days(late)} late.`;
  if (lastReminded) text += ` You last reminded them ${days(daysBetween(lastReminded, now))} ago.`;
  else if (h.known && h.typicalLate <= 1) text += " That's unusual, they normally pay on time.";
  return text;
}

export function buildClients(invoices, payments, reminders, now = today()) {
  const byEmail = new Map();
  const client = (email, name) => {
    const key = email.toLowerCase();
    if (!byEmail.has(key)) byEmail.set(key, { email: key, name: null, late: [], open: [] });
    const c = byEmail.get(key);
    c.name ||= name || null;
    return c;
  };
  for (const inv of invoices) {
    if (!inv.recipientEmail) continue;
    const c = client(inv.recipientEmail, inv.recipientName);
    if (isUnpaid(inv)) c.open.push(inv);
  }
  for (const p of payments) {
    if (p.late_days !== null) client(p.client_email, p.client_name).late.push(p.late_days);
  }

  const todo = [];
  const clients = [...byEmail.values()].map((c) => {
    const h = habit(c.late);
    const open = c.open.map((inv) => {
      if (!inv.dueDate) return { id: inv.id };
      const last = reminders.get(inv.id);
      const remind = remindOn(inv.dueDate, h, last);
      if (remind <= now) {
        todo.push({ invoiceId: inv.id, client: c.name || c.email, amount: inv.owed, currency: inv.currency, dueDate: inv.dueDate, reason: reason(inv, h, now, last) });
      }
      const expected = h.known ? addDays(inv.dueDate, Math.max(0, h.typicalLate)) : null;
      return { id: inv.id, remindOn: remind, expectedOn: expected >= now ? expected : null };
    });
    return { email: c.email, name: c.name, habit: habitText(h, c.late.length), ...h, late: c.late, open };
  });

  clients.sort((a, b) => (b.typicalLate ?? -99) - (a.typicalLate ?? -99));
  todo.sort((a, b) => a.dueDate.localeCompare(b.dueDate));
  return { clients, todo };
}

// Invoices paid through PayPal are picked up here the first time we see them as paid.
async function recordNewPayments(userId, invoices, known) {
  const fresh = invoices
    .filter((i) => ["PAID", "MARKED_AS_PAID"].includes(i.status) && i.dueDate && i.recipientEmail && !known.has(i.id))
    .slice(0, 15);
  const done = await Promise.allSettled(
    fresh.map(async (inv) => {
      const paidOn = paidDate(await getInvoice(inv.id));
      await savePayment(userId, {
        email: inv.recipientEmail,
        name: inv.recipientName,
        invoiceId: inv.id,
        lateDays: paidOn ? daysBetween(inv.dueDate, paidOn) : null,
      });
    }),
  );
  return done.some((d) => d.status === "fulfilled");
}

export async function overview(userId) {
  const invoices = await listInvoices(await invoiceIds(userId));
  let payments = await clientPayments(userId);
  if (await recordNewPayments(userId, invoices, new Set(payments.map((p) => p.invoice_id)))) {
    payments = await clientPayments(userId);
  }
  return { invoices, ...buildClients(invoices, payments, await reminderDates(userId)) };
}

export async function depositAdvice(userId, email) {
  const payments = await clientPayments(userId, String(email || "").toLowerCase());
  const late = payments.map((p) => p.late_days).filter((n) => n !== null);
  const h = habit(late);
  return h.deposit ? { deposit: h.deposit, habit: habitText(h, late.length), payments: late.length } : null;
}

export async function addPastPayment(userId, { clientEmail, clientName, lateDays }) {
  const email = String(clientEmail || "").trim().toLowerCase();
  const late = Number(lateDays);
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) throw badInput("Enter the client's email address");
  if (lateDays === "" || lateDays == null || !Number.isInteger(late) || Math.abs(late) > 365) {
    throw badInput("Days late must be a whole number up to 365");
  }
  await savePayment(userId, { email, name: String(clientName || "").trim().slice(0, 80) || null, invoiceId: null, lateDays: late });
  return { clientEmail: email, lateDays: late };
}

export const badInput = (message) => Object.assign(new Error(message), { status: 400 });

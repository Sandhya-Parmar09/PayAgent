// The tools Gemini can call, and how each maps to a PayPal function.
// Tools in GATED need the user to confirm before they run.

import { Type } from "@google/genai";
import {
  createDraft,
  sendInvoice,
  sendReminder,
  recordPayment,
  listInvoices,
  getInvoice,
  computeInsights,
  remindAllOverdue,
  summarize,
} from "./paypal.js";
import { addInvoice, assertOwner, invoiceIds } from "./db.js";

export const functionDeclarations = [
  {
    name: "create_invoice",
    description:
      "Create a DRAFT PayPal invoice. This does NOT send it and moves no money, it just prepares the invoice so the user can review it. Use this whenever the user wants to bill someone. Ask for any missing required fields first.",
    parameters: {
      type: Type.OBJECT,
      properties: {
        recipientEmail: {
          type: Type.STRING,
          description: "Email address of the person/business being billed.",
        },
        recipientName: {
          type: Type.STRING,
          description: "Full name of the recipient (optional).",
        },
        itemDescription: {
          type: Type.STRING,
          description: "What the invoice is for, e.g. 'October design work'.",
        },
        amount: {
          type: Type.NUMBER,
          description: "The amount to bill, as a number (e.g. 400 or 400.50).",
        },
        currency: {
          type: Type.STRING,
          description: "3-letter currency code. Defaults to USD.",
        },
        dueDays: {
          type: Type.INTEGER,
          description: "How many days from today the invoice is due (optional), e.g. 15.",
        },
        note: {
          type: Type.STRING,
          description: "An optional note shown to the recipient.",
        },
      },
      required: ["recipientEmail", "itemDescription", "amount"],
    },
  },
  {
    name: "send_invoice",
    description:
      "Send an existing DRAFT invoice to its recipient. This is a real action that notifies the recipient, so it requires the user's explicit confirmation.",
    parameters: {
      type: Type.OBJECT,
      properties: {
        invoiceId: { type: Type.STRING, description: "The PayPal invoice id, e.g. INV2-XXXX-...." },
      },
      required: ["invoiceId"],
    },
  },
  {
    name: "send_reminder",
    description:
      "Send a payment reminder for an unpaid invoice. Requires the user's explicit confirmation.",
    parameters: {
      type: Type.OBJECT,
      properties: {
        invoiceId: { type: Type.STRING },
        subject: { type: Type.STRING, description: "Optional reminder subject line." },
        note: { type: Type.STRING, description: "Optional reminder message." },
      },
      required: ["invoiceId"],
    },
  },
  {
    name: "list_invoices",
    description:
      "List the most recent invoices with their status (DRAFT, SENT, PAID, etc.). Use this to answer questions about what's outstanding or overdue.",
    parameters: { type: Type.OBJECT, properties: {} },
  },
  {
    name: "get_invoice",
    description: "Get the full details and current status of a single invoice by id.",
    parameters: {
      type: Type.OBJECT,
      properties: { invoiceId: { type: Type.STRING } },
      required: ["invoiceId"],
    },
  },
  {
    name: "mark_paid",
    description:
      "Record a payment against a sent invoice and mark it as paid (e.g. the client paid by bank transfer). Requires the user's explicit confirmation.",
    parameters: {
      type: Type.OBJECT,
      properties: { invoiceId: { type: Type.STRING } },
      required: ["invoiceId"],
    },
  },
  {
    name: "get_insights",
    description:
      "Get a cash-flow summary: outstanding, overdue and paid totals for each currency, the number of overdue invoices and drafts, and the most overdue invoice. Use this to answer 'how's my cash flow?', 'what do I need to chase?', or to give a proactive summary.",
    parameters: { type: Type.OBJECT, properties: {} },
  },
  {
    name: "remind_overdue",
    description:
      "Send a payment reminder to every overdue invoice at once. Real action that notifies clients, so it requires the user's explicit confirmation.",
    parameters: { type: Type.OBJECT, properties: {} },
  },
];

export const GATED = new Set(["send_invoice", "send_reminder", "mark_paid", "remind_overdue"]);

export async function executeTool(userId, name, input) {
  input = input || {};
  if (["send_invoice", "send_reminder", "get_invoice", "mark_paid"].includes(name)) {
    await assertOwner(userId, input.invoiceId);
  }
  switch (name) {
    case "create_invoice": {
      const id = await createDraft(input);
      await addInvoice(userId, id);
      return summarize(await getInvoice(id));
    }
    case "send_invoice":
      return await sendInvoice(input);
    case "send_reminder":
      return await sendReminder(input);
    case "list_invoices":
      return await listInvoices(await invoiceIds(userId));
    case "get_invoice":
      return summarize(await getInvoice(input.invoiceId));
    case "mark_paid":
      return await recordPayment(input);
    case "get_insights":
      return computeInsights(await listInvoices(await invoiceIds(userId)));
    case "remind_overdue":
      return await remindAllOverdue(await invoiceIds(userId));
    default:
      throw new Error(`Unknown tool: ${name}`);
  }
}

// Text for the confirmation card.
export function describeAction(name, input) {
  if (name === "send_invoice")
    return `Send invoice ${input.invoiceId} to its recipient`;
  if (name === "send_reminder")
    return `Send a payment reminder for invoice ${input.invoiceId}`;
  if (name === "mark_paid")
    return `Mark invoice ${input.invoiceId} as paid`;
  if (name === "remind_overdue")
    return `Send a reminder to every overdue invoice`;
  return `${name} ${JSON.stringify(input)}`;
}

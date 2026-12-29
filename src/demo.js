import { addPastPayment } from "./clients.js";
import { executeTool } from "./tools.js";

const SAMPLES = [
  { recipientName: "Maya Fischer", recipientEmail: "maya@example.com", itemDescription: "Logo design", amount: 250, currency: "USD", dueDays: 10 },
  { recipientName: "Tom Reilly", recipientEmail: "tom@example.com", itemDescription: "Website copy", amount: 400, currency: "USD", dueDays: 3, then: ["send_invoice"] },
  { recipientName: "Lena Koch", recipientEmail: "lena@example.com", itemDescription: "Product photos", amount: 320, currency: "EUR", dueDays: 7, then: ["send_invoice", "mark_paid"] },
];

// Made-up history, so a guest can see how the late payment advice works.
const HISTORY = [
  ["tom@example.com", "Tom Reilly", [12, 9, 16]],
  ["lena@example.com", "Lena Koch", [4, 6, 3]],
  ["maya@example.com", "Maya Fischer", [0, -2, 1]],
];

export async function addHistory(userId) {
  for (const [clientEmail, clientName, late] of HISTORY) {
    for (const lateDays of late) await addPastPayment(userId, { clientEmail, clientName, lateDays });
  }
}

// Real sandbox invoices take PayPal several seconds, so this runs after the guest is let in.
export async function addSamples(userId) {
  const results = await Promise.allSettled(
    SAMPLES.map(async ({ then = [], ...input }) => {
      const { id } = await executeTool(userId, "create_invoice", { ...input, depositPercent: 0 });
      for (const tool of then) await executeTool(userId, tool, { invoiceId: id });
    }),
  );
  for (const r of results) if (r.reason) console.warn("Sample invoice failed:", r.reason.message);
}

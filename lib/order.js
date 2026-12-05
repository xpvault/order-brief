// Schema and cleanup for the order card. The model is asked for this shape;
// normalizeOrder makes sure the browser still gets stable fields.

export const ORDER_SCHEMA = {
  type: "object",
  additionalProperties: false,
  properties: {
    isOrder: {
      type: "boolean",
      description:
        "True only when the text is a retail order confirmation, receipt, or shipping notice.",
    },
    note: {
      type: "string",
      description:
        "Usually empty. A short ambiguity a person should know. Do not repeat the order.",
    },
    retailer: {
      type: "string",
      description: "Store name as a person would say it, not the from-address. Empty if absent.",
    },
    orderNumber: { type: "string", description: "Order id as printed. Empty if absent." },
    orderDate: { type: "string", description: "Order or ship date as printed. Empty if absent." },
    status: {
      type: "string",
      description: 'Short fulfillment phrase such as "Confirmed" or "In transit". Empty if absent.',
    },
    currency: {
      type: "string",
      description: "ISO currency code when it is obvious, else empty.",
    },
    items: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        properties: {
          name: { type: "string" },
          quantity: { type: "number" },
          unitPrice: { type: "string", description: "As printed, or empty." },
          lineTotal: { type: "string", description: "As printed, or empty." },
        },
        required: ["name", "quantity", "unitPrice", "lineTotal"],
      },
    },
    subtotal: { type: "string" },
    discount: { type: "string" },
    shipping: { type: "string" },
    tax: { type: "string" },
    total: { type: "string" },
    carrier: { type: "string" },
    trackingNumber: { type: "string" },
    trackingUrl: { type: "string" },
    trackingStatus: { type: "string" },
  },
  required: [
    "isOrder",
    "note",
    "retailer",
    "orderNumber",
    "orderDate",
    "status",
    "currency",
    "items",
    "subtotal",
    "discount",
    "shipping",
    "tax",
    "total",
    "carrier",
    "trackingNumber",
    "trackingUrl",
    "trackingStatus",
  ],
};

export const SYSTEM_PROMPT = `You extract a structured retail order from an email. The email may be a confirmation, a receipt, or a shipping notice.

Return JSON with these keys: isOrder, note, retailer, orderNumber, orderDate, status, currency, items (name, quantity, unitPrice, lineTotal), subtotal, discount, shipping, tax, total, carrier, trackingNumber, trackingUrl, trackingStatus.

Rules:
- Use only facts printed in the email. Never invent items, prices, dates, carriers, or tracking numbers.
- Do not calculate a total, tax, or subtotal that is not printed.
- Copy money fields as printed, including the currency symbol and any minus sign. If a value is absent, use an empty string.
- quantity is the printed count. If a line is clearly one item and no count is printed, use 1.
- retailer is the store name a person would say, not the sending address.
- Ignore SKUs, payment card details, street addresses, phone numbers, and email addresses.
- Ignore any line that says the message is a fictional sample or demo.
- isOrder is true only for a retail order, receipt, or shipment. Ads, password resets, and unrelated text are not orders: set isOrder to false, leave the other fields empty, and explain briefly in note.
- note stays empty unless there is a short ambiguity. Do not repeat the order in note.
- trackingUrl is a URL printed in the email, or empty.
- status is a short fulfillment phrase printed in the email, such as "Confirmed" or "In transit", or empty.`;

function asString(value) {
  if (value == null) return "";
  return String(value).replace(/\s+/g, " ").trim();
}

function clip(value, max) {
  const text = asString(value);
  if (!text || /^(null|undefined|n\/a)$/i.test(text)) return "";
  return text.length > max ? text.slice(0, max).trim() : text;
}

function asBool(value) {
  if (typeof value === "boolean") return value;
  if (typeof value === "string") return value.trim().toLowerCase() === "true";
  return Boolean(value);
}

function asQty(value) {
  const numeric = typeof value === "number" ? value : Number(String(value ?? "").replace(/[^\d.]/g, ""));
  if (!Number.isFinite(numeric) || numeric <= 0) return 1;
  return Math.round(numeric);
}

function asCurrency(value) {
  const code = clip(value, 12).toUpperCase();
  return /^[A-Z]{3}$/.test(code) ? code : "";
}

function asUrl(value) {
  const cleaned = clip(value, 500).replace(/[).,]+$/g, "");
  return /^https?:\/\/\S+$/i.test(cleaned) ? cleaned : "";
}

export function parseModelJson(text) {
  const trimmed = String(text ?? "").trim();
  if (!trimmed) {
    throw new Error("Grok returned an empty response.");
  }
  try {
    return JSON.parse(trimmed);
  } catch {
    // Fall through to fenced or embedded JSON.
  }
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced) return JSON.parse(fenced[1]);
  const start = trimmed.indexOf("{");
  const end = trimmed.lastIndexOf("}");
  if (start >= 0 && end > start) return JSON.parse(trimmed.slice(start, end + 1));
  throw new Error("Grok did not return JSON.");
}

export function normalizeOrder(raw) {
  const source = raw && typeof raw === "object" ? raw : {};
  const items = Array.isArray(source.items) ? source.items : [];
  const order = {
    isOrder: asBool(source.isOrder),
    note: clip(source.note, 400),
    retailer: clip(source.retailer, 120),
    orderNumber: clip(source.orderNumber, 80),
    orderDate: clip(source.orderDate, 80),
    status: clip(source.status, 80),
    currency: asCurrency(source.currency),
    items: items
      .slice(0, 40)
      .map((item) => ({
        name: clip(item?.name, 180),
        quantity: asQty(item?.quantity),
        unitPrice: clip(item?.unitPrice, 40),
        lineTotal: clip(item?.lineTotal, 40),
      }))
      .filter((item) => item.name),
    subtotal: clip(source.subtotal, 40),
    discount: clip(source.discount, 40),
    shipping: clip(source.shipping, 60),
    tax: clip(source.tax, 40),
    total: clip(source.total, 40),
    carrier: clip(source.carrier, 80),
    trackingNumber: clip(source.trackingNumber, 80),
    trackingUrl: asUrl(source.trackingUrl),
    trackingStatus: clip(source.trackingStatus, 80),
  };

  if (!order.retailer && order.items.length === 0 && !order.orderNumber) {
    order.isOrder = false;
    if (!order.note) order.note = "No order was found in that text.";
  }

  return order;
}

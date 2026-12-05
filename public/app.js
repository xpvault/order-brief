const emailInput = document.querySelector("#email");
const extractButton = document.querySelector("#extract");
const clearButton = document.querySelector("#clear");
const samplesRoot = document.querySelector("#samples");
const statusLine = document.querySelector("#status");
const card = document.querySelector("#card");
const keyBanner = document.querySelector("#key-banner");

let busy = false;
let requestSeq = 0;
let loadedSample = "";
let lastOrder = null;
let samples = [];

renderPlaceholder();
loadHealth();
loadSamples();

extractButton.addEventListener("click", () => {
  extract(emailInput.value);
});

clearButton.addEventListener("click", () => {
  requestSeq += 1;
  emailInput.value = "";
  loadedSample = "";
  lastOrder = null;
  setPressed(null);
  setStatus("");
  setBusy(false);
  renderPlaceholder();
  emailInput.focus();
});

emailInput.addEventListener("input", () => {
  if (emailInput.value !== loadedSample) setPressed(null);
});

emailInput.addEventListener("keydown", (event) => {
  if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
    event.preventDefault();
    extract(emailInput.value);
  }
});

async function loadHealth() {
  try {
    const health = await fetchJson("/api/health");
    if (!health.hasKey) {
      keyBanner.hidden = false;
      keyBanner.textContent = "No API key yet. Add XAI_API_KEY to .env and restart the server.";
    }
  } catch {
    keyBanner.hidden = false;
    keyBanner.textContent = "The local server did not answer a health check.";
  }
}

async function loadSamples() {
  try {
    samples = await fetchJson("/api/samples");
    samplesRoot.replaceChildren();
    for (const sample of samples) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "sample";
      button.dataset.id = sample.id;
      button.setAttribute("aria-pressed", "false");
      const name = document.createElement("strong");
      name.textContent = sample.label;
      const blurb = document.createElement("small");
      blurb.textContent = sample.blurb;
      button.append(name, blurb);
      button.addEventListener("click", () => useSample(sample));
      samplesRoot.append(button);
    }
  } catch {
    samplesRoot.textContent = "Could not load the sample emails.";
  }
}

async function useSample(sample) {
  if (busy) return;
  const id = ++requestSeq;
  setBusy(true);
  setPressed(sample.id);
  setStatus(`Loading ${sample.label}…`);
  try {
    const response = await fetch(`/api/samples/${encodeURIComponent(sample.id)}`);
    if (!response.ok) throw new Error("Could not load that sample.");
    if (id !== requestSeq) return;
    const text = await response.text();
    loadedSample = text;
    emailInput.value = text;
    await extract(text, id);
  } catch (error) {
    if (id !== requestSeq) return;
    setStatus(error.message || "Could not load that sample.", true);
    setBusy(false);
  }
}

async function extract(raw, seq = ++requestSeq) {
  const email = raw.trim();
  if (!email) {
    setStatus("Paste an email first.", true);
    emailInput.focus();
    setBusy(false);
    return;
  }
  if (email.length > 40000) {
    setStatus("That email is too long for this demo (40,000 characters).", true);
    setBusy(false);
    return;
  }
  setBusy(true);
  setStatus("Reading the email with Grok…");
  renderLoading();
  try {
    const data = await fetchJson("/api/extract", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email }),
    });
    if (seq !== requestSeq) return;
    lastOrder = data.order;
    renderOrder(data.order);
    setStatus(summary(data.order));
    revealCard();
  } catch (error) {
    if (seq !== requestSeq) return;
    const message = error.message || "Could not read that email.";
    setStatus(message, true);
    const keyBannerAlreadyShown = !keyBanner.hidden && /XAI_API_KEY/.test(message);
    if (lastOrder) renderOrder(lastOrder);
    else if (keyBannerAlreadyShown) renderPlaceholder();
    else renderPlaceholder("Not read", message);
  } finally {
    if (seq === requestSeq) setBusy(false);
  }
}

function renderOrder(order) {
  card.setAttribute("aria-busy", "false");
  card.dataset.state = order.isOrder ? "order" : "empty";
  card.replaceChildren();
  const bar = document.createElement("div");
  bar.className = "card-bar";
  const body = document.createElement("div");
  body.className = "card-body";

  if (!order.isOrder) {
    body.append(placeholder("No order", order.note || "No order was found in that text."));
    card.append(bar, body);
    return;
  }

  const top = document.createElement("div");
  top.className = "card-top";
  const retailer = document.createElement("h2");
  retailer.className = "retailer";
  retailer.textContent = order.retailer || "Unknown retailer";
  top.append(retailer);
  const chipText = order.status || order.trackingStatus;
  if (chipText) top.append(chip(chipText));

  const meta = document.createElement("p");
  meta.className = "meta";
  if (order.orderNumber) meta.append(metaBit(order.orderNumber));
  if (order.orderDate) meta.append(metaBit(order.orderDate));
  const count = order.items.length;
  meta.append(metaBit(`${count} item${count === 1 ? "" : "s"}`));

  const list = document.createElement("ul");
  list.className = "items";
  for (const item of order.items) {
    const row = document.createElement("li");
    row.className = "item";
    const qty = document.createElement("span");
    qty.className = "qty";
    qty.textContent = `${item.quantity}×`;
    const mid = document.createElement("div");
    const name = document.createElement("p");
    name.className = "item-name";
    name.textContent = item.name;
    mid.append(name);
    if (item.unitPrice) {
      const unit = document.createElement("p");
      unit.className = "item-price";
      unit.textContent = item.unitPrice;
      mid.append(unit);
    }
    const line = document.createElement("span");
    line.className = "line-total";
    line.textContent = item.lineTotal || "";
    row.append(qty, mid, line);
    list.append(row);
  }

  body.append(top, meta, list, totals(order));
  const tracking = trackingBlock(order);
  if (tracking) body.append(tracking);
  if (order.note) {
    const note = document.createElement("p");
    note.className = "note";
    note.textContent = order.note;
    body.append(note);
  }
  card.append(bar, body);
}

function totals(order) {
  const wrap = document.createElement("div");
  wrap.className = "totals";
  const rows = [
    ["Subtotal", order.subtotal],
    ["Discount", order.discount, "discount"],
    ["Shipping", order.shipping],
    ["Tax", order.tax],
    [totalLabel(order), order.total, "total"],
  ];
  for (const [label, value, kind] of rows) {
    if (!value) continue;
    const row = document.createElement("div");
    row.className = kind ? `money-row ${kind}` : "money-row";
    const name = document.createElement("span");
    name.textContent = label;
    const amount = document.createElement("span");
    amount.textContent = value;
    row.append(name, amount);
    wrap.append(row);
  }
  return wrap;
}

function trackingBlock(order) {
  const bits = [order.carrier, order.trackingNumber, order.trackingUrl, order.trackingStatus].filter(Boolean);
  if (bits.length === 0) return null;
  const block = document.createElement("div");
  block.className = "tracking";
  const kicker = document.createElement("p");
  kicker.className = "kicker";
  kicker.textContent = order.carrier ? `Tracking · ${order.carrier}` : "Tracking";
  block.append(kicker);
  const href = safeUrl(order.trackingUrl);
  if (order.trackingNumber || href) {
    const number = document.createElement("p");
    number.className = "number";
    const label = order.trackingNumber || href;
    if (href) {
      const link = document.createElement("a");
      link.href = href;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      link.textContent = label;
      number.append(link);
    } else {
      number.textContent = label;
    }
    block.append(number);
  }
  if (order.trackingStatus && order.trackingStatus !== order.status) {
    const sub = document.createElement("p");
    sub.className = "sub";
    sub.textContent = order.trackingStatus;
    block.append(sub);
  }
  return block;
}

function chip(text) {
  const node = document.createElement("span");
  const lower = text.toLowerCase();
  const shipped = /transit|deliver|\bship/.test(lower) && !/\bnot\b|\bunship/.test(lower);
  const tone = /cancel|refund|fail|return/.test(lower) ? "bad" : shipped ? "good" : "";
  node.className = tone ? `chip ${tone}` : "chip";
  node.textContent = text;
  return node;
}

function placeholder(eyebrow, message) {
  const wrap = document.createElement("div");
  wrap.className = "placeholder";
  const kicker = document.createElement("p");
  kicker.className = "eyebrow";
  kicker.textContent = eyebrow;
  const copy = document.createElement("p");
  copy.textContent = message;
  wrap.append(kicker, copy);
  return wrap;
}

function safeUrl(value) {
  try {
    const parsed = new URL(value);
    if (parsed.protocol === "http:" || parsed.protocol === "https:") return parsed.href;
  } catch {
    return "";
  }
  return "";
}

function renderPlaceholder(
  eyebrow = "Waiting",
  message = "Load a sample or paste a confirmation. The card will show the retailer, line items, totals, and tracking.",
) {
  card.setAttribute("aria-busy", "false");
  card.dataset.state = "empty";
  card.replaceChildren();
  const bar = document.createElement("div");
  bar.className = "card-bar";
  const body = document.createElement("div");
  body.className = "card-body";
  body.append(placeholder(eyebrow, message));
  card.append(bar, body);
}

function renderLoading() {
  card.setAttribute("aria-busy", "true");
  card.dataset.state = "loading";
  card.replaceChildren();
  const bar = document.createElement("div");
  bar.className = "card-bar";
  const body = document.createElement("div");
  body.className = "card-body";
  const skeleton = document.createElement("div");
  skeleton.className = "skeleton";
  skeleton.setAttribute("aria-hidden", "true");
  for (const size of ["wide", "mid", "short", "mid"]) {
    const line = document.createElement("div");
    line.className = `bar ${size}`;
    skeleton.append(line);
  }
  body.append(skeleton);
  card.append(bar, body);
}

function metaBit(text) {
  const span = document.createElement("span");
  span.textContent = text;
  return span;
}

function totalLabel(order) {
  if (order.currency && order.total && !/[$€£¥]/.test(order.total)) {
    return `Total (${order.currency})`;
  }
  return "Total";
}

function summary(order) {
  if (!order.isOrder) return order.note || "No order found in that text.";
  const bits = [order.retailer || "Order"];
  if (order.items.length) {
    bits.push(`${order.items.length} item${order.items.length === 1 ? "" : "s"}`);
  }
  if (order.total) bits.push(`total ${order.total}`);
  return `Order card ready. ${bits.join(", ")}.`;
}

function setPressed(id) {
  for (const button of samplesRoot.querySelectorAll(".sample")) {
    button.setAttribute("aria-pressed", button.dataset.id === id ? "true" : "false");
  }
}

function setBusy(next) {
  busy = next;
  extractButton.disabled = next;
  clearButton.disabled = next;
  extractButton.textContent = next ? "Reading…" : "Extract order";
  for (const button of samplesRoot.querySelectorAll(".sample")) button.disabled = next;
}

function setStatus(message, isError = false) {
  statusLine.textContent = message;
  statusLine.classList.toggle("error", Boolean(isError));
}

function revealCard() {
  const narrow = window.matchMedia("(max-width: 899px)").matches;
  if (!narrow) return;
  const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  card.scrollIntoView({ behavior: reduce ? "auto" : "smooth", block: "start" });
}

async function fetchJson(url, options) {
  let response;
  try {
    response = await fetch(url, options);
  } catch {
    throw new Error("Could not reach the local server.");
  }
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || "The request failed.");
  return data;
}

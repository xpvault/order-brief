# Order Brief

A small local demo from XP Vault. Paste a retailer order-confirmation email, or load one of the fictional samples, and Order Brief returns a card with the retailer, order number, items and quantities, totals, and tracking when the email includes it.

Grok does the reading. The app does not store the email.

## Run locally

You need Node.js 20 or newer and an [xAI API key](https://console.x.ai).

```bash
cp .env.example .env
# set XAI_API_KEY in .env
node server.js
```

Open http://localhost:3000. Paste an email or choose a sample.

`npm start` does the same thing. There are no packages to install. Restart the server after you change `.env`. `.env` is gitignored.

The three emails in `samples/` are fictional and were written for this demo. They are not real customer mail.

## How the Grok call works

The browser sends the email to this app. `server.js` then calls the OpenAI-compatible chat completions API with the key from `XAI_API_KEY`. The key never goes to the browser.

```http
POST https://api.x.ai/v1/chat/completions
Authorization: Bearer $XAI_API_KEY
Content-Type: application/json
```

```json
{
  "model": "grok-4.7",
  "reasoning_effort": "low",
  "temperature": 0,
  "response_format": {
    "type": "json_schema",
    "json_schema": { "name": "order_brief", "strict": true, "schema": {} }
  },
  "messages": [
    { "role": "system", "content": "Extract the order. Do not invent fields." },
    { "role": "user", "content": "<the pasted email>" }
  ]
}
```

The schema asks for the retailer, order number, line items, money totals, and tracking. The server checks the JSON before drawing the card. Set `GROK_MODEL` in `.env` to use a different Grok model. If the API rejects the schema request, the server retries once asking for a plain JSON object.

## License

MIT. See [LICENSE](LICENSE).

# InkMate AI Gateway

Cloudflare Worker that keeps the Volcano Ark API key out of the browser and validates AI input/output for InkMate.

## Prerequisites

- Cloudflare account and Wrangler 4.36+
- A Volcano Ark endpoint that supports image understanding and JSON output
- The endpoint ID in `ARK_MODEL`

## Configure

1. Edit `wrangler.toml`:
   - Set `ALLOWED_ORIGINS` to the production frontend and any local development origin.
   - Set `ARK_MODEL` to the visual model endpoint ID.
   - Change `namespace_id` if `1001` conflicts with another rate-limit binding in the same account.
2. Add the secret:

```bash
cd worker
npx wrangler secret put ARK_API_KEY
```

3. Deploy:

```bash
npx wrangler deploy
```

4. Build the frontend with the returned URL:

```bash
VITE_AI_GATEWAY_URL=https://inkmate-ai-gateway.<account>.workers.dev npm run build
```

Do not commit `.dev.vars`, API keys, or endpoint credentials.

## API

The Worker accepts `POST` JSON only:

- `{ "action": "recognize", "image": "data:image/jpeg;base64,..." }`
- `{ "action": "evaluate", "items": [...], "styleReferences": [...] }`

Controls:

- Origin allowlist and CORS
- 12MB request limit
- Image Data URL validation and per-image length limit
- At most 50 recognized characters and 6 evaluated characters per batch
- Cloudflare rate-limit binding (20 requests / minute / edge location / connecting IP)
- JSON-only upstream request and strict response normalization
- `Cache-Control: no-store`; the Worker does not write images to storage

Cloudflare's native limit is approximate and enforced per edge location. Add a stricter WAF rule or Durable Object if the public service needs a hard global budget.

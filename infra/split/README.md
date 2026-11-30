# The free split demo

The public demo on free plans only, without a server of our own:

| Piece                                           | Host   | Free limit that matters                                                                                    |
| ----------------------------------------------- | ------ | ---------------------------------------------------------------------------------------------------------- |
| Website (apps/web)                              | Vercel | none here                                                                                                  |
| Core and the agent, one container (this folder) | Render | sleeps after 15 minutes without visits: the next visit waits about a minute; 750 hours a month per account |
| PostgreSQL                                      | Neon   | 100 compute hours a month: the database sleeps when Render does                                            |
| Photos (S3)                                     | Neon   | the buckets are private: the container serves the public photos (`/media`)                                 |

Payments run on Stripe in test mode (card 4242 4242 4242 4242). For a real server, see
[docker-compose.public.yml](../../docker-compose.public.yml) and [infra/deploy/setup.sh](../deploy/setup.sh).

## How it fits

`start.mts` runs in the Render container and answers on its one port: `/api/v1/chat`, `/conversations` and
`/assistant` go to the agent, the rest of `/api/v1` to core (the Stripe webhook included), and
`GET /media/<key>` reads a photo from the public bucket (Neon's storage has no public buckets). `/internal`
is never routed. On an empty database, core (`SEED_DEMO=true`) loads the Maple & Co demo shop
(`demo@selly.example`, see `apps/core/src/dev/seed.ts`).

## Setting it up

1. **Neon**: a project in Frankfurt. Under Connect, connection pooling off: copy the connection string. Under
   Storage, two buckets (photos, and uploads and voice notes) and an S3 credential. The uploads bucket needs a CORS
   rule allowing `PUT` from the site's address (any S3 client: `put-bucket-cors`).
2. **Render**: New, Blueprint, this repository (render.yaml). Fill in the values it asks for:
   - `APP_BASE_URL`: the site's address on Vercel, e.g. `https://selly-demo.vercel.app`
   - `DATABASE_URL`, `DATABASE_DIRECT_URL`: Neon's connection string, both
   - `S3_ENDPOINT`, `S3_PRESIGN_ENDPOINT`: the storage endpoint; `S3_REGION`: its region
   - `CDN_BASE_URL`: the Render service's address + `/media`, e.g. `https://selly-api.onrender.com/media`
   - `S3_BUCKET_PUBLIC`, `S3_BUCKET_PRIVATE`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`
   - `STRIPE_SECRET_KEY`, `STRIPE_PUBLISHABLE_KEY` (test keys), and `STRIPE_WEBHOOK_SECRET`: in the Stripe dashboard add a
     webhook endpoint `<service address>/api/v1/webhooks/stripe` for `checkout.session.completed`,
     `checkout.session.expired` and `checkout.session.async_payment_succeeded`, and copy its signing secret
3. **Vercel**: Add New, Project, this repository. Root Directory `apps/web`. Environment variables, with the Render
   service's address (e.g. `https://selly-api.onrender.com`):
   - `CORE_URL` and `AGENT_URL`: that address

The first deploy of Render takes about ten minutes; then the shop is at `<APP_BASE_URL>/s/maple-and-co`.

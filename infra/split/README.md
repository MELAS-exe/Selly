# The free split demo

The public demo on free plans only, without a server of our own:

| Piece                                                                          | Host   | Free limit that matters                                                                                    |
| ------------------------------------------------------------------------------ | ------ | ---------------------------------------------------------------------------------------------------------- |
| Website (apps/web)                                                             | Vercel | none here                                                                                                  |
| Core, the agent, the fake wallets and their relay, one container (this folder) | Render | sleeps after 15 minutes without visits: the next visit waits about a minute; 750 hours a month per account |
| PostgreSQL                                                                     | Neon   | 100 compute hours a month: the database sleeps when Render does                                            |
| Photos (S3)                                                                    | Neon   | the buckets are private: the container serves the public photos (`/media`)                                 |

Demo only: the wallets are fake, and anyone can pay an invoice with the demo button. For a real server, see
[docker-compose.public.yml](../../docker-compose.public.yml) and [infra/deploy/setup.sh](../deploy/setup.sh).

## How it fits

`start.mts` runs in the Render container and answers on its one port: `/api/v1/chat`, `/conversations` and
`/assistant` go to the agent, the rest of `/api/v1` to core, `POST /demo-wallet/pay` to the fake wallets, and
`GET /media/<key>` reads a photo from the public bucket (Neon's storage has no public buckets). `/internal`
is never routed. On an empty database it links the platform wallet and makes Maison Sokhna (two or three minutes).

The fake wallets' keys come from `TESTWALLET_SEED`: Render wipes the disk on every restart, and the links saved in the
database must keep pointing at the same wallets. Their invoices live in memory: an order placed before a restart is
paid again from a new order.

## Setting it up

1. **Neon**: a project in Frankfurt. Under Connect, connection pooling off: copy the connection string. Under
   Storage, two buckets (photos, and uploads and voice notes) and an S3 credential. The uploads bucket needs a CORS
   rule allowing `PUT` from the site's address (any S3 client: `put-bucket-cors`).
2. **Render**: New, Blueprint, this repository (render.yaml). Fill in the values it asks for:
   - `APP_BASE_URL`: the site's address on Vercel, e.g. `https://selly-demo.vercel.app`
   - `DATABASE_URL`, `DATABASE_DIRECT_URL`, `DEMO_DATABASE_URL`: Neon's connection string, all three
   - `S3_ENDPOINT`, `S3_PRESIGN_ENDPOINT`: the storage endpoint; `S3_REGION`: its region
   - `CDN_BASE_URL`: the Render service's address + `/media`, e.g. `https://selly-api.onrender.com/media`
   - `S3_BUCKET_PUBLIC`, `S3_BUCKET_PRIVATE`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`
3. **Vercel**: Add New, Project, this repository. Root Directory `apps/web`. Environment variables, with the Render
   service's address (e.g. `https://selly-api.onrender.com`):
   - `CORE_URL` and `AGENT_URL`: that address
   - `DEMO_WALLET_URL`: that address + `/demo-wallet`

The first deploy of Render takes about ten minutes; then the shop is at `<APP_BASE_URL>/s/maison-sokhna`.

# The free split demo

The public demo on free plans only, without a server of our own:

| Piece                                                                          | Host         | Free limit that matters                                                                                    |
| ------------------------------------------------------------------------------ | ------------ | ---------------------------------------------------------------------------------------------------------- |
| Website (apps/web)                                                             | Vercel       | none here                                                                                                  |
| Core, the agent, the fake wallets and their relay, one container (this folder) | Render       | sleeps after 15 minutes without visits: the next visit waits about a minute; 750 hours a month per account |
| PostgreSQL                                                                     | Neon         | 100 compute hours a month: the database sleeps when Render does                                            |
| Photos (S3)                                                                    | Backblaze B2 | 10 GB                                                                                                      |

Demo only: the wallets are fake, and anyone can pay an invoice with the demo button. For a real server, see
[docker-compose.public.yml](../../docker-compose.public.yml) and [infra/deploy/setup.sh](../deploy/setup.sh).

## How it fits

`start.mts` runs in the Render container and answers on its one port: `/api/v1/chat`, `/conversations` and
`/assistant` go to the agent, the rest of `/api/v1` to core, `POST /demo-wallet/pay` to the fake wallets. `/internal`
is never routed. On an empty database it links the platform wallet and makes Maison Sokhna (two or three minutes).

The fake wallets' keys come from `TESTWALLET_SEED`: Render wipes the disk on every restart, and the links saved in the
database must keep pointing at the same wallets. Their invoices live in memory: an order placed before a restart is
paid again from a new order.

## Setting it up

1. **Neon**: a project in Frankfurt; under Connect, connection pooling off. Copy the connection string.
2. **Backblaze B2**: two buckets, one Public (photos) and one Private (uploads, voice notes), and an application key
   with read and write access to both. The private bucket needs a CORS rule allowing `PUT` from the site's address.
3. **Render**: New, Blueprint, this repository (render.yaml). Fill in the values it asks for:
   - `APP_BASE_URL`: the site's address on Vercel, e.g. `https://selly-demo.vercel.app`
   - `DATABASE_URL`, `DATABASE_DIRECT_URL`, `DEMO_DATABASE_URL`: Neon's connection string, all three
   - `S3_ENDPOINT`, `S3_PRESIGN_ENDPOINT`: `https://` + the bucket's endpoint, e.g. `https://s3.eu-central-003.backblazeb2.com`
   - `S3_REGION`: the middle of that endpoint, e.g. `eu-central-003`
   - `CDN_BASE_URL`: the endpoint + `/` + the public bucket
   - `S3_BUCKET_PUBLIC`, `S3_BUCKET_PRIVATE`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`
4. **Vercel**: Add New, Project, this repository. Root Directory `apps/web`. Environment variables, with the Render
   service's address (e.g. `https://selly-api.onrender.com`):
   - `CORE_URL` and `AGENT_URL`: that address
   - `DEMO_WALLET_URL`: that address + `/demo-wallet`

The first deploy of Render takes about ten minutes; then the shop is at `<APP_BASE_URL>/s/maison-sokhna`.

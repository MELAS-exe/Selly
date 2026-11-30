-- The three subscription plans (docs/architecture.md section 3.7). Prices are USD cents.
-- Prices live in the database: change them with a new migration or an admin command, never in code.
INSERT INTO "core"."plans" ("id", "name", "monthly_price", "currency", "period_prices", "limits", "sort") VALUES
  ('starter', 'Starter', 900, 'USD',
   '{"1": 900, "3": 2565, "12": 9000}',
   '{"products": 30, "agent_turns_per_month": 300, "drafts_per_month": 10, "voice_notes": false, "email_alerts": false, "powered_by_badge": true, "embed_widget": false, "support": "help_pages"}',
   1),
  ('pro', 'Pro', 2900, 'USD',
   '{"1": 2900, "3": 8265, "12": 29000}',
   '{"products": 200, "agent_turns_per_month": 1500, "drafts_per_month": 100, "voice_notes": true, "email_alerts": true, "powered_by_badge": false, "embed_widget": false, "support": "two_working_days"}',
   2),
  ('business', 'Business', 7900, 'USD',
   '{"1": 7900, "3": 22515, "12": 79000}',
   '{"products": 1000, "agent_turns_per_month": 6000, "drafts_per_month": 500, "voice_notes": true, "email_alerts": true, "powered_by_badge": false, "embed_widget": true, "support": "one_working_day"}',
   3)
ON CONFLICT ("id") DO NOTHING;

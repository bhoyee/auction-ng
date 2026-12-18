# Database schema

Generated from the migrated PostgreSQL catalog with `pnpm db:docs`. All application tables, including staff credentials, immutable lot settlements and contiguous closing cursors, are listed below. `_prisma_migrations` is maintained by Prisma and is not an application table.

Entity IDs are UUIDs; the authentication rate-limit primary key is a keyed hash. Times use `timestamp(3) with time zone` (UTC storage; WAT formatting belongs at the UI edge). Every foreign key uses RESTRICT on deletion and updates. PostgreSQL primary keys and unique constraints include backing unique indexes. Nullable unique columns allow multiple NULLs.

Money is integer kobo in bigint columns; non-ledger amounts and total wallet funds are constrained to JavaScript safe integers. Ledger postings use bigint without conversion to number. Wallet balances are derived from ledger accounts; `wallet_balances` is a cache written only by the ledger service in the same transaction as each journal, and checked against the entries every hour. Ledger journals have an operation-level unique idempotency key and postings have their own unique keys. Only `apps/api/src/ledger` may write ledger tables. T05 owns money operations and available-funds checks; see [wallet contracts](wallet-ledger.md).

Sensitive values use versioned AES-256-GCM envelopes in bytea columns. Keyed SHA-256 hashes support equality lookup and uniqueness without storing plaintext phone/BVN/email values. Pickup passes have a lookup hash and an authenticated encrypted token for buyer retrieval. Notification payloads are encrypted.

Statuses and role vocabulary are defined only in `packages/shared/src/database-values.ts` and frozen into each migration’s CHECK constraints. The demo seed creates draft lots and unverified fictional users; it does not fund wallets or create ledger records.

## account_security_challenges

| Column             | PostgreSQL type             | Nullable | Default |
| ------------------ | --------------------------- | -------- | ------- |
| id                 | uuid                        | No       | —       |
| user_id            | uuid                        | No       | —       |
| session_id         | uuid                        | No       | —       |
| purpose            | character varying(24)       | No       | —       |
| payload_ciphertext | bytea                       | No       | —       |
| code_hash          | character varying(64)       | No       | —       |
| attempts           | integer                     | No       | 0       |
| email_verified_at  | timestamp(3) with time zone | Yes      | —       |
| consumed_at        | timestamp(3) with time zone | Yes      | —       |
| expires_at         | timestamp(3) with time zone | No       | —       |
| created_at         | timestamp(3) with time zone | No       | now()   |

Relations and constraints:

- `account_security_challenges_attempts_check`: `CHECK (attempts >= 0 AND attempts <= 5)`
- `account_security_challenges_pkey`: `PRIMARY KEY (id)`
- `account_security_challenges_purpose_check`: `CHECK (purpose::text = ANY (ARRAY['enable'::character varying, 'disable'::character varying, 'rotate'::character varying, 'recovery'::character varying, 'change-password'::character varying, 'purchase-unlock'::character varying, 'staff-confirm'::character varying]::text[]))`
- `account_security_challenges_session_id_fkey`: `FOREIGN KEY (session_id) REFERENCES auth_sessions(id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `account_security_challenges_user_id_fkey`: `FOREIGN KEY (user_id) REFERENCES users(id) ON UPDATE RESTRICT ON DELETE RESTRICT`

Indexes (including those backing primary/unique keys):

- `account_security_challenges_expires_at_id_idx`: `CREATE INDEX account_security_challenges_expires_at_id_idx ON public.account_security_challenges USING btree (expires_at, id)`
- `account_security_challenges_pkey`: `CREATE UNIQUE INDEX account_security_challenges_pkey ON public.account_security_challenges USING btree (id)`
- `account_security_challenges_session_id_idx`: `CREATE INDEX account_security_challenges_session_id_idx ON public.account_security_challenges USING btree (session_id)`
- `account_security_challenges_user_id_created_at_id_idx`: `CREATE INDEX account_security_challenges_user_id_created_at_id_idx ON public.account_security_challenges USING btree (user_id, created_at, id)`

## admin_alerts

| Column             | PostgreSQL type             | Nullable | Default                       |
| ------------------ | --------------------------- | -------- | ----------------------------- |
| id                 | uuid                        | No       | gen_random_uuid()             |
| source_event_id    | uuid                        | No       | —                             |
| channel            | character varying(16)       | No       | 'whatsapp'::character varying |
| payload_ciphertext | bytea                       | No       | —                             |
| status             | character varying(16)       | No       | 'pending'::character varying  |
| attempts           | integer                     | No       | 0                             |
| locked_until       | timestamp(3) with time zone | Yes      | —                             |
| sent_at            | timestamp(3) with time zone | Yes      | —                             |
| created_at         | timestamp(3) with time zone | No       | CURRENT_TIMESTAMP             |

Relations and constraints:

- `admin_alerts_attempts_check`: `CHECK (attempts >= 0)`
- `admin_alerts_channel_check`: `CHECK (channel::text = 'whatsapp'::text)`
- `admin_alerts_pkey`: `PRIMARY KEY (id)`
- `admin_alerts_status_check`: `CHECK (status::text = ANY (ARRAY['pending'::character varying, 'sending'::character varying, 'sent'::character varying, 'failed'::character varying]::text[]))`

Indexes (including those backing primary/unique keys):

- `admin_alerts_pkey`: `CREATE UNIQUE INDEX admin_alerts_pkey ON public.admin_alerts USING btree (id)`
- `admin_alerts_source_event_id_key`: `CREATE UNIQUE INDEX admin_alerts_source_event_id_key ON public.admin_alerts USING btree (source_event_id)`
- `admin_alerts_status_created_at_id_idx`: `CREATE INDEX admin_alerts_status_created_at_id_idx ON public.admin_alerts USING btree (status, created_at, id)`

## analytics_bidder_daily

Materialised analytics read model; derived data only. Unique indexes support atomic concurrent refresh. No source records are changed.

| Column | PostgreSQL type | Nullable | Default |
| ------ | --------------- | -------- | ------- |
| day    | date            | Yes      | —       |
| bidder | text            | Yes      | —       |

Relations and constraints:

Indexes (including those backing primary/unique keys):

- `analytics_bidder_daily_key_idx`: `CREATE UNIQUE INDEX analytics_bidder_daily_key_idx ON public.analytics_bidder_daily USING btree (day, bidder)`

## analytics_category_daily

Materialised analytics read model; derived data only. Unique indexes support atomic concurrent refresh. No source records are changed.

| Column      | PostgreSQL type        | Nullable | Default |
| ----------- | ---------------------- | -------- | ------- |
| day         | date                   | Yes      | —       |
| category_id | uuid                   | Yes      | —       |
| location_id | uuid                   | Yes      | —       |
| category    | character varying(100) | Yes      | —       |
| gmv         | bigint                 | Yes      | —       |

Relations and constraints:

Indexes (including those backing primary/unique keys):

- `analytics_category_daily_key_idx`: `CREATE UNIQUE INDEX analytics_category_daily_key_idx ON public.analytics_category_daily USING btree (day, category_id, location_id)`

## analytics_lot_facts

Materialised analytics read model; derived data only. Unique indexes support atomic concurrent refresh. No source records are changed.

| Column      | PostgreSQL type             | Nullable | Default |
| ----------- | --------------------------- | -------- | ------- |
| id          | uuid                        | Yes      | —       |
| title       | character varying(200)      | Yes      | —       |
| lot_number  | character varying(40)       | Yes      | —       |
| category_id | uuid                        | Yes      | —       |
| location_id | uuid                        | Yes      | —       |
| category    | character varying(100)      | Yes      | —       |
| listed_day  | date                        | Yes      | —       |
| closed_day  | date                        | Yes      | —       |
| closed_at   | timestamp(3) with time zone | Yes      | —       |
| won         | boolean                     | Yes      | —       |
| hammer      | bigint                      | Yes      | —       |
| retail      | bigint                      | Yes      | —       |
| accepted    | bigint                      | Yes      | —       |
| paid        | boolean                     | Yes      | —       |
| collected   | boolean                     | Yes      | —       |

Relations and constraints:

Indexes (including those backing primary/unique keys):

- `analytics_lot_facts_close_idx`: `CREATE INDEX analytics_lot_facts_close_idx ON public.analytics_lot_facts USING btree (closed_day, hammer DESC)`
- `analytics_lot_facts_id_idx`: `CREATE UNIQUE INDEX analytics_lot_facts_id_idx ON public.analytics_lot_facts USING btree (id)`
- `analytics_lot_facts_launch_idx`: `CREATE INDEX analytics_lot_facts_launch_idx ON public.analytics_lot_facts USING btree (listed_day)`

## analytics_snapshots

| Column       | PostgreSQL type             | Nullable | Default |
| ------------ | --------------------------- | -------- | ------- |
| id           | smallint                    | No       | —       |
| generated_at | timestamp(3) with time zone | No       | —       |
| metrics_at   | timestamp(3) with time zone | Yes      | —       |
| payload      | jsonb                       | No       | —       |

Relations and constraints:

- `analytics_snapshots_id_check`: `CHECK (id = 1)`
- `analytics_snapshots_pkey`: `PRIMARY KEY (id)`

Indexes (including those backing primary/unique keys):

- `analytics_snapshots_pkey`: `CREATE UNIQUE INDEX analytics_snapshots_pkey ON public.analytics_snapshots USING btree (id)`

## auction_fee_controls

| Column          | PostgreSQL type       | Nullable | Default |
| --------------- | --------------------- | -------- | ------- |
| id              | integer               | No       | —       |
| current_version | character varying(40) | No       | —       |

Relations and constraints:

- `auction_fee_controls_current_version_fkey`: `FOREIGN KEY (current_version) REFERENCES auction_fee_policies(version) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `auction_fee_controls_id_check`: `CHECK (id = 1)`
- `auction_fee_controls_pkey`: `PRIMARY KEY (id)`

Indexes (including those backing primary/unique keys):

- `auction_fee_controls_pkey`: `CREATE UNIQUE INDEX auction_fee_controls_pkey ON public.auction_fee_controls USING btree (id)`

## auction_fee_policies

| Column                 | PostgreSQL type             | Nullable | Default |
| ---------------------- | --------------------------- | -------- | ------- |
| version                | character varying(40)       | No       | —       |
| revision               | integer                     | No       | —       |
| service_charge_enabled | boolean                     | No       | —       |
| premium_bps            | integer                     | No       | —       |
| lot_fee_enabled        | boolean                     | No       | —       |
| lot_fee_kobo           | bigint                      | No       | —       |
| vat_enabled            | boolean                     | No       | —       |
| vat_bps                | integer                     | No       | —       |
| created_by_id          | uuid                        | Yes      | —       |
| created_at             | timestamp(3) with time zone | No       | now()   |

Relations and constraints:

- `auction_fee_policies_created_by_id_fkey`: `FOREIGN KEY (created_by_id) REFERENCES users(id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `auction_fee_policies_lot_fee_kobo_check`: `CHECK (lot_fee_kobo >= 0 AND lot_fee_kobo <= '9007199254740991'::bigint)`
- `auction_fee_policies_pkey`: `PRIMARY KEY (version)`
- `auction_fee_policies_premium_bps_check`: `CHECK (premium_bps >= 0 AND premium_bps <= 10000)`
- `auction_fee_policies_revision_check`: `CHECK (revision >= 0 AND revision <= 2147483646)`
- `auction_fee_policies_revision_key`: `UNIQUE (revision)`
- `auction_fee_policies_vat_bps_check`: `CHECK (vat_bps >= 0 AND vat_bps <= 10000)`

Indexes (including those backing primary/unique keys):

- `auction_fee_policies_pkey`: `CREATE UNIQUE INDEX auction_fee_policies_pkey ON public.auction_fee_policies USING btree (version)`
- `auction_fee_policies_revision_key`: `CREATE UNIQUE INDEX auction_fee_policies_revision_key ON public.auction_fee_policies USING btree (revision)`

## auction_pause_commands

| Column        | PostgreSQL type             | Nullable | Default                      |
| ------------- | --------------------------- | -------- | ---------------------------- |
| id            | uuid                        | No       | —                            |
| namespace     | character varying(160)      | No       | —                            |
| actor_id      | uuid                        | No       | —                            |
| operation     | character varying(16)       | No       | —                            |
| status        | character varying(16)       | No       | 'pending'::character varying |
| paused_at     | bigint                      | Yes      | —                            |
| resumed_at    | bigint                      | Yes      | —                            |
| cursor_lot_id | uuid                        | Yes      | —                            |
| created_at    | timestamp(3) with time zone | No       | now()                        |
| completed_at  | timestamp(3) with time zone | Yes      | —                            |

Relations and constraints:

- `auction_pause_commands_actor_id_fkey`: `FOREIGN KEY (actor_id) REFERENCES users(id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `auction_pause_commands_operation_check`: `CHECK (operation::text = ANY (ARRAY['pause_all'::character varying, 'resume_all'::character varying]::text[]))`
- `auction_pause_commands_pkey`: `PRIMARY KEY (id)`
- `auction_pause_commands_status_check`: `CHECK (status::text = ANY (ARRAY['pending'::character varying, 'applying'::character varying, 'completed'::character varying]::text[]))`

Indexes (including those backing primary/unique keys):

- `auction_pause_commands_pkey`: `CREATE UNIQUE INDEX auction_pause_commands_pkey ON public.auction_pause_commands USING btree (id)`
- `auction_pause_namespace_created_idx`: `CREATE INDEX auction_pause_namespace_created_idx ON public.auction_pause_commands USING btree (namespace, created_at, id)`
- `auction_pause_one_pending_idx`: `CREATE UNIQUE INDEX auction_pause_one_pending_idx ON public.auction_pause_commands USING btree (namespace) WHERE ((status)::text <> 'completed'::text)`

## auction_resume_lots

| Column           | PostgreSQL type             | Nullable | Default           |
| ---------------- | --------------------------- | -------- | ----------------- |
| id               | uuid                        | No       | gen_random_uuid() |
| command_id       | uuid                        | No       | —                 |
| lot_id           | uuid                        | No       | —                 |
| old_end_at       | bigint                      | No       | —                 |
| new_end_at       | bigint                      | No       | —                 |
| new_start_at     | bigint                      | Yes      | —                 |
| schedule_changed | boolean                     | No       | false             |
| completed_at     | timestamp(3) with time zone | Yes      | —                 |
| applied          | boolean                     | Yes      | —                 |
| pause_eligible   | boolean                     | No       | false             |

Relations and constraints:

- `auction_resume_lots_check`: `CHECK (new_end_at >= old_end_at AND new_end_at <= '9007199254740991'::bigint)`
- `auction_resume_lots_command_id_fkey`: `FOREIGN KEY (command_id) REFERENCES auction_pause_commands(id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `auction_resume_lots_command_id_lot_id_key`: `UNIQUE (command_id, lot_id)`
- `auction_resume_lots_lot_id_fkey`: `FOREIGN KEY (lot_id) REFERENCES lots(id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `auction_resume_lots_old_end_at_check`: `CHECK (old_end_at >= 0)`
- `auction_resume_lots_pkey`: `PRIMARY KEY (id)`

Indexes (including those backing primary/unique keys):

- `auction_resume_lots_command_id_lot_id_key`: `CREATE UNIQUE INDEX auction_resume_lots_command_id_lot_id_key ON public.auction_resume_lots USING btree (command_id, lot_id)`
- `auction_resume_lots_lot_idx`: `CREATE INDEX auction_resume_lots_lot_idx ON public.auction_resume_lots USING btree (lot_id, completed_at, id)`
- `auction_resume_lots_pkey`: `CREATE UNIQUE INDEX auction_resume_lots_pkey ON public.auction_resume_lots USING btree (id)`

## audit_log

| Column            | PostgreSQL type             | Nullable | Default           |
| ----------------- | --------------------------- | -------- | ----------------- |
| id                | uuid                        | No       | gen_random_uuid() |
| actor_id          | uuid                        | Yes      | —                 |
| action            | character varying(80)       | No       | —                 |
| entity_type       | character varying(80)       | No       | —                 |
| entity_id         | character varying(160)      | No       | —                 |
| before_ciphertext | bytea                       | Yes      | —                 |
| after_ciphertext  | bytea                       | Yes      | —                 |
| created_at        | timestamp(3) with time zone | No       | CURRENT_TIMESTAMP |
| ip_masked         | character varying(48)       | Yes      | —                 |
| country           | character varying(2)        | Yes      | —                 |
| session_id        | uuid                        | Yes      | —                 |

Relations and constraints:

- `audit_log_actor_id_fkey`: `FOREIGN KEY (actor_id) REFERENCES users(id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `audit_log_pkey`: `PRIMARY KEY (id)`

Indexes (including those backing primary/unique keys):

- `audit_log_action_created_at_id_idx`: `CREATE INDEX audit_log_action_created_at_id_idx ON public.audit_log USING btree (action, created_at, id)`
- `audit_log_actor_id_created_at_id_idx`: `CREATE INDEX audit_log_actor_id_created_at_id_idx ON public.audit_log USING btree (actor_id, created_at, id)`
- `audit_log_created_id_idx`: `CREATE INDEX audit_log_created_id_idx ON public.audit_log USING btree (created_at, id)`
- `audit_log_entity_type_entity_id_created_at_id_idx`: `CREATE INDEX audit_log_entity_type_entity_id_created_at_id_idx ON public.audit_log USING btree (entity_type, entity_id, created_at, id)`
- `audit_log_pkey`: `CREATE UNIQUE INDEX audit_log_pkey ON public.audit_log USING btree (id)`

## auth_challenges

| Column                   | PostgreSQL type             | Nullable | Default                     |
| ------------------------ | --------------------------- | -------- | --------------------------- |
| id                       | uuid                        | No       | —                           |
| email_hash               | character varying(64)       | No       | —                           |
| email_ciphertext         | bytea                       | No       | —                           |
| code_hash                | character varying(64)       | No       | —                           |
| device_hash              | character varying(64)       | No       | —                           |
| client                   | character varying(8)        | No       | —                           |
| attempts                 | integer                     | No       | 0                           |
| consumed_at              | timestamp(3) with time zone | Yes      | —                           |
| expires_at               | timestamp(3) with time zone | No       | —                           |
| created_at               | timestamp(3) with time zone | No       | CURRENT_TIMESTAMP           |
| purpose                  | character varying(16)       | No       | 'legacy'::character varying |
| password_hash            | text                        | Yes      | —                           |
| pending_name             | character varying(120)      | Yes      | —                           |
| pending_marketing_opt_in | boolean                     | No       | false                       |
| pending_phone_ciphertext | bytea                       | Yes      | —                           |
| pending_phone_hash       | character varying(64)       | Yes      | —                           |

Relations and constraints:

- `auth_challenges_attempts`: `CHECK (attempts >= 0 AND attempts <= 5)`
- `auth_challenges_client`: `CHECK (client::text = ANY (ARRAY['web'::character varying, 'mobile'::character varying]::text[]))`
- `auth_challenges_expiry`: `CHECK (expires_at > created_at)`
- `auth_challenges_pkey`: `PRIMARY KEY (id)`
- `auth_challenges_purpose_check`: `CHECK (purpose::text = ANY (ARRAY['legacy'::character varying, 'signup'::character varying, 'login'::character varying, 'reset'::character varying, 'staff-recovery'::character varying]::text[]))`

Indexes (including those backing primary/unique keys):

- `auth_challenges_email_hash_created_at_id_idx`: `CREATE INDEX auth_challenges_email_hash_created_at_id_idx ON public.auth_challenges USING btree (email_hash, created_at, id)`
- `auth_challenges_expires_at_id_idx`: `CREATE INDEX auth_challenges_expires_at_id_idx ON public.auth_challenges USING btree (expires_at, id)`
- `auth_challenges_pkey`: `CREATE UNIQUE INDEX auth_challenges_pkey ON public.auth_challenges USING btree (id)`

## auth_rate_limits

| Column     | PostgreSQL type             | Nullable | Default |
| ---------- | --------------------------- | -------- | ------- |
| key        | character varying(64)       | No       | —       |
| count      | integer                     | No       | —       |
| expires_at | timestamp(3) with time zone | No       | —       |

Relations and constraints:

- `auth_rate_limits_count`: `CHECK (count >= 1 AND count <= 1000000)`
- `auth_rate_limits_pkey`: `PRIMARY KEY (key)`

Indexes (including those backing primary/unique keys):

- `auth_rate_limits_expires_at_idx`: `CREATE INDEX auth_rate_limits_expires_at_idx ON public.auth_rate_limits USING btree (expires_at)`
- `auth_rate_limits_pkey`: `CREATE UNIQUE INDEX auth_rate_limits_pkey ON public.auth_rate_limits USING btree (key)`

## auth_recovery_codes

| Column     | PostgreSQL type             | Nullable | Default           |
| ---------- | --------------------------- | -------- | ----------------- |
| id         | uuid                        | No       | gen_random_uuid() |
| user_id    | uuid                        | No       | —                 |
| code_hash  | character varying(64)       | No       | —                 |
| used_at    | timestamp(3) with time zone | Yes      | —                 |
| created_at | timestamp(3) with time zone | No       | now()             |

Relations and constraints:

- `auth_recovery_codes_code_hash_key`: `UNIQUE (code_hash)`
- `auth_recovery_codes_pkey`: `PRIMARY KEY (id)`
- `auth_recovery_codes_user_id_fkey`: `FOREIGN KEY (user_id) REFERENCES users(id) ON UPDATE RESTRICT ON DELETE RESTRICT`

Indexes (including those backing primary/unique keys):

- `auth_recovery_codes_code_hash_key`: `CREATE UNIQUE INDEX auth_recovery_codes_code_hash_key ON public.auth_recovery_codes USING btree (code_hash)`
- `auth_recovery_codes_pkey`: `CREATE UNIQUE INDEX auth_recovery_codes_pkey ON public.auth_recovery_codes USING btree (id)`
- `auth_recovery_codes_user_id_used_at_id_idx`: `CREATE INDEX auth_recovery_codes_user_id_used_at_id_idx ON public.auth_recovery_codes USING btree (user_id, used_at, id)`

## auth_sessions

| Column                  | PostgreSQL type             | Nullable | Default           |
| ----------------------- | --------------------------- | -------- | ----------------- |
| id                      | uuid                        | No       | gen_random_uuid() |
| user_id                 | uuid                        | No       | —                 |
| family_id               | uuid                        | No       | —                 |
| device_hash             | character varying(64)       | No       | —                 |
| client                  | character varying(8)        | No       | —                 |
| access_hash             | character varying(64)       | No       | —                 |
| refresh_hash            | character varying(64)       | No       | —                 |
| access_expires_at       | timestamp(3) with time zone | No       | —                 |
| expires_at              | timestamp(3) with time zone | No       | —                 |
| revoked_at              | timestamp(3) with time zone | Yes      | —                 |
| created_at              | timestamp(3) with time zone | No       | CURRENT_TIMESTAMP |
| staff_mfa               | boolean                     | No       | false             |
| buyer_mfa               | boolean                     | No       | false             |
| authenticator_version   | integer                     | No       | 0                 |
| staff_authenticated     | boolean                     | No       | false             |
| staff_last_active_at    | timestamp(3) with time zone | No       | CURRENT_TIMESTAMP |
| buyer_last_active_at    | timestamp(3) with time zone | No       | CURRENT_TIMESTAMP |
| purchase_unlocked_until | timestamp(3) with time zone | Yes      | —                 |

Relations and constraints:

- `auth_sessions_authenticator_version_check`: `CHECK (authenticator_version >= 0)`
- `auth_sessions_client`: `CHECK (client::text = ANY (ARRAY['web'::character varying, 'mobile'::character varying]::text[]))`
- `auth_sessions_expiry`: `CHECK (expires_at > created_at AND access_expires_at > created_at)`
- `auth_sessions_id_user_id_key`: `UNIQUE (id, user_id)`
- `auth_sessions_pkey`: `PRIMARY KEY (id)`
- `auth_sessions_user_id_fkey`: `FOREIGN KEY (user_id) REFERENCES users(id) ON UPDATE RESTRICT ON DELETE RESTRICT`

Indexes (including those backing primary/unique keys):

- `auth_sessions_access_hash_key`: `CREATE UNIQUE INDEX auth_sessions_access_hash_key ON public.auth_sessions USING btree (access_hash)`
- `auth_sessions_buyer_active_idx`: `CREATE INDEX auth_sessions_buyer_active_idx ON public.auth_sessions USING btree (buyer_last_active_at, user_id)`
- `auth_sessions_created_scan_idx`: `CREATE INDEX auth_sessions_created_scan_idx ON public.auth_sessions USING btree (created_at, id)`
- `auth_sessions_device_idx`: `CREATE INDEX auth_sessions_device_idx ON public.auth_sessions USING btree (device_hash, user_id)`
- `auth_sessions_expires_at_id_idx`: `CREATE INDEX auth_sessions_expires_at_id_idx ON public.auth_sessions USING btree (expires_at, id)`
- `auth_sessions_family_id_id_idx`: `CREATE INDEX auth_sessions_family_id_id_idx ON public.auth_sessions USING btree (family_id, id)`
- `auth_sessions_id_user_id_key`: `CREATE UNIQUE INDEX auth_sessions_id_user_id_key ON public.auth_sessions USING btree (id, user_id)`
- `auth_sessions_pkey`: `CREATE UNIQUE INDEX auth_sessions_pkey ON public.auth_sessions USING btree (id)`
- `auth_sessions_refresh_hash_key`: `CREATE UNIQUE INDEX auth_sessions_refresh_hash_key ON public.auth_sessions USING btree (refresh_hash)`
- `auth_sessions_user_id_created_at_id_idx`: `CREATE INDEX auth_sessions_user_id_created_at_id_idx ON public.auth_sessions USING btree (user_id, created_at, id)`
- `auth_sessions_user_id_device_hash_created_at_idx`: `CREATE INDEX auth_sessions_user_id_device_hash_created_at_idx ON public.auth_sessions USING btree (user_id, device_hash, created_at)`

## batch_attachments

| Column             | PostgreSQL type             | Nullable | Default           |
| ------------------ | --------------------------- | -------- | ----------------- |
| id                 | uuid                        | No       | —                 |
| batch_id           | uuid                        | No       | —                 |
| name               | character varying(120)      | No       | —                 |
| content_type       | character varying(100)      | No       | —                 |
| bytes              | integer                     | No       | —                 |
| content_ciphertext | bytea                       | No       | —                 |
| created_by_id      | uuid                        | No       | —                 |
| created_at         | timestamp(3) with time zone | No       | CURRENT_TIMESTAMP |

Relations and constraints:

- `batch_attachments_batch_id_fkey`: `FOREIGN KEY (batch_id) REFERENCES batches(id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `batch_attachments_bytes_check`: `CHECK (bytes >= 1 AND bytes <= 5242880)`
- `batch_attachments_created_by_id_fkey`: `FOREIGN KEY (created_by_id) REFERENCES users(id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `batch_attachments_pkey`: `PRIMARY KEY (id)`

Indexes (including those backing primary/unique keys):

- `batch_attachments_batch_idx`: `CREATE INDEX batch_attachments_batch_idx ON public.batch_attachments USING btree (batch_id, created_at, id)`
- `batch_attachments_created_by_idx`: `CREATE INDEX batch_attachments_created_by_idx ON public.batch_attachments USING btree (created_by_id)`
- `batch_attachments_pkey`: `CREATE UNIQUE INDEX batch_attachments_pkey ON public.batch_attachments USING btree (id)`

## batch_categories

| Column      | PostgreSQL type | Nullable | Default |
| ----------- | --------------- | -------- | ------- |
| batch_id    | uuid            | No       | —       |
| category_id | uuid            | No       | —       |

Relations and constraints:

- `batch_categories_batch_id_fkey`: `FOREIGN KEY (batch_id) REFERENCES batches(id) ON UPDATE RESTRICT ON DELETE CASCADE`
- `batch_categories_category_id_fkey`: `FOREIGN KEY (category_id) REFERENCES categories(id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `batch_categories_pkey`: `PRIMARY KEY (batch_id, category_id)`

Indexes (including those backing primary/unique keys):

- `batch_categories_category_idx`: `CREATE INDEX batch_categories_category_idx ON public.batch_categories USING btree (category_id)`
- `batch_categories_pkey`: `CREATE UNIQUE INDEX batch_categories_pkey ON public.batch_categories USING btree (batch_id, category_id)`

## batch_recalc_queue

| Column     | PostgreSQL type             | Nullable | Default                                        |
| ---------- | --------------------------- | -------- | ---------------------------------------------- |
| id         | bigint                      | No       | nextval('batch_recalc_queue_id_seq'::regclass) |
| batch_id   | uuid                        | No       | —                                              |
| created_at | timestamp(3) with time zone | No       | CURRENT_TIMESTAMP                              |

Relations and constraints:

- `batch_recalc_queue_batch_id_fkey`: `FOREIGN KEY (batch_id) REFERENCES batches(id) ON UPDATE RESTRICT ON DELETE CASCADE`
- `batch_recalc_queue_pkey`: `PRIMARY KEY (id)`

Indexes (including those backing primary/unique keys):

- `batch_recalc_queue_batch_idx`: `CREATE INDEX batch_recalc_queue_batch_idx ON public.batch_recalc_queue USING btree (batch_id, id)`
- `batch_recalc_queue_pkey`: `CREATE UNIQUE INDEX batch_recalc_queue_pkey ON public.batch_recalc_queue USING btree (id)`

## batch_stats

| Column           | PostgreSQL type             | Nullable | Default           |
| ---------------- | --------------------------- | -------- | ----------------- |
| batch_id         | uuid                        | No       | —                 |
| lots_count       | integer                     | No       | 0                 |
| lots_sold        | integer                     | No       | 0                 |
| lots_written_off | integer                     | No       | 0                 |
| lots_stuck       | integer                     | No       | 0                 |
| money_back_kobo  | bigint                      | No       | 0                 |
| unsold_cost_kobo | bigint                      | No       | 0                 |
| oldest_unsold_at | timestamp(3) with time zone | Yes      | —                 |
| last_sold_at     | timestamp(3) with time zone | Yes      | —                 |
| break_even_on    | date                        | Yes      | —                 |
| updated_at       | timestamp(3) with time zone | No       | CURRENT_TIMESTAMP |

Relations and constraints:

- `batch_stats_batch_id_fkey`: `FOREIGN KEY (batch_id) REFERENCES batches(id) ON UPDATE RESTRICT ON DELETE CASCADE`
- `batch_stats_money_back_kobo_check`: `CHECK (money_back_kobo >= 0)`
- `batch_stats_pkey`: `PRIMARY KEY (batch_id)`
- `batch_stats_unsold_cost_kobo_check`: `CHECK (unsold_cost_kobo >= 0)`

Indexes (including those backing primary/unique keys):

- `batch_stats_pkey`: `CREATE UNIQUE INDEX batch_stats_pkey ON public.batch_stats USING btree (batch_id)`

## batches

| Column              | PostgreSQL type             | Nullable | Default                       |
| ------------------- | --------------------------- | -------- | ----------------------------- |
| id                  | uuid                        | No       | gen_random_uuid()             |
| code                | character varying(12)       | No       | next_batch_code()             |
| name                | character varying(80)       | No       | —                             |
| supplier_id         | uuid                        | No       | —                             |
| supplier_ref        | character varying(80)       | Yes      | —                             |
| bought_on           | date                        | No       | —                             |
| location_id         | uuid                        | No       | —                             |
| status              | character varying(12)       | No       | 'arriving'::character varying |
| expected_on         | date                        | Yes      | —                             |
| received_on         | date                        | Yes      | —                             |
| items_expected      | integer                     | No       | —                             |
| items_received      | integer                     | Yes      | —                             |
| cost_supplier_kobo  | bigint                      | No       | 0                             |
| cost_transport_kobo | bigint                      | No       | 0                             |
| cost_customs_kobo   | bigint                      | No       | 0                             |
| cost_other_kobo     | bigint                      | No       | 0                             |
| cost_share_method   | character varying(8)        | No       | 'retail'::character varying   |
| paid_from           | character varying(12)       | Yes      | —                             |
| notes               | character varying(1000)     | Yes      | —                             |
| auto_close          | boolean                     | No       | true                          |
| closed_at           | timestamp(3) with time zone | Yes      | —                             |
| closed_reason       | character varying(200)      | Yes      | —                             |
| created_by_id       | uuid                        | Yes      | —                             |
| created_at          | timestamp(3) with time zone | No       | CURRENT_TIMESTAMP             |
| updated_at          | timestamp(3) with time zone | No       | CURRENT_TIMESTAMP             |
| deleted_at          | timestamp(3) with time zone | Yes      | —                             |
| delete_reason       | character varying(200)      | Yes      | —                             |
| deleted_by_id       | uuid                        | Yes      | —                             |
| stock_linked_at     | timestamp(3) with time zone | Yes      | —                             |

Relations and constraints:

- `batches_closed_state`: `CHECK ((status::text = 'closed'::text) = (closed_at IS NOT NULL))`
- `batches_cost_customs_kobo_check`: `CHECK (cost_customs_kobo >= 0)`
- `batches_cost_other_kobo_check`: `CHECK (cost_other_kobo >= 0)`
- `batches_cost_positive`: `CHECK ((cost_supplier_kobo + cost_transport_kobo + cost_customs_kobo + cost_other_kobo) >= 1 AND (cost_supplier_kobo + cost_transport_kobo + cost_customs_kobo + cost_other_kobo) <= '9007199254740991'::bigint)`
- `batches_cost_share_method_check`: `CHECK (cost_share_method::text = ANY (ARRAY['retail'::character varying, 'equal'::character varying]::text[]))`
- `batches_cost_supplier_kobo_check`: `CHECK (cost_supplier_kobo >= 0)`
- `batches_cost_transport_kobo_check`: `CHECK (cost_transport_kobo >= 0)`
- `batches_created_by_id_fkey`: `FOREIGN KEY (created_by_id) REFERENCES users(id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `batches_deleted_by_id_fkey`: `FOREIGN KEY (deleted_by_id) REFERENCES users(id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `batches_deletion_state`: `CHECK (deleted_at IS NULL AND deleted_by_id IS NULL AND delete_reason IS NULL OR deleted_at IS NOT NULL AND deleted_by_id IS NOT NULL AND length(TRIM(BOTH FROM delete_reason)) >= 3 AND status::text = 'arriving'::text AND received_on IS NULL AND items_received IS NULL AND stock_linked_at IS NULL)`
- `batches_items_expected_check`: `CHECK (items_expected >= 1 AND items_expected <= 100000)`
- `batches_items_received_check`: `CHECK (items_received >= 1 AND items_received <= 100000)`
- `batches_location_id_fkey`: `FOREIGN KEY (location_id) REFERENCES locations(id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `batches_paid_from_check`: `CHECK (paid_from::text = ANY (ARRAY['business'::character varying, 'personal'::character varying]::text[]))`
- `batches_pkey`: `PRIMARY KEY (id)`
- `batches_received_state`: `CHECK (status::text = 'arriving'::text OR received_on IS NOT NULL)`
- `batches_status_check`: `CHECK (status::text = ANY (ARRAY['arriving'::character varying, 'received'::character varying, 'selling'::character varying, 'closed'::character varying]::text[]))`
- `batches_supplier_id_fkey`: `FOREIGN KEY (supplier_id) REFERENCES suppliers(id) ON UPDATE RESTRICT ON DELETE RESTRICT`

Indexes (including those backing primary/unique keys):

- `batches_cleanup_idx`: `CREATE INDEX batches_cleanup_idx ON public.batches USING btree (deleted_at, id) WHERE (deleted_at IS NOT NULL)`
- `batches_code_key`: `CREATE UNIQUE INDEX batches_code_key ON public.batches USING btree (code)`
- `batches_created_by_idx`: `CREATE INDEX batches_created_by_idx ON public.batches USING btree (created_by_id)`
- `batches_created_idx`: `CREATE INDEX batches_created_idx ON public.batches USING btree (created_at, id)`
- `batches_deleted_list_idx`: `CREATE INDEX batches_deleted_list_idx ON public.batches USING btree (deleted_at, status, created_at, id)`
- `batches_list_idx`: `CREATE INDEX batches_list_idx ON public.batches USING btree (status, created_at, id)`
- `batches_location_idx`: `CREATE INDEX batches_location_idx ON public.batches USING btree (location_id, status, created_at, id)`
- `batches_pkey`: `CREATE UNIQUE INDEX batches_pkey ON public.batches USING btree (id)`
- `batches_supplier_active_idx`: `CREATE INDEX batches_supplier_active_idx ON public.batches USING btree (supplier_id, created_at, id) WHERE (deleted_at IS NULL)`
- `batches_supplier_idx`: `CREATE INDEX batches_supplier_idx ON public.batches USING btree (supplier_id, created_at, id)`

## bid_acceptances

| Column      | PostgreSQL type             | Nullable | Default |
| ----------- | --------------------------- | -------- | ------- |
| id          | uuid                        | No       | —       |
| namespace   | character varying(160)      | No       | —       |
| stream_id   | character varying(80)       | No       | —       |
| fingerprint | character varying(64)       | No       | —       |
| result      | jsonb                       | No       | —       |
| created_at  | timestamp(3) with time zone | No       | —       |

Relations and constraints:

- `bid_acceptances_fingerprint_check`: `CHECK (fingerprint::text ~ '^[a-f0-9]{64}$'::text)`
- `bid_acceptances_id_fkey`: `FOREIGN KEY (id) REFERENCES bid_funding_intents(id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `bid_acceptances_namespace_fkey`: `FOREIGN KEY (namespace) REFERENCES bid_engine_runtime(namespace) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `bid_acceptances_namespace_stream_id_key`: `UNIQUE (namespace, stream_id)`
- `bid_acceptances_pkey`: `PRIMARY KEY (id)`
- `bid_acceptances_result_check`: `CHECK (jsonb_typeof(result) = 'object'::text)`
- `bid_acceptances_stream_id_check`: `CHECK (stream_id::text ~ '^[0-9]{1,20}-[0-9]{1,20}$'::text)`

Indexes (including those backing primary/unique keys):

- `bid_acceptances_analytics_time_idx`: `CREATE INDEX bid_acceptances_analytics_time_idx ON public.bid_acceptances USING btree (created_at, id)`
- `bid_acceptances_namespace_stream_id_key`: `CREATE UNIQUE INDEX bid_acceptances_namespace_stream_id_key ON public.bid_acceptances USING btree (namespace, stream_id)`
- `bid_acceptances_pkey`: `CREATE UNIQUE INDEX bid_acceptances_pkey ON public.bid_acceptances USING btree (id)`

## bid_cancellation_approvals

| Column              | PostgreSQL type             | Nullable | Default                      |
| ------------------- | --------------------------- | -------- | ---------------------------- |
| id                  | uuid                        | No       | gen_random_uuid()            |
| conversation_id     | uuid                        | No       | —                            |
| lot_id              | uuid                        | No       | —                            |
| buyer_id            | uuid                        | No       | —                            |
| staff_id            | uuid                        | No       | —                            |
| request_key         | uuid                        | No       | —                            |
| request_hash        | character varying(64)       | No       | —                            |
| namespace           | character varying(160)      | No       | —                            |
| expected_stream_id  | character varying(80)       | No       | —                            |
| expected_fee_kobo   | bigint                      | No       | —                            |
| fee_kobo            | bigint                      | No       | 0                            |
| price_kobo          | bigint                      | No       | 0                            |
| premium_bps         | integer                     | No       | 0                            |
| is_leader           | boolean                     | No       | false                        |
| status              | character varying(16)       | No       | 'pending'::character varying |
| reason_ciphertext   | bytea                       | No       | —                            |
| snapshot_ciphertext | bytea                       | Yes      | —                            |
| notice_cursor       | uuid                        | Yes      | —                            |
| notices_complete    | boolean                     | No       | false                        |
| created_at          | timestamp(3) with time zone | No       | now()                        |
| updated_at          | timestamp(3) with time zone | No       | now()                        |

Relations and constraints:

- `bid_cancellation_approvals_buyer_id_fkey`: `FOREIGN KEY (buyer_id) REFERENCES users(id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `bid_cancellation_approvals_conversation_id_fkey`: `FOREIGN KEY (conversation_id) REFERENCES support_conversations(id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `bid_cancellation_approvals_expected_fee_kobo_check`: `CHECK (expected_fee_kobo >= 0 AND expected_fee_kobo <= '9007199254740991'::bigint)`
- `bid_cancellation_approvals_fee_kobo_check`: `CHECK (fee_kobo >= 0 AND fee_kobo <= '9007199254740991'::bigint)`
- `bid_cancellation_approvals_lot_id_fkey`: `FOREIGN KEY (lot_id) REFERENCES lots(id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `bid_cancellation_approvals_pkey`: `PRIMARY KEY (id)`
- `bid_cancellation_approvals_premium_bps_check`: `CHECK (premium_bps >= 0 AND premium_bps <= 10000)`
- `bid_cancellation_approvals_price_kobo_check`: `CHECK (price_kobo >= 0 AND price_kobo <= '9007199254740991'::bigint)`
- `bid_cancellation_approvals_staff_id_fkey`: `FOREIGN KEY (staff_id) REFERENCES users(id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `bid_cancellation_approvals_staff_id_request_key_key`: `UNIQUE (staff_id, request_key)`
- `bid_cancellation_approvals_status_check`: `CHECK (status::text = ANY (ARRAY['pending'::character varying, 'committed'::character varying, 'completed'::character varying, 'failed'::character varying]::text[]))`

Indexes (including those backing primary/unique keys):

- `bid_cancellation_approvals_pkey`: `CREATE UNIQUE INDEX bid_cancellation_approvals_pkey ON public.bid_cancellation_approvals USING btree (id)`
- `bid_cancellation_approvals_staff_id_request_key_key`: `CREATE UNIQUE INDEX bid_cancellation_approvals_staff_id_request_key_key ON public.bid_cancellation_approvals USING btree (staff_id, request_key)`
- `bid_cancellation_buyer_idx`: `CREATE INDEX bid_cancellation_buyer_idx ON public.bid_cancellation_approvals USING btree (lot_id, buyer_id, status)`
- `bid_cancellation_buyer_time_idx`: `CREATE INDEX bid_cancellation_buyer_time_idx ON public.bid_cancellation_approvals USING btree (buyer_id, created_at)`
- `bid_cancellation_completed_scan_idx`: `CREATE INDEX bid_cancellation_completed_scan_idx ON public.bid_cancellation_approvals USING btree (updated_at, id) WHERE ((status)::text = 'completed'::text)`
- `bid_cancellation_conversation_idx`: `CREATE INDEX bid_cancellation_conversation_idx ON public.bid_cancellation_approvals USING btree (conversation_id, status)`
- `bid_cancellation_maintenance_idx`: `CREATE INDEX bid_cancellation_maintenance_idx ON public.bid_cancellation_approvals USING btree (status, updated_at, id)`
- `bid_cancellation_one_active_conversation`: `CREATE UNIQUE INDEX bid_cancellation_one_active_conversation ON public.bid_cancellation_approvals USING btree (conversation_id) WHERE ((status)::text <> 'failed'::text)`

## bid_engine_runtime

| Column       | PostgreSQL type             | Nullable | Default |
| ------------ | --------------------------- | -------- | ------- |
| namespace    | character varying(160)      | No       | —       |
| redis_run_id | character varying(64)       | No       | —       |
| created_at   | timestamp(3) with time zone | No       | now()   |

Relations and constraints:

- `bid_engine_runtime_pkey`: `PRIMARY KEY (namespace)`

Indexes (including those backing primary/unique keys):

- `bid_engine_runtime_pkey`: `CREATE UNIQUE INDEX bid_engine_runtime_pkey ON public.bid_engine_runtime USING btree (namespace)`

## bid_funding_intents

| Column        | PostgreSQL type             | Nullable | Default                        |
| ------------- | --------------------------- | -------- | ------------------------------ |
| id            | uuid                        | No       | —                              |
| user_id       | uuid                        | No       | —                              |
| session_id    | uuid                        | No       | —                              |
| wallet_id     | uuid                        | No       | —                              |
| lot_id        | uuid                        | No       | —                              |
| hold_id       | uuid                        | Yes      | —                              |
| group_id      | uuid                        | No       | —                              |
| request_key   | uuid                        | No       | —                              |
| request_hash  | character varying(64)       | No       | —                              |
| binding       | character varying(64)       | No       | —                              |
| namespace     | character varying(160)      | No       | —                              |
| max_kobo      | bigint                      | No       | —                              |
| total_kobo    | bigint                      | No       | —                              |
| reserved_kobo | bigint                      | No       | —                              |
| base_max_kobo | bigint                      | Yes      | —                              |
| fee_version   | character varying(40)       | No       | —                              |
| expires_at    | timestamp(3) with time zone | No       | —                              |
| status        | character varying(16)       | No       | 'pending'::character varying   |
| created_at    | timestamp(3) with time zone | No       | now()                          |
| bid_mode      | character varying(16)       | No       | 'automatic'::character varying |
| is_pre_bid    | boolean                     | No       | false                          |
| bid_round     | integer                     | No       | 0                              |

Relations and constraints:

- `bid_funding_intents_bid_round_check`: `CHECK (bid_round >= 0)`
- `bid_funding_intents_check`: `CHECK (reserved_kobo >= 0 AND reserved_kobo <= total_kobo)`
- `bid_funding_intents_check1`: `CHECK (base_max_kobo >= 0 AND base_max_kobo < max_kobo)`
- `bid_funding_intents_check2`: `CHECK (reserved_kobo = 0 AND hold_id IS NULL OR reserved_kobo > 0 AND hold_id IS NOT NULL)`
- `bid_funding_intents_fee_version_fkey`: `FOREIGN KEY (fee_version) REFERENCES auction_fee_policies(version) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `bid_funding_intents_hold_id_key`: `UNIQUE (hold_id)`
- `bid_funding_intents_hold_id_wallet_id_fkey`: `FOREIGN KEY (hold_id, wallet_id) REFERENCES wallet_holds(id, wallet_id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `bid_funding_intents_hold_id_wallet_id_key`: `UNIQUE (hold_id, wallet_id)`
- `bid_funding_intents_lot_id_fkey`: `FOREIGN KEY (lot_id) REFERENCES lots(id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `bid_funding_intents_max_kobo_check`: `CHECK (max_kobo > 0 AND max_kobo <= '9007199254740991'::bigint)`
- `bid_funding_intents_namespace_fkey`: `FOREIGN KEY (namespace) REFERENCES bid_engine_runtime(namespace) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `bid_funding_intents_pkey`: `PRIMARY KEY (id)`
- `bid_funding_intents_session_id_fkey`: `FOREIGN KEY (session_id) REFERENCES auth_sessions(id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `bid_funding_intents_status_check`: `CHECK (status::text = ANY (ARRAY['pending'::character varying, 'retained'::character varying, 'released'::character varying]::text[]))`
- `bid_funding_intents_total_kobo_check`: `CHECK (total_kobo > 0 AND total_kobo <= '9007199254740991'::bigint)`
- `bid_funding_intents_user_id_fkey`: `FOREIGN KEY (user_id) REFERENCES users(id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `bid_funding_intents_user_id_request_key_key`: `UNIQUE (user_id, request_key)`
- `bid_funding_intents_wallet_id_fkey`: `FOREIGN KEY (wallet_id) REFERENCES wallets(id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `bid_funding_mode_allowed`: `CHECK (bid_mode::text = ANY (ARRAY['direct'::character varying, 'automatic'::character varying]::text[]))`
- `bid_intents_owned_session_fk`: `FOREIGN KEY (session_id, user_id) REFERENCES auth_sessions(id, user_id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `bid_intents_owned_wallet_fk`: `FOREIGN KEY (wallet_id, user_id) REFERENCES wallets(id, user_id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `pre_bid_funding_shape`: `CHECK (NOT is_pre_bid OR id = request_key AND bid_mode::text = 'automatic'::text AND base_max_kobo IS NULL AND reserved_kobo = total_kobo AND hold_id IS NOT NULL)`

Indexes (including those backing primary/unique keys):

- `bid_funding_group_idx`: `CREATE INDEX bid_funding_group_idx ON public.bid_funding_intents USING btree (group_id, status, id)`
- `bid_funding_intents_hold_id_key`: `CREATE UNIQUE INDEX bid_funding_intents_hold_id_key ON public.bid_funding_intents USING btree (hold_id)`
- `bid_funding_intents_hold_id_wallet_id_key`: `CREATE UNIQUE INDEX bid_funding_intents_hold_id_wallet_id_key ON public.bid_funding_intents USING btree (hold_id, wallet_id)`
- `bid_funding_intents_pkey`: `CREATE UNIQUE INDEX bid_funding_intents_pkey ON public.bid_funding_intents USING btree (id)`
- `bid_funding_intents_user_id_request_key_key`: `CREATE UNIQUE INDEX bid_funding_intents_user_id_request_key_key ON public.bid_funding_intents USING btree (user_id, request_key)`
- `bid_funding_lot_idx`: `CREATE INDEX bid_funding_lot_idx ON public.bid_funding_intents USING btree (lot_id, created_at, id)`
- `bid_funding_pending_idx`: `CREATE INDEX bid_funding_pending_idx ON public.bid_funding_intents USING btree (namespace, status, expires_at, id)`
- `bid_funding_poll_idx`: `CREATE INDEX bid_funding_poll_idx ON public.bid_funding_intents USING btree (namespace, id) WHERE ((status)::text <> 'released'::text)`
- `bid_funding_session_idx`: `CREATE INDEX bid_funding_session_idx ON public.bid_funding_intents USING btree (session_id, status, id)`
- `bid_funding_user_created_idx`: `CREATE INDEX bid_funding_user_created_idx ON public.bid_funding_intents USING btree (user_id, created_at, id)`
- `bid_funding_wallet_idx`: `CREATE INDEX bid_funding_wallet_idx ON public.bid_funding_intents USING btree (wallet_id, id)`

## bids

| Column          | PostgreSQL type             | Nullable | Default           |
| --------------- | --------------------------- | -------- | ----------------- |
| id              | uuid                        | No       | gen_random_uuid() |
| lot_id          | uuid                        | No       | —                 |
| user_id         | uuid                        | No       | —                 |
| amount_kobo     | bigint                      | No       | —                 |
| max_kobo        | bigint                      | No       | —                 |
| is_proxy        | boolean                     | No       | false             |
| idempotency_key | character varying(160)      | No       | —                 |
| stream_id       | character varying(80)       | Yes      | —                 |
| created_at      | timestamp(3) with time zone | No       | CURRENT_TIMESTAMP |
| acceptance_id   | uuid                        | Yes      | —                 |
| role            | character varying(16)       | Yes      | —                 |

Relations and constraints:

- `bids_acceptance_id_fkey`: `FOREIGN KEY (acceptance_id) REFERENCES bid_acceptances(id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `bids_acceptance_id_role_key`: `UNIQUE (acceptance_id, role)`
- `bids_acceptance_role`: `CHECK (acceptance_id IS NULL AND role IS NULL OR acceptance_id IS NOT NULL AND role IS NOT NULL AND (role::text = ANY (ARRAY['request'::character varying, 'counter'::character varying]::text[])))`
- `bids_amount_kobo_safe`: `CHECK (amount_kobo >= 0 AND amount_kobo <= '9007199254740991'::bigint)`
- `bids_lot_id_fkey`: `FOREIGN KEY (lot_id) REFERENCES lots(id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `bids_max_kobo_safe`: `CHECK (max_kobo >= 0 AND max_kobo <= '9007199254740991'::bigint)`
- `bids_pkey`: `PRIMARY KEY (id)`
- `bids_user_id_fkey`: `FOREIGN KEY (user_id) REFERENCES users(id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `bids_valid_max`: `CHECK (amount_kobo > 0 AND max_kobo >= amount_kobo)`

Indexes (including those backing primary/unique keys):

- `bids_acceptance_id_role_key`: `CREATE UNIQUE INDEX bids_acceptance_id_role_key ON public.bids USING btree (acceptance_id, role)`
- `bids_created_scan_idx`: `CREATE INDEX bids_created_scan_idx ON public.bids USING btree (created_at, id)`
- `bids_idempotency_key_key`: `CREATE UNIQUE INDEX bids_idempotency_key_key ON public.bids USING btree (idempotency_key)`
- `bids_lot_id_amount_kobo_idx`: `CREATE INDEX bids_lot_id_amount_kobo_idx ON public.bids USING btree (lot_id, amount_kobo DESC)`
- `bids_lot_id_created_at_id_idx`: `CREATE INDEX bids_lot_id_created_at_id_idx ON public.bids USING btree (lot_id, created_at, id)`
- `bids_lot_user_created_idx`: `CREATE INDEX bids_lot_user_created_idx ON public.bids USING btree (lot_id, user_id, created_at)`
- `bids_pkey`: `CREATE UNIQUE INDEX bids_pkey ON public.bids USING btree (id)`
- `bids_stream_id_key`: `CREATE UNIQUE INDEX bids_stream_id_key ON public.bids USING btree (stream_id)`
- `bids_user_id_created_at_id_idx`: `CREATE INDEX bids_user_id_created_at_id_idx ON public.bids USING btree (user_id, created_at, id)`
- `bids_user_lot_history_idx`: `CREATE INDEX bids_user_lot_history_idx ON public.bids USING btree (user_id, lot_id, created_at, id)`

## bins

| Column           | PostgreSQL type             | Nullable | Default           |
| ---------------- | --------------------------- | -------- | ----------------- |
| id               | uuid                        | No       | gen_random_uuid() |
| location_id      | uuid                        | No       | —                 |
| code             | character varying(20)       | No       | —                 |
| note             | character varying(120)      | Yes      | —                 |
| capacity         | integer                     | Yes      | —                 |
| accepts_new_lots | boolean                     | No       | true              |
| deleted_at       | timestamp(3) with time zone | Yes      | —                 |
| created_at       | timestamp(3) with time zone | No       | now()             |
| updated_at       | timestamp(3) with time zone | No       | now()             |

Relations and constraints:

- `bins_capacity_check`: `CHECK (capacity >= 1)`
- `bins_code_check`: `CHECK (code::text ~ '^[A-Z0-9]+(-[A-Z0-9]+)*$'::text)`
- `bins_location_id_fkey`: `FOREIGN KEY (location_id) REFERENCES locations(id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `bins_pkey`: `PRIMARY KEY (id)`

Indexes (including those backing primary/unique keys):

- `bins_deleted_idx`: `CREATE INDEX bins_deleted_idx ON public.bins USING btree (deleted_at, id) WHERE (deleted_at IS NOT NULL)`
- `bins_location_code_key`: `CREATE UNIQUE INDEX bins_location_code_key ON public.bins USING btree (location_id, code) WHERE (deleted_at IS NULL)`
- `bins_location_order_idx`: `CREATE INDEX bins_location_order_idx ON public.bins USING btree (location_id, code, id) WHERE (deleted_at IS NULL)`
- `bins_pkey`: `CREATE UNIQUE INDEX bins_pkey ON public.bins USING btree (id)`

## brand_categories

| Column      | PostgreSQL type | Nullable | Default |
| ----------- | --------------- | -------- | ------- |
| brand_id    | uuid            | No       | —       |
| category_id | uuid            | No       | —       |

Relations and constraints:

- `brand_categories_brand_id_fkey`: `FOREIGN KEY (brand_id) REFERENCES brands(id) ON UPDATE RESTRICT ON DELETE CASCADE`
- `brand_categories_category_id_fkey`: `FOREIGN KEY (category_id) REFERENCES categories(id) ON UPDATE RESTRICT ON DELETE CASCADE`
- `brand_categories_pkey`: `PRIMARY KEY (brand_id, category_id)`

Indexes (including those backing primary/unique keys):

- `brand_categories_category_idx`: `CREATE INDEX brand_categories_category_idx ON public.brand_categories USING btree (category_id)`
- `brand_categories_pkey`: `CREATE UNIQUE INDEX brand_categories_pkey ON public.brand_categories USING btree (brand_id, category_id)`

## brands

| Column     | PostgreSQL type             | Nullable | Default           |
| ---------- | --------------------------- | -------- | ----------------- |
| id         | uuid                        | No       | gen_random_uuid() |
| name       | character varying(80)       | No       | —                 |
| created_at | timestamp(3) with time zone | No       | now()             |
| updated_at | timestamp(3) with time zone | No       | now()             |
| deleted_at | timestamp(3) with time zone | Yes      | —                 |

Relations and constraints:

- `brands_pkey`: `PRIMARY KEY (id)`

Indexes (including those backing primary/unique keys):

- `brands_deleted_idx`: `CREATE INDEX brands_deleted_idx ON public.brands USING btree (deleted_at, id) WHERE (deleted_at IS NOT NULL)`
- `brands_name_key`: `CREATE UNIQUE INDEX brands_name_key ON public.brands USING btree (lower((name)::text))`
- `brands_order_idx`: `CREATE INDEX brands_order_idx ON public.brands USING btree (name, id)`
- `brands_pkey`: `CREATE UNIQUE INDEX brands_pkey ON public.brands USING btree (id)`

## buyer_authenticators

| Column            | PostgreSQL type             | Nullable | Default |
| ----------------- | --------------------------- | -------- | ------- |
| user_id           | uuid                        | No       | —       |
| secret_ciphertext | bytea                       | No       | —       |
| last_counter      | bigint                      | Yes      | —       |
| enabled_at        | timestamp(3) with time zone | No       | now()   |

Relations and constraints:

- `buyer_authenticators_last_counter_check`: `CHECK (last_counter >= 0)`
- `buyer_authenticators_pkey`: `PRIMARY KEY (user_id)`
- `buyer_authenticators_user_id_fkey`: `FOREIGN KEY (user_id) REFERENCES users(id) ON UPDATE RESTRICT ON DELETE RESTRICT`

Indexes (including those backing primary/unique keys):

- `buyer_authenticators_pkey`: `CREATE UNIQUE INDEX buyer_authenticators_pkey ON public.buyer_authenticators USING btree (user_id)`

## buyer_notes

| Column          | PostgreSQL type             | Nullable | Default           |
| --------------- | --------------------------- | -------- | ----------------- |
| id              | uuid                        | No       | gen_random_uuid() |
| user_id         | uuid                        | No       | —                 |
| author_id       | uuid                        | No       | —                 |
| body_ciphertext | bytea                       | No       | —                 |
| mentions        | uuid[]                      | No       | '{}'::uuid[]      |
| idempotency_key | uuid                        | No       | —                 |
| created_at      | timestamp(3) with time zone | No       | now()             |

Relations and constraints:

- `buyer_notes_author_id_fkey`: `FOREIGN KEY (author_id) REFERENCES users(id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `buyer_notes_idempotency_key_key`: `UNIQUE (idempotency_key)`
- `buyer_notes_mentions_check`: `CHECK (cardinality(mentions) <= 10)`
- `buyer_notes_pkey`: `PRIMARY KEY (id)`
- `buyer_notes_user_id_fkey`: `FOREIGN KEY (user_id) REFERENCES users(id) ON UPDATE RESTRICT ON DELETE RESTRICT`

Indexes (including those backing primary/unique keys):

- `buyer_notes_author_idx`: `CREATE INDEX buyer_notes_author_idx ON public.buyer_notes USING btree (author_id)`
- `buyer_notes_idempotency_key_key`: `CREATE UNIQUE INDEX buyer_notes_idempotency_key_key ON public.buyer_notes USING btree (idempotency_key)`
- `buyer_notes_pkey`: `CREATE UNIQUE INDEX buyer_notes_pkey ON public.buyer_notes USING btree (id)`
- `buyer_notes_user_idx`: `CREATE INDEX buyer_notes_user_idx ON public.buyer_notes USING btree (user_id, created_at DESC, id DESC)`

## buyer_saved_searches

| Column         | PostgreSQL type             | Nullable | Default           |
| -------------- | --------------------------- | -------- | ----------------- |
| id             | uuid                        | No       | gen_random_uuid() |
| user_id        | uuid                        | No       | —                 |
| query          | text                        | No       | —                 |
| category_id    | uuid                        | Yes      | —                 |
| location_id    | uuid                        | Yes      | —                 |
| max_price_kobo | bigint                      | Yes      | —                 |
| filter_key     | text                        | No       | —                 |
| created_at     | timestamp(3) with time zone | No       | now()             |
| instant_email  | boolean                     | No       | false             |

Relations and constraints:

- `buyer_saved_searches_category_id_fkey`: `FOREIGN KEY (category_id) REFERENCES categories(id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `buyer_saved_searches_filter_key_check`: `CHECK (char_length(filter_key) >= 1 AND char_length(filter_key) <= 260)`
- `buyer_saved_searches_location_id_fkey`: `FOREIGN KEY (location_id) REFERENCES locations(id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `buyer_saved_searches_max_price_kobo_check`: `CHECK (max_price_kobo >= 1 AND max_price_kobo <= '9007199254740991'::bigint)`
- `buyer_saved_searches_pkey`: `PRIMARY KEY (id)`
- `buyer_saved_searches_query_check`: `CHECK (char_length(query) >= 1 AND char_length(query) <= 120)`
- `buyer_saved_searches_user_id_filter_key_key`: `UNIQUE (user_id, filter_key)`
- `buyer_saved_searches_user_id_fkey`: `FOREIGN KEY (user_id) REFERENCES users(id) ON UPDATE RESTRICT ON DELETE RESTRICT`

Indexes (including those backing primary/unique keys):

- `buyer_saved_searches_category_idx`: `CREATE INDEX buyer_saved_searches_category_idx ON public.buyer_saved_searches USING btree (category_id) WHERE (category_id IS NOT NULL)`
- `buyer_saved_searches_location_idx`: `CREATE INDEX buyer_saved_searches_location_idx ON public.buyer_saved_searches USING btree (location_id) WHERE (location_id IS NOT NULL)`
- `buyer_saved_searches_owner_idx`: `CREATE INDEX buyer_saved_searches_owner_idx ON public.buyer_saved_searches USING btree (user_id, created_at DESC, id)`
- `buyer_saved_searches_pkey`: `CREATE UNIQUE INDEX buyer_saved_searches_pkey ON public.buyer_saved_searches USING btree (id)`
- `buyer_saved_searches_user_id_filter_key_key`: `CREATE UNIQUE INDEX buyer_saved_searches_user_id_filter_key_key ON public.buyer_saved_searches USING btree (user_id, filter_key)`

## buyer_search_history

| Column      | PostgreSQL type             | Nullable | Default |
| ----------- | --------------------------- | -------- | ------- |
| user_id     | uuid                        | No       | —       |
| query_key   | text                        | No       | —       |
| query       | text                        | No       | —       |
| searched_at | timestamp(3) with time zone | No       | now()   |

Relations and constraints:

- `buyer_search_history_pkey`: `PRIMARY KEY (user_id, query_key)`
- `buyer_search_history_query_check`: `CHECK (char_length(query) >= 1 AND char_length(query) <= 120)`
- `buyer_search_history_query_key_check`: `CHECK (char_length(query_key) >= 1 AND char_length(query_key) <= 120)`
- `buyer_search_history_user_id_fkey`: `FOREIGN KEY (user_id) REFERENCES users(id) ON UPDATE RESTRICT ON DELETE RESTRICT`

Indexes (including those backing primary/unique keys):

- `buyer_search_history_pkey`: `CREATE UNIQUE INDEX buyer_search_history_pkey ON public.buyer_search_history USING btree (user_id, query_key)`
- `buyer_search_history_recent_idx`: `CREATE INDEX buyer_search_history_recent_idx ON public.buyer_search_history USING btree (user_id, searched_at DESC, query_key)`

## buyer_settings

| Column                    | PostgreSQL type             | Nullable | Default           |
| ------------------------- | --------------------------- | -------- | ----------------- |
| id                        | smallint                    | No       | —                 |
| reseller_wins             | integer                     | No       | 10                |
| sessions_scanned_to       | timestamp(3) with time zone | No       | CURRENT_TIMESTAMP |
| full_refresh_on           | date                        | Yes      | —                 |
| updated_at                | timestamp(3) with time zone | No       | CURRENT_TIMESTAMP |
| updated_by_id             | uuid                        | Yes      | —                 |
| group_email_approval_over | integer                     | No       | 500               |

Relations and constraints:

- `buyer_settings_group_email_approval_check`: `CHECK (group_email_approval_over >= 1 AND group_email_approval_over <= 1000000)`
- `buyer_settings_id_check`: `CHECK (id = 1)`
- `buyer_settings_pkey`: `PRIMARY KEY (id)`
- `buyer_settings_reseller_wins_check`: `CHECK (reseller_wins >= 1 AND reseller_wins <= 1000)`
- `buyer_settings_updated_by_id_fkey`: `FOREIGN KEY (updated_by_id) REFERENCES users(id) ON UPDATE RESTRICT ON DELETE RESTRICT`

Indexes (including those backing primary/unique keys):

- `buyer_settings_pkey`: `CREATE UNIQUE INDEX buyer_settings_pkey ON public.buyer_settings USING btree (id)`

## buyer_sign_in_guards

| Column          | PostgreSQL type             | Nullable | Default               |
| --------------- | --------------------------- | -------- | --------------------- |
| email_hash      | character varying(64)       | No       | —                     |
| device_hash     | character varying(64)       | No       | ''::character varying |
| failed_attempts | integer                     | No       | 0                     |
| lock_level      | integer                     | No       | 0                     |
| locked_until    | timestamp(3) with time zone | Yes      | —                     |
| last_failed_at  | timestamp(3) with time zone | No       | —                     |

Relations and constraints:

- `buyer_sign_in_guards_failed_attempts_range`: `CHECK (failed_attempts >= 0 AND failed_attempts <= 5)`
- `buyer_sign_in_guards_lock_level_range`: `CHECK (lock_level >= 0 AND lock_level <= 3)`
- `buyer_sign_in_guards_pkey`: `PRIMARY KEY (email_hash, device_hash)`

Indexes (including those backing primary/unique keys):

- `buyer_sign_in_guards_last_failed_at_idx`: `CREATE INDEX buyer_sign_in_guards_last_failed_at_idx ON public.buyer_sign_in_guards USING btree (last_failed_at)`
- `buyer_sign_in_guards_pkey`: `CREATE UNIQUE INDEX buyer_sign_in_guards_pkey ON public.buyer_sign_in_guards USING btree (email_hash, device_hash)`

## buyer_stats

| Column            | PostgreSQL type             | Nullable | Default                  |
| ----------------- | --------------------------- | -------- | ------------------------ |
| user_id           | uuid                        | No       | —                        |
| lots_won          | integer                     | No       | 0                        |
| lots_bid_on       | integer                     | No       | 0                        |
| total_spent_kobo  | bigint                      | No       | 0                        |
| hammer_total_kobo | bigint                      | No       | 0                        |
| wins_30d          | integer                     | No       | 0                        |
| first_win_at      | timestamp(3) with time zone | Yes      | —                        |
| last_win_at       | timestamp(3) with time zone | Yes      | —                        |
| pickups_due       | integer                     | No       | 0                        |
| pickups_on_time   | integer                     | No       | 0                        |
| active_strikes    | smallint                    | No       | 0                        |
| open_flags        | integer                     | No       | 0                        |
| last_bid_at       | timestamp(3) with time zone | Yes      | —                        |
| last_active_at    | timestamp(3) with time zone | No       | —                        |
| usual_location_id | uuid                        | Yes      | —                        |
| segment           | character varying(10)       | No       | 'new'::character varying |
| updated_at        | timestamp(3) with time zone | No       | CURRENT_TIMESTAMP        |

Relations and constraints:

- `buyer_stats_active_strikes_check`: `CHECK (active_strikes >= 0)`
- `buyer_stats_hammer_total_kobo_check`: `CHECK (hammer_total_kobo >= 0 AND hammer_total_kobo <= '9007199254740991'::bigint)`
- `buyer_stats_lots_bid_on_check`: `CHECK (lots_bid_on >= 0)`
- `buyer_stats_lots_won_check`: `CHECK (lots_won >= 0)`
- `buyer_stats_open_flags_check`: `CHECK (open_flags >= 0)`
- `buyer_stats_pickups_due_check`: `CHECK (pickups_due >= 0)`
- `buyer_stats_pickups_on_time_check`: `CHECK (pickups_on_time >= 0)`
- `buyer_stats_pkey`: `PRIMARY KEY (user_id)`
- `buyer_stats_segment_check`: `CHECK (segment::text = ANY (ARRAY['reseller'::character varying, 'regular'::character varying, 'new'::character varying]::text[]))`
- `buyer_stats_total_spent_kobo_check`: `CHECK (total_spent_kobo >= 0 AND total_spent_kobo <= '9007199254740991'::bigint)`
- `buyer_stats_user_id_fkey`: `FOREIGN KEY (user_id) REFERENCES users(id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `buyer_stats_usual_location_id_fkey`: `FOREIGN KEY (usual_location_id) REFERENCES locations(id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `buyer_stats_wins_30d_check`: `CHECK (wins_30d >= 0)`

Indexes (including those backing primary/unique keys):

- `buyer_stats_active_idx`: `CREATE INDEX buyer_stats_active_idx ON public.buyer_stats USING btree (last_active_at DESC, user_id DESC)`
- `buyer_stats_bidder_idx`: `CREATE INDEX buyer_stats_bidder_idx ON public.buyer_stats USING btree (last_bid_at DESC, user_id DESC) WHERE (last_bid_at IS NOT NULL)`
- `buyer_stats_flagged_idx`: `CREATE INDEX buyer_stats_flagged_idx ON public.buyer_stats USING btree (total_spent_kobo DESC, user_id DESC) WHERE (open_flags > 0)`
- `buyer_stats_location_idx`: `CREATE INDEX buyer_stats_location_idx ON public.buyer_stats USING btree (usual_location_id, total_spent_kobo DESC, user_id DESC)`
- `buyer_stats_pkey`: `CREATE UNIQUE INDEX buyer_stats_pkey ON public.buyer_stats USING btree (user_id)`
- `buyer_stats_segment_spent_idx`: `CREATE INDEX buyer_stats_segment_spent_idx ON public.buyer_stats USING btree (segment, total_spent_kobo DESC, user_id DESC)`
- `buyer_stats_spent_idx`: `CREATE INDEX buyer_stats_spent_idx ON public.buyer_stats USING btree (total_spent_kobo DESC, user_id DESC)`
- `buyer_stats_strikes_idx`: `CREATE INDEX buyer_stats_strikes_idx ON public.buyer_stats USING btree (active_strikes, total_spent_kobo DESC, user_id DESC)`
- `buyer_stats_won_idx`: `CREATE INDEX buyer_stats_won_idx ON public.buyer_stats USING btree (lots_won DESC, user_id DESC)`

## buyer_stats_dirty

| Column    | PostgreSQL type             | Nullable | Default           |
| --------- | --------------------------- | -------- | ----------------- |
| user_id   | uuid                        | No       | —                 |
| marked_at | timestamp(3) with time zone | No       | CURRENT_TIMESTAMP |

Relations and constraints:

- `buyer_stats_dirty_pkey`: `PRIMARY KEY (user_id)`

Indexes (including those backing primary/unique keys):

- `buyer_stats_dirty_marked_idx`: `CREATE INDEX buyer_stats_dirty_marked_idx ON public.buyer_stats_dirty USING btree (marked_at, user_id)`
- `buyer_stats_dirty_pkey`: `CREATE UNIQUE INDEX buyer_stats_dirty_pkey ON public.buyer_stats_dirty USING btree (user_id)`

## categories

| Column                   | PostgreSQL type             | Nullable | Default                  |
| ------------------------ | --------------------------- | -------- | ------------------------ |
| id                       | uuid                        | No       | gen_random_uuid()        |
| name                     | character varying(100)      | No       | —                        |
| slug                     | character varying(120)      | No       | —                        |
| parent_id                | uuid                        | Yes      | —                        |
| archived_at              | timestamp(3) with time zone | Yes      | —                        |
| created_at               | timestamp(3) with time zone | No       | CURRENT_TIMESTAMP        |
| updated_at               | timestamp(3) with time zone | No       | CURRENT_TIMESTAMP        |
| icon                     | character varying(32)       | No       | 'tag'::character varying |
| description              | character varying(240)      | Yes      | —                        |
| sort_order               | integer                     | No       | 0                        |
| default_run_time_minutes | integer                     | Yes      | —                        |
| min_start_price_kobo     | bigint                      | Yes      | —                        |
| min_photos               | integer                     | Yes      | —                        |
| is_visible               | boolean                     | No       | true                     |
| fields_inherited         | boolean                     | No       | true                     |
| conditions_inherited     | boolean                     | No       | true                     |

Relations and constraints:

- `categories_default_run_time_minutes_check`: `CHECK (default_run_time_minutes = ANY (ARRAY[360, 720, 1440, 2880, 4320]))`
- `categories_min_photos_check`: `CHECK (min_photos >= 0 AND min_photos <= 20)`
- `categories_min_start_price_kobo_check`: `CHECK (min_start_price_kobo >= 0)`
- `categories_not_own_parent`: `CHECK (parent_id IS DISTINCT FROM id)`
- `categories_parent_id_fkey`: `FOREIGN KEY (parent_id) REFERENCES categories(id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `categories_pkey`: `PRIMARY KEY (id)`

Indexes (including those backing primary/unique keys):

- `categories_archive_id_idx`: `CREATE INDEX categories_archive_id_idx ON public.categories USING btree (archived_at, id)`
- `categories_deleted_idx`: `CREATE INDEX categories_deleted_idx ON public.categories USING btree (archived_at, id) WHERE (archived_at IS NOT NULL)`
- `categories_parent_id_id_idx`: `CREATE INDEX categories_parent_id_id_idx ON public.categories USING btree (parent_id, id)`
- `categories_pkey`: `CREATE UNIQUE INDEX categories_pkey ON public.categories USING btree (id)`
- `categories_sibling_name_key`: `CREATE UNIQUE INDEX categories_sibling_name_key ON public.categories USING btree (COALESCE(parent_id, '00000000-0000-0000-0000-000000000000'::uuid), lower((name)::text))`
- `categories_slug_key`: `CREATE UNIQUE INDEX categories_slug_key ON public.categories USING btree (slug)`
- `categories_tree_order_idx`: `CREATE INDEX categories_tree_order_idx ON public.categories USING btree (parent_id, sort_order, id)`

## category_conditions

| Column       | PostgreSQL type | Nullable | Default |
| ------------ | --------------- | -------- | ------- |
| category_id  | uuid            | No       | —       |
| condition_id | uuid            | No       | —       |

Relations and constraints:

- `category_conditions_category_id_fkey`: `FOREIGN KEY (category_id) REFERENCES categories(id) ON UPDATE RESTRICT ON DELETE CASCADE`
- `category_conditions_condition_id_fkey`: `FOREIGN KEY (condition_id) REFERENCES conditions(id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `category_conditions_pkey`: `PRIMARY KEY (category_id, condition_id)`

Indexes (including those backing primary/unique keys):

- `category_conditions_pkey`: `CREATE UNIQUE INDEX category_conditions_pkey ON public.category_conditions USING btree (category_id, condition_id)`

## category_fields

| Column         | PostgreSQL type             | Nullable | Default           |
| -------------- | --------------------------- | -------- | ----------------- |
| id             | uuid                        | No       | gen_random_uuid() |
| category_id    | uuid                        | No       | —                 |
| name           | character varying(60)       | No       | —                 |
| key            | character varying(60)       | No       | —                 |
| type           | character varying(12)       | No       | —                 |
| options        | text[]                      | No       | '{}'::text[]      |
| help_text      | character varying(160)      | Yes      | —                 |
| required       | boolean                     | No       | false             |
| show_to_buyers | boolean                     | No       | true              |
| sort_order     | integer                     | No       | 0                 |
| created_at     | timestamp(3) with time zone | No       | now()             |

Relations and constraints:

- `category_fields_category_id_fkey`: `FOREIGN KEY (category_id) REFERENCES categories(id) ON UPDATE RESTRICT ON DELETE CASCADE`
- `category_fields_category_id_key_key`: `UNIQUE (category_id, key)`
- `category_fields_key_check`: `CHECK (key::text ~ '^[a-z0-9]+(_[a-z0-9]+)*$'::text)`
- `category_fields_pkey`: `PRIMARY KEY (id)`
- `category_fields_type_check`: `CHECK (type::text = ANY (ARRAY['text'::character varying, 'list'::character varying, 'number'::character varying, 'boolean'::character varying]::text[]))`

Indexes (including those backing primary/unique keys):

- `category_fields_category_id_key_key`: `CREATE UNIQUE INDEX category_fields_category_id_key_key ON public.category_fields USING btree (category_id, key)`
- `category_fields_order_idx`: `CREATE INDEX category_fields_order_idx ON public.category_fields USING btree (category_id, sort_order, id)`
- `category_fields_pkey`: `CREATE UNIQUE INDEX category_fields_pkey ON public.category_fields USING btree (id)`

## closing_cursors

| Column    | PostgreSQL type        | Nullable | Default                  |
| --------- | ---------------------- | -------- | ------------------------ |
| namespace | character varying(160) | No       | —                        |
| stream_id | character varying(80)  | No       | '0-0'::character varying |

Relations and constraints:

- `closing_cursors_namespace_fkey`: `FOREIGN KEY (namespace) REFERENCES bid_engine_runtime(namespace) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `closing_cursors_pkey`: `PRIMARY KEY (namespace)`

Indexes (including those backing primary/unique keys):

- `closing_cursors_pkey`: `CREATE UNIQUE INDEX closing_cursors_pkey ON public.closing_cursors USING btree (namespace)`

## company_details

| Column     | PostgreSQL type             | Nullable | Default           |
| ---------- | --------------------------- | -------- | ----------------- |
| id         | smallint                    | No       | —                 |
| details    | jsonb                       | No       | '{}'::jsonb       |
| revision   | integer                     | No       | 1                 |
| updated_at | timestamp(3) with time zone | No       | CURRENT_TIMESTAMP |

Relations and constraints:

- `company_details_id_check`: `CHECK (id = 1)`
- `company_details_pkey`: `PRIMARY KEY (id)`
- `company_details_revision_check`: `CHECK (revision > 0)`

Indexes (including those backing primary/unique keys):

- `company_details_pkey`: `CREATE UNIQUE INDEX company_details_pkey ON public.company_details USING btree (id)`

## conditions

| Column     | PostgreSQL type             | Nullable | Default           |
| ---------- | --------------------------- | -------- | ----------------- |
| id         | uuid                        | No       | gen_random_uuid() |
| key        | character varying(24)       | No       | —                 |
| label      | character varying(40)       | No       | —                 |
| meaning    | character varying(200)      | No       | —                 |
| colour     | character varying(12)       | No       | —                 |
| sort_order | integer                     | No       | 0                 |
| active     | boolean                     | No       | true              |
| updated_at | timestamp(3) with time zone | No       | now()             |

Relations and constraints:

- `conditions_colour_check`: `CHECK (colour::text = ANY (ARRAY['green'::character varying, 'mint'::character varying, 'indigo'::character varying, 'blue'::character varying, 'amber'::character varying, 'red'::character varying, 'grey'::character varying]::text[]))`
- `conditions_key_check`: `CHECK (key::text = ANY (ARRAY['new'::character varying, 'like_new'::character varying, 'open_box'::character varying, 'damaged'::character varying, 'untested'::character varying]::text[]))`
- `conditions_key_key`: `UNIQUE (key)`
- `conditions_pkey`: `PRIMARY KEY (id)`

Indexes (including those backing primary/unique keys):

- `conditions_key_key`: `CREATE UNIQUE INDEX conditions_key_key ON public.conditions USING btree (key)`
- `conditions_label_key`: `CREATE UNIQUE INDEX conditions_label_key ON public.conditions USING btree (lower((label)::text))`
- `conditions_pkey`: `CREATE UNIQUE INDEX conditions_pkey ON public.conditions USING btree (id)`

## contact_messages

| Column             | PostgreSQL type             | Nullable | Default                      |
| ------------------ | --------------------------- | -------- | ---------------------------- |
| id                 | uuid                        | No       | gen_random_uuid()            |
| reference          | character varying(12)       | No       | —                            |
| request_key        | uuid                        | No       | —                            |
| request_hash       | character varying(64)       | No       | —                            |
| payload_ciphertext | bytea                       | No       | —                            |
| status             | character varying(16)       | No       | 'pending'::character varying |
| attempts           | integer                     | No       | 0                            |
| inbox_sent_at      | timestamp(3) with time zone | Yes      | —                            |
| ack_sent_at        | timestamp(3) with time zone | Yes      | —                            |
| created_at         | timestamp(3) with time zone | No       | CURRENT_TIMESTAMP            |

Relations and constraints:

- `contact_messages_pkey`: `PRIMARY KEY (id)`
- `contact_messages_reference_check`: `CHECK (reference::text ~ '^CS-[0-9]{6}$'::text)`
- `contact_messages_status_check`: `CHECK (status::text = ANY (ARRAY['pending'::character varying, 'sent'::character varying, 'failed'::character varying]::text[]))`

Indexes (including those backing primary/unique keys):

- `contact_messages_pkey`: `CREATE UNIQUE INDEX contact_messages_pkey ON public.contact_messages USING btree (id)`
- `contact_messages_reference_key`: `CREATE UNIQUE INDEX contact_messages_reference_key ON public.contact_messages USING btree (reference)`
- `contact_messages_request_key_key`: `CREATE UNIQUE INDEX contact_messages_request_key_key ON public.contact_messages USING btree (request_key)`
- `contact_messages_status_created_at_id_idx`: `CREATE INDEX contact_messages_status_created_at_id_idx ON public.contact_messages USING btree (status, created_at, id)`

## email_campaign_recipients

| Column      | PostgreSQL type | Nullable | Default |
| ----------- | --------------- | -------- | ------- |
| campaign_id | uuid            | No       | —       |
| user_id     | uuid            | No       | —       |
| email_id    | uuid            | Yes      | —       |

Relations and constraints:

- `email_campaign_recipients_campaign_id_fkey`: `FOREIGN KEY (campaign_id) REFERENCES email_campaigns(id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `email_campaign_recipients_email_id_fkey`: `FOREIGN KEY (email_id) REFERENCES emails(id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `email_campaign_recipients_pkey`: `PRIMARY KEY (campaign_id, user_id)`
- `email_campaign_recipients_user_id_fkey`: `FOREIGN KEY (user_id) REFERENCES users(id) ON UPDATE RESTRICT ON DELETE RESTRICT`

Indexes (including those backing primary/unique keys):

- `email_campaign_recipients_pending_idx`: `CREATE INDEX email_campaign_recipients_pending_idx ON public.email_campaign_recipients USING btree (campaign_id, user_id) WHERE (email_id IS NULL)`
- `email_campaign_recipients_pkey`: `CREATE UNIQUE INDEX email_campaign_recipients_pkey ON public.email_campaign_recipients USING btree (campaign_id, user_id)`

## email_campaigns

| Column          | PostgreSQL type             | Nullable | Default                    |
| --------------- | --------------------------- | -------- | -------------------------- |
| id              | uuid                        | No       | gen_random_uuid()          |
| kind            | character varying(8)        | No       | —                          |
| subject         | character varying(150)      | No       | —                          |
| message         | text                        | No       | —                          |
| lot_ids         | uuid[]                      | No       | '{}'::uuid[]               |
| button_label    | character varying(40)       | Yes      | —                          |
| button_url      | text                        | Yes      | —                          |
| filters         | jsonb                       | No       | —                          |
| saved_group_id  | uuid                        | Yes      | —                          |
| status          | character varying(20)       | No       | 'draft'::character varying |
| scheduled_for   | timestamp(3) with time zone | Yes      | —                          |
| recipient_count | integer                     | Yes      | —                          |
| excluded        | jsonb                       | Yes      | —                          |
| created_by_id   | uuid                        | No       | —                          |
| submitted_at    | timestamp(3) with time zone | Yes      | —                          |
| approved_by_id  | uuid                        | Yes      | —                          |
| approved_at     | timestamp(3) with time zone | Yes      | —                          |
| approval_note   | text                        | Yes      | —                          |
| cancelled_by_id | uuid                        | Yes      | —                          |
| started_at      | timestamp(3) with time zone | Yes      | —                          |
| finished_at     | timestamp(3) with time zone | Yes      | —                          |
| revision        | integer                     | No       | 1                          |
| idempotency_key | uuid                        | No       | —                          |
| created_at      | timestamp(3) with time zone | No       | now()                      |
| updated_at      | timestamp(3) with time zone | No       | now()                      |

Relations and constraints:

- `email_campaigns_approved_by_id_fkey`: `FOREIGN KEY (approved_by_id) REFERENCES users(id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `email_campaigns_button_check`: `CHECK ((button_label IS NULL) = (button_url IS NULL))`
- `email_campaigns_cancelled_by_id_fkey`: `FOREIGN KEY (cancelled_by_id) REFERENCES users(id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `email_campaigns_created_by_id_fkey`: `FOREIGN KEY (created_by_id) REFERENCES users(id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `email_campaigns_idempotency_key_key`: `UNIQUE (idempotency_key)`
- `email_campaigns_kind_check`: `CHECK (kind::text = ANY (ARRAY['service'::character varying, 'news'::character varying]::text[]))`
- `email_campaigns_lots_check`: `CHECK (cardinality(lot_ids) <= 6)`
- `email_campaigns_message_check`: `CHECK (char_length(message) >= 1 AND char_length(message) <= 5000)`
- `email_campaigns_pkey`: `PRIMARY KEY (id)`
- `email_campaigns_revision_check`: `CHECK (revision > 0)`
- `email_campaigns_saved_group_id_fkey`: `FOREIGN KEY (saved_group_id) REFERENCES saved_groups(id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `email_campaigns_status_check`: `CHECK (status::text = ANY (ARRAY['draft'::character varying, 'waiting_approval'::character varying, 'scheduled'::character varying, 'sending'::character varying, 'sent'::character varying, 'cancelled'::character varying, 'rejected'::character varying]::text[]))`

Indexes (including those backing primary/unique keys):

- `email_campaigns_due_idx`: `CREATE INDEX email_campaigns_due_idx ON public.email_campaigns USING btree (scheduled_for, id) WHERE ((status)::text = ANY ((ARRAY['scheduled'::character varying, 'sending'::character varying])::text[]))`
- `email_campaigns_idempotency_key_key`: `CREATE UNIQUE INDEX email_campaigns_idempotency_key_key ON public.email_campaigns USING btree (idempotency_key)`
- `email_campaigns_pkey`: `CREATE UNIQUE INDEX email_campaigns_pkey ON public.email_campaigns USING btree (id)`
- `email_campaigns_recent_idx`: `CREATE INDEX email_campaigns_recent_idx ON public.email_campaigns USING btree (created_at DESC, id DESC)`

## email_templates

| Column        | PostgreSQL type             | Nullable | Default                      |
| ------------- | --------------------------- | -------- | ---------------------------- |
| id            | uuid                        | No       | gen_random_uuid()            |
| name          | character varying(60)       | No       | —                            |
| kind          | character varying(8)        | No       | 'service'::character varying |
| subject       | character varying(150)      | No       | —                            |
| body          | text                        | No       | —                            |
| position      | integer                     | No       | 0                            |
| revision      | integer                     | No       | 1                            |
| archived_at   | timestamp(3) with time zone | Yes      | —                            |
| created_at    | timestamp(3) with time zone | No       | now()                        |
| updated_at    | timestamp(3) with time zone | No       | now()                        |
| updated_by_id | uuid                        | Yes      | —                            |
| for_groups    | boolean                     | No       | false                        |

Relations and constraints:

- `email_templates_body_check`: `CHECK (char_length(body) >= 1 AND char_length(body) <= 5000)`
- `email_templates_kind_check`: `CHECK (kind::text = ANY (ARRAY['service'::character varying, 'news'::character varying]::text[]))`
- `email_templates_pkey`: `PRIMARY KEY (id)`
- `email_templates_revision_check`: `CHECK (revision > 0)`
- `email_templates_updated_by_id_fkey`: `FOREIGN KEY (updated_by_id) REFERENCES users(id) ON UPDATE RESTRICT ON DELETE RESTRICT`

Indexes (including those backing primary/unique keys):

- `email_templates_active_name_idx`: `CREATE UNIQUE INDEX email_templates_active_name_idx ON public.email_templates USING btree (for_groups, lower((name)::text)) WHERE (archived_at IS NULL)`
- `email_templates_list_idx`: `CREATE INDEX email_templates_list_idx ON public.email_templates USING btree (kind, archived_at, "position", id)`
- `email_templates_pkey`: `CREATE UNIQUE INDEX email_templates_pkey ON public.email_templates USING btree (id)`

## emails

| Column               | PostgreSQL type             | Nullable | Default                     |
| -------------------- | --------------------------- | -------- | --------------------------- |
| id                   | uuid                        | No       | gen_random_uuid()           |
| user_id              | uuid                        | Yes      | —                           |
| recipient_ciphertext | bytea                       | No       | —                           |
| recipient_hash       | character varying(64)       | No       | —                           |
| kind                 | character varying(8)        | No       | —                           |
| template_key         | character varying(80)       | Yes      | —                           |
| notification_id      | uuid                        | Yes      | —                           |
| campaign_id          | uuid                        | Yes      | —                           |
| sent_by_id           | uuid                        | Yes      | —                           |
| is_test              | boolean                     | No       | false                       |
| subject_ciphertext   | bytea                       | No       | —                           |
| content_ciphertext   | bytea                       | No       | —                           |
| status               | character varying(12)       | No       | 'queued'::character varying |
| suppressed_reason    | character varying(24)       | Yes      | —                           |
| attempts             | integer                     | No       | 0                           |
| next_attempt_at      | timestamp(3) with time zone | No       | CURRENT_TIMESTAMP           |
| lease_until          | timestamp(3) with time zone | Yes      | —                           |
| idempotency_key      | character varying(160)      | No       | —                           |
| provider_message_id  | character varying(255)      | Yes      | —                           |
| created_at           | timestamp(3) with time zone | No       | CURRENT_TIMESTAMP           |
| sent_at              | timestamp(3) with time zone | Yes      | —                           |
| delivered_at         | timestamp(3) with time zone | Yes      | —                           |
| opened_at            | timestamp(3) with time zone | Yes      | —                           |
| clicked_at           | timestamp(3) with time zone | Yes      | —                           |
| bounced_at           | timestamp(3) with time zone | Yes      | —                           |
| complained_at        | timestamp(3) with time zone | Yes      | —                           |

Relations and constraints:

- `emails_attempts_check`: `CHECK (attempts >= 0 AND attempts <= 50)`
- `emails_check`: `CHECK ((status::text = 'suppressed'::text) = (suppressed_reason IS NOT NULL))`
- `emails_idempotency_key_key`: `UNIQUE (idempotency_key)`
- `emails_kind_check`: `CHECK (kind::text = ANY (ARRAY['service'::character varying, 'news'::character varying]::text[]))`
- `emails_notification_id_fkey`: `FOREIGN KEY (notification_id) REFERENCES notifications(id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `emails_notification_id_key`: `UNIQUE (notification_id)`
- `emails_pkey`: `PRIMARY KEY (id)`
- `emails_provider_message_id_key`: `UNIQUE (provider_message_id)`
- `emails_sent_by_id_fkey`: `FOREIGN KEY (sent_by_id) REFERENCES users(id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `emails_status_check`: `CHECK (status::text = ANY (ARRAY['queued'::character varying, 'sending'::character varying, 'sent'::character varying, 'delivered'::character varying, 'opened'::character varying, 'clicked'::character varying, 'bounced'::character varying, 'complained'::character varying, 'failed'::character varying, 'suppressed'::character varying, 'cancelled'::character varying]::text[]))`
- `emails_suppressed_reason_check`: `CHECK (suppressed_reason::text = ANY (ARRAY['not_reachable'::character varying, 'no_news'::character varying, 'suspended'::character varying, 'reserved'::character varying]::text[]))`
- `emails_user_id_fkey`: `FOREIGN KEY (user_id) REFERENCES users(id) ON UPDATE RESTRICT ON DELETE RESTRICT`

Indexes (including those backing primary/unique keys):

- `emails_campaign_idx`: `CREATE INDEX emails_campaign_idx ON public.emails USING btree (campaign_id, id)`
- `emails_campaign_status_idx`: `CREATE INDEX emails_campaign_status_idx ON public.emails USING btree (campaign_id, status) WHERE (campaign_id IS NOT NULL)`
- `emails_idempotency_key_key`: `CREATE UNIQUE INDEX emails_idempotency_key_key ON public.emails USING btree (idempotency_key)`
- `emails_notification_id_key`: `CREATE UNIQUE INDEX emails_notification_id_key ON public.emails USING btree (notification_id)`
- `emails_pending_idx`: `CREATE INDEX emails_pending_idx ON public.emails USING btree (next_attempt_at, id) WHERE ((status)::text = ANY ((ARRAY['queued'::character varying, 'sending'::character varying])::text[]))`
- `emails_pkey`: `CREATE UNIQUE INDEX emails_pkey ON public.emails USING btree (id)`
- `emails_provider_message_id_key`: `CREATE UNIQUE INDEX emails_provider_message_id_key ON public.emails USING btree (provider_message_id)`
- `emails_sender_rate_idx`: `CREATE INDEX emails_sender_rate_idx ON public.emails USING btree (sent_by_id, user_id, created_at) WHERE (sent_by_id IS NOT NULL)`
- `emails_user_idx`: `CREATE INDEX emails_user_idx ON public.emails USING btree (user_id, created_at DESC, id)`

## expense_budgets

| Column        | PostgreSQL type             | Nullable | Default |
| ------------- | --------------------------- | -------- | ------- |
| category_id   | uuid                        | No       | —       |
| month         | date                        | No       | —       |
| amount_kobo   | bigint                      | No       | —       |
| updated_by_id | uuid                        | No       | —       |
| updated_at    | timestamp(3) with time zone | No       | now()   |

Relations and constraints:

- `expense_budgets_amount_kobo_check`: `CHECK (amount_kobo >= 0 AND amount_kobo <= '100000000000'::bigint)`
- `expense_budgets_category_id_fkey`: `FOREIGN KEY (category_id) REFERENCES expense_categories(id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `expense_budgets_month_check`: `CHECK (EXTRACT(day FROM month) = 1::numeric)`
- `expense_budgets_pkey`: `PRIMARY KEY (category_id, month)`
- `expense_budgets_updated_by_id_fkey`: `FOREIGN KEY (updated_by_id) REFERENCES users(id) ON UPDATE RESTRICT ON DELETE RESTRICT`

Indexes (including those backing primary/unique keys):

- `expense_budgets_month_idx`: `CREATE INDEX expense_budgets_month_idx ON public.expense_budgets USING btree (month)`
- `expense_budgets_pkey`: `CREATE UNIQUE INDEX expense_budgets_pkey ON public.expense_budgets USING btree (category_id, month)`
- `expense_budgets_updated_by_idx`: `CREATE INDEX expense_budgets_updated_by_idx ON public.expense_budgets USING btree (updated_by_id)`

## expense_categories

| Column     | PostgreSQL type             | Nullable | Default           |
| ---------- | --------------------------- | -------- | ----------------- |
| id         | uuid                        | No       | gen_random_uuid() |
| name       | character varying(60)       | No       | —                 |
| active     | boolean                     | No       | true              |
| sort_order | integer                     | No       | 0                 |
| revision   | integer                     | No       | 1                 |
| created_at | timestamp(3) with time zone | No       | now()             |
| updated_at | timestamp(3) with time zone | No       | now()             |

Relations and constraints:

- `expense_categories_name_check`: `CHECK (btrim(name::text) <> ''::text)`
- `expense_categories_pkey`: `PRIMARY KEY (id)`
- `expense_categories_revision_check`: `CHECK (revision > 0)`

Indexes (including those backing primary/unique keys):

- `expense_categories_name_key`: `CREATE UNIQUE INDEX expense_categories_name_key ON public.expense_categories USING btree (lower((name)::text))`
- `expense_categories_pkey`: `CREATE UNIQUE INDEX expense_categories_pkey ON public.expense_categories USING btree (id)`

## expense_receipts

| Column             | PostgreSQL type             | Nullable | Default |
| ------------------ | --------------------------- | -------- | ------- |
| expense_id         | uuid                        | No       | —       |
| name               | character varying(120)      | No       | —       |
| content_type       | character varying(100)      | No       | —       |
| bytes              | integer                     | No       | —       |
| content_ciphertext | bytea                       | No       | —       |
| created_at         | timestamp(3) with time zone | No       | now()   |

Relations and constraints:

- `expense_receipts_bytes_check`: `CHECK (bytes > 0 AND bytes <= 5242880)`
- `expense_receipts_content_type_check`: `CHECK (content_type::text = ANY (ARRAY['application/pdf'::character varying, 'image/jpeg'::character varying, 'image/png'::character varying, 'image/webp'::character varying]::text[]))`
- `expense_receipts_expense_id_fkey`: `FOREIGN KEY (expense_id) REFERENCES expenses(id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `expense_receipts_pkey`: `PRIMARY KEY (expense_id)`

Indexes (including those backing primary/unique keys):

- `expense_receipts_pkey`: `CREATE UNIQUE INDEX expense_receipts_pkey ON public.expense_receipts USING btree (expense_id)`

## expense_settings

| Column             | PostgreSQL type             | Nullable | Default |
| ------------------ | --------------------------- | -------- | ------- |
| id                 | smallint                    | No       | —       |
| approval_over_kobo | bigint                      | No       | 5000000 |
| receipt_over_kobo  | bigint                      | No       | 1000000 |
| revision           | integer                     | No       | 1       |
| updated_at         | timestamp(3) with time zone | No       | now()   |
| updated_by_id      | uuid                        | Yes      | —       |

Relations and constraints:

- `expense_settings_approval_over_kobo_check`: `CHECK (approval_over_kobo >= 0 AND approval_over_kobo <= '100000000000'::bigint)`
- `expense_settings_id_check`: `CHECK (id = 1)`
- `expense_settings_pkey`: `PRIMARY KEY (id)`
- `expense_settings_receipt_over_kobo_check`: `CHECK (receipt_over_kobo >= 0 AND receipt_over_kobo <= '100000000000'::bigint)`
- `expense_settings_revision_check`: `CHECK (revision > 0)`
- `expense_settings_updated_by_id_fkey`: `FOREIGN KEY (updated_by_id) REFERENCES users(id) ON UPDATE RESTRICT ON DELETE RESTRICT`

Indexes (including those backing primary/unique keys):

- `expense_settings_pkey`: `CREATE UNIQUE INDEX expense_settings_pkey ON public.expense_settings USING btree (id)`

## expenses

| Column          | PostgreSQL type             | Nullable | Default |
| --------------- | --------------------------- | -------- | ------- |
| id              | uuid                        | No       | —       |
| amount_kobo     | bigint                      | No       | —       |
| expense_date    | date                        | No       | —       |
| category_id     | uuid                        | No       | —       |
| location_id     | uuid                        | Yes      | —       |
| vendor          | character varying(120)      | No       | —       |
| description     | character varying(300)      | No       | —       |
| paid_from       | character varying(20)       | No       | —       |
| status          | character varying(10)       | No       | —       |
| needed_approval | boolean                     | No       | —       |
| recorded_by_id  | uuid                        | No       | —       |
| decided_by_id   | uuid                        | Yes      | —       |
| decided_at      | timestamp(3) with time zone | Yes      | —       |
| decision_note   | character varying(500)      | Yes      | —       |
| voided_by_id    | uuid                        | Yes      | —       |
| voided_at       | timestamp(3) with time zone | Yes      | —       |
| void_reason     | character varying(500)      | Yes      | —       |
| created_at      | timestamp(3) with time zone | No       | now()   |
| updated_at      | timestamp(3) with time zone | No       | now()   |

Relations and constraints:

- `expenses_amount_kobo_check`: `CHECK (amount_kobo > 0 AND amount_kobo <= '100000000000'::bigint)`
- `expenses_category_id_fkey`: `FOREIGN KEY (category_id) REFERENCES expense_categories(id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `expenses_decided_by_id_fkey`: `FOREIGN KEY (decided_by_id) REFERENCES users(id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `expenses_decision`: `CHECK ((decided_by_id IS NULL) = (decided_at IS NULL) AND (status::text <> 'pending'::text OR decided_by_id IS NULL) AND (status::text <> 'rejected'::text OR decided_by_id IS NOT NULL AND decision_note IS NOT NULL) AND (needed_approval OR decided_by_id IS NULL) AND (status::text <> 'recorded'::text OR NOT needed_approval OR decided_by_id IS NOT NULL))`
- `expenses_description_check`: `CHECK (btrim(description::text) <> ''::text)`
- `expenses_location_id_fkey`: `FOREIGN KEY (location_id) REFERENCES locations(id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `expenses_not_own`: `CHECK (decided_by_id IS NULL OR decided_by_id <> recorded_by_id)`
- `expenses_paid_from_check`: `CHECK (paid_from::text = ANY (ARRAY['bank_transfer'::character varying, 'cash'::character varying, 'company_card'::character varying, 'other'::character varying]::text[]))`
- `expenses_pending_needs_approval`: `CHECK (status::text <> 'pending'::text OR needed_approval)`
- `expenses_pkey`: `PRIMARY KEY (id)`
- `expenses_recorded_by_id_fkey`: `FOREIGN KEY (recorded_by_id) REFERENCES users(id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `expenses_status_check`: `CHECK (status::text = ANY (ARRAY['recorded'::character varying, 'pending'::character varying, 'rejected'::character varying, 'voided'::character varying]::text[]))`
- `expenses_vendor_check`: `CHECK (btrim(vendor::text) <> ''::text)`
- `expenses_void`: `CHECK ((status::text = 'voided'::text) = (voided_by_id IS NOT NULL) AND (voided_by_id IS NULL) = (voided_at IS NULL) AND (voided_by_id IS NULL OR void_reason IS NOT NULL))`
- `expenses_voided_by_id_fkey`: `FOREIGN KEY (voided_by_id) REFERENCES users(id) ON UPDATE RESTRICT ON DELETE RESTRICT`

Indexes (including those backing primary/unique keys):

- `expenses_category_date_idx`: `CREATE INDEX expenses_category_date_idx ON public.expenses USING btree (category_id, expense_date)`
- `expenses_date_idx`: `CREATE INDEX expenses_date_idx ON public.expenses USING btree (expense_date DESC, id DESC)`
- `expenses_decided_by_idx`: `CREATE INDEX expenses_decided_by_idx ON public.expenses USING btree (decided_by_id) WHERE (decided_by_id IS NOT NULL)`
- `expenses_location_idx`: `CREATE INDEX expenses_location_idx ON public.expenses USING btree (location_id) WHERE (location_id IS NOT NULL)`
- `expenses_pkey`: `CREATE UNIQUE INDEX expenses_pkey ON public.expenses USING btree (id)`
- `expenses_recorded_by_idx`: `CREATE INDEX expenses_recorded_by_idx ON public.expenses USING btree (recorded_by_id)`
- `expenses_status_idx`: `CREATE INDEX expenses_status_idx ON public.expenses USING btree (status, created_at, id)`
- `expenses_voided_by_idx`: `CREATE INDEX expenses_voided_by_idx ON public.expenses USING btree (voided_by_id) WHERE (voided_by_id IS NOT NULL)`

## finance_monthly

Materialised analytics read model; derived data only. Unique indexes support atomic concurrent refresh. No source records are changed.

| Column            | PostgreSQL type | Nullable | Default |
| ----------------- | --------------- | -------- | ------- |
| month             | date            | Yes      | —       |
| auction_hammer    | bigint          | Yes      | —       |
| fixed_price_sales | bigint          | Yes      | —       |
| premium           | bigint          | Yes      | —       |
| lot_fees          | bigint          | Yes      | —       |
| storage_fees      | bigint          | Yes      | —       |
| fee_refunds       | bigint          | Yes      | —       |
| item_refunds      | bigint          | Yes      | —       |
| stock_cost        | bigint          | Yes      | —       |
| lots_sold         | bigint          | Yes      | —       |
| lots_without_cost | bigint          | Yes      | —       |
| topups            | bigint          | Yes      | —       |
| paid_items        | bigint          | Yes      | —       |
| withdrawn         | bigint          | Yes      | —       |
| wallet_refunds    | bigint          | Yes      | —       |
| cancellation_fees | bigint          | Yes      | —       |

Relations and constraints:

Indexes (including those backing primary/unique keys):

- `finance_monthly_month_idx`: `CREATE UNIQUE INDEX finance_monthly_month_idx ON public.finance_monthly USING btree (month)`

## finance_wallet_float

Materialised analytics read model; derived data only. Unique indexes support atomic concurrent refresh. No source records are changed.

| Column    | PostgreSQL type | Nullable | Default |
| --------- | --------------- | -------- | ------- |
| id        | smallint        | Yes      | —       |
| available | bigint          | Yes      | —       |
| held      | bigint          | Yes      | —       |

Relations and constraints:

Indexes (including those backing primary/unique keys):

- `finance_wallet_float_id_idx`: `CREATE UNIQUE INDEX finance_wallet_float_id_idx ON public.finance_wallet_float USING btree (id)`

## fulfilments

| Column                      | PostgreSQL type             | Nullable | Default                      |
| --------------------------- | --------------------------- | -------- | ---------------------------- |
| id                          | uuid                        | No       | gen_random_uuid()            |
| invoice_id                  | uuid                        | No       | —                            |
| user_id                     | uuid                        | No       | —                            |
| location_id                 | uuid                        | No       | —                            |
| type                        | character varying(24)       | No       | 'pickup'::character varying  |
| status                      | character varying(24)       | No       | 'pending'::character varying |
| slot_at                     | timestamp(3) with time zone | Yes      | —                            |
| qr_token_hash               | character varying(64)       | Yes      | —                            |
| delivery_address_ciphertext | bytea                       | Yes      | —                            |
| courier                     | character varying(80)       | Yes      | —                            |
| tracking_number_ciphertext  | bytea                       | Yes      | —                            |
| collected_at                | timestamp(3) with time zone | Yes      | —                            |
| created_at                  | timestamp(3) with time zone | No       | CURRENT_TIMESTAMP            |
| qr_token_ciphertext         | bytea                       | Yes      | —                            |

Relations and constraints:

- `fulfilments_invoice_id_user_id_fkey`: `FOREIGN KEY (invoice_id, user_id) REFERENCES invoices(id, user_id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `fulfilments_location_id_fkey`: `FOREIGN KEY (location_id) REFERENCES locations(id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `fulfilments_pkey`: `PRIMARY KEY (id)`
- `fulfilments_status_allowed`: `CHECK (status::text = ANY (ARRAY['pending'::character varying, 'booked'::character varying, 'ready'::character varying, 'collected'::character varying, 'in_transit'::character varying, 'delivered'::character varying, 'cancelled'::character varying]::text[]))`
- `fulfilments_type_allowed`: `CHECK (type::text = ANY (ARRAY['pickup'::character varying, 'delivery'::character varying]::text[]))`
- `fulfilments_user_id_fkey`: `FOREIGN KEY (user_id) REFERENCES users(id) ON UPDATE RESTRICT ON DELETE RESTRICT`

Indexes (including those backing primary/unique keys):

- `fulfilments_buyer_pickup_idx`: `CREATE INDEX fulfilments_buyer_pickup_idx ON public.fulfilments USING btree (user_id, type, status, invoice_id)`
- `fulfilments_collection_history_idx`: `CREATE INDEX fulfilments_collection_history_idx ON public.fulfilments USING btree (type, status, collected_at, invoice_id)`
- `fulfilments_invoice_id_key`: `CREATE UNIQUE INDEX fulfilments_invoice_id_key ON public.fulfilments USING btree (invoice_id)`
- `fulfilments_invoice_id_user_id_key`: `CREATE UNIQUE INDEX fulfilments_invoice_id_user_id_key ON public.fulfilments USING btree (invoice_id, user_id)`
- `fulfilments_location_id_slot_at_id_idx`: `CREATE INDEX fulfilments_location_id_slot_at_id_idx ON public.fulfilments USING btree (location_id, slot_at, id)`
- `fulfilments_location_pickup_counts_idx`: `CREATE INDEX fulfilments_location_pickup_counts_idx ON public.fulfilments USING btree (location_id, type, status, collected_at, invoice_id)`
- `fulfilments_pkey`: `CREATE UNIQUE INDEX fulfilments_pkey ON public.fulfilments USING btree (id)`
- `fulfilments_prepare_queue_idx`: `CREATE INDEX fulfilments_prepare_queue_idx ON public.fulfilments USING btree (created_at, id) WHERE (((type)::text = 'pickup'::text) AND (collected_at IS NULL))`
- `fulfilments_qr_token_hash_key`: `CREATE UNIQUE INDEX fulfilments_qr_token_hash_key ON public.fulfilments USING btree (qr_token_hash)`
- `fulfilments_user_id_created_at_id_idx`: `CREATE INDEX fulfilments_user_id_created_at_id_idx ON public.fulfilments USING btree (user_id, created_at, id)`
- `fulfilments_user_open_idx`: `CREATE INDEX fulfilments_user_open_idx ON public.fulfilments USING btree (user_id) WHERE (((type)::text = 'pickup'::text) AND ((status)::text = ANY ((ARRAY['pending'::character varying, 'booked'::character varying, 'ready'::character varying])::text[])))`

## help_articles

| Column        | PostgreSQL type             | Nullable | Default                                                                                                                                                                                                                                                                                                                                         |
| ------------- | --------------------------- | -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| id            | uuid                        | No       | gen_random_uuid()                                                                                                                                                                                                                                                                                                                               |
| slug          | character varying(80)       | No       | —                                                                                                                                                                                                                                                                                                                                               |
| topic         | character varying(24)       | No       | —                                                                                                                                                                                                                                                                                                                                               |
| title         | character varying(120)      | No       | —                                                                                                                                                                                                                                                                                                                                               |
| summary       | character varying(240)      | No       | ''::character varying                                                                                                                                                                                                                                                                                                                           |
| body          | jsonb                       | No       | —                                                                                                                                                                                                                                                                                                                                               |
| keywords      | character varying(240)      | No       | ''::character varying                                                                                                                                                                                                                                                                                                                           |
| sort          | integer                     | No       | 0                                                                                                                                                                                                                                                                                                                                               |
| published     | boolean                     | No       | false                                                                                                                                                                                                                                                                                                                                           |
| version       | integer                     | No       | 0                                                                                                                                                                                                                                                                                                                                               |
| created_by_id | uuid                        | Yes      | —                                                                                                                                                                                                                                                                                                                                               |
| updated_by_id | uuid                        | Yes      | —                                                                                                                                                                                                                                                                                                                                               |
| created_at    | timestamp(3) with time zone | No       | now()                                                                                                                                                                                                                                                                                                                                           |
| updated_at    | timestamp(3) with time zone | No       | now()                                                                                                                                                                                                                                                                                                                                           |
| archived_at   | timestamp(3) with time zone | Yes      | —                                                                                                                                                                                                                                                                                                                                               |
| search        | tsvector                    | Yes      | (((setweight(to_tsvector('english'::regconfig, (title)::text), 'A'::"char") \|\| setweight(to_tsvector('english'::regconfig, (keywords)::text), 'A'::"char")) \|\| setweight(to_tsvector('english'::regconfig, (summary)::text), 'B'::"char")) \|\| setweight(jsonb_to_tsvector('english'::regconfig, body, '["string"]'::jsonb), 'C'::"char")) |

Relations and constraints:

- `help_articles_body_check`: `CHECK (jsonb_typeof(body) = 'array'::text AND jsonb_array_length(body) >= 1 AND jsonb_array_length(body) <= 30)`
- `help_articles_created_by_id_fkey`: `FOREIGN KEY (created_by_id) REFERENCES users(id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `help_articles_pkey`: `PRIMARY KEY (id)`
- `help_articles_slug_check`: `CHECK (slug::text ~ '^[a-z0-9]+(-[a-z0-9]+)*$'::text)`
- `help_articles_slug_key`: `UNIQUE (slug)`
- `help_articles_title_check`: `CHECK (length(btrim(title::text)) >= 3)`
- `help_articles_updated_by_id_fkey`: `FOREIGN KEY (updated_by_id) REFERENCES users(id) ON UPDATE RESTRICT ON DELETE RESTRICT`

Indexes (including those backing primary/unique keys):

- `help_articles_list_idx`: `CREATE INDEX help_articles_list_idx ON public.help_articles USING btree (topic, sort, id) WHERE (archived_at IS NULL)`
- `help_articles_pkey`: `CREATE UNIQUE INDEX help_articles_pkey ON public.help_articles USING btree (id)`
- `help_articles_search_idx`: `CREATE INDEX help_articles_search_idx ON public.help_articles USING gin (search)`
- `help_articles_slug_key`: `CREATE UNIQUE INDEX help_articles_slug_key ON public.help_articles USING btree (slug)`

## idempotency_keys

| Column              | PostgreSQL type             | Nullable | Default                      |
| ------------------- | --------------------------- | -------- | ---------------------------- |
| id                  | uuid                        | No       | gen_random_uuid()            |
| user_id             | uuid                        | Yes      | —                            |
| scope               | character varying(80)       | No       | —                            |
| key                 | character varying(160)      | No       | —                            |
| request_hash        | character varying(64)       | No       | —                            |
| response_ciphertext | bytea                       | Yes      | —                            |
| status              | character varying(24)       | No       | 'pending'::character varying |
| created_at          | timestamp(3) with time zone | No       | CURRENT_TIMESTAMP            |
| expires_at          | timestamp(3) with time zone | Yes      | —                            |

Relations and constraints:

- `idempotency_keys_pkey`: `PRIMARY KEY (id)`
- `idempotency_keys_status_allowed`: `CHECK (status::text = ANY (ARRAY['pending'::character varying, 'completed'::character varying, 'failed'::character varying]::text[]))`
- `idempotency_keys_user_id_fkey`: `FOREIGN KEY (user_id) REFERENCES users(id) ON UPDATE RESTRICT ON DELETE RESTRICT`

Indexes (including those backing primary/unique keys):

- `idempotency_keys_expires_at_id_idx`: `CREATE INDEX idempotency_keys_expires_at_id_idx ON public.idempotency_keys USING btree (expires_at, id)`
- `idempotency_keys_pkey`: `CREATE UNIQUE INDEX idempotency_keys_pkey ON public.idempotency_keys USING btree (id)`
- `idempotency_keys_scope_key_key`: `CREATE UNIQUE INDEX idempotency_keys_scope_key_key ON public.idempotency_keys USING btree (scope, key)`
- `idempotency_keys_user_id_created_at_id_idx`: `CREATE INDEX idempotency_keys_user_id_created_at_id_idx ON public.idempotency_keys USING btree (user_id, created_at, id)`

## image_uploads

| Column       | PostgreSQL type             | Nullable | Default                      |
| ------------ | --------------------------- | -------- | ---------------------------- |
| id           | uuid                        | No       | gen_random_uuid()            |
| lot_id       | uuid                        | No       | —                            |
| actor_id     | uuid                        | No       | —                            |
| request_key  | character varying(80)       | No       | —                            |
| object_key   | character varying(200)      | No       | —                            |
| content_type | character varying(24)       | No       | —                            |
| size_bytes   | integer                     | No       | —                            |
| sha256       | character varying(64)       | No       | —                            |
| sort_order   | integer                     | No       | —                            |
| status       | character varying(16)       | No       | 'pending'::character varying |
| expires_at   | timestamp(3) with time zone | No       | —                            |
| created_at   | timestamp(3) with time zone | No       | now()                        |

Relations and constraints:

- `image_uploads_actor_id_fkey`: `FOREIGN KEY (actor_id) REFERENCES users(id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `image_uploads_lot_id_fkey`: `FOREIGN KEY (lot_id) REFERENCES lots(id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `image_uploads_metadata_check`: `CHECK ((content_type::text = ANY (ARRAY['image/jpeg'::character varying, 'image/png'::character varying, 'image/webp'::character varying]::text[])) AND size_bytes >= 1 AND size_bytes <= 8388608 AND sha256::text ~ '^[a-f0-9]{64}$'::text AND sort_order >= 0 AND sort_order <= 19 AND (status::text = ANY (ARRAY['pending'::character varying, 'ready'::character varying]::text[])) AND expires_at > created_at)`
- `image_uploads_pkey`: `PRIMARY KEY (id)`

Indexes (including those backing primary/unique keys):

- `image_uploads_lot_id_status_expires_at_idx`: `CREATE INDEX image_uploads_lot_id_status_expires_at_idx ON public.image_uploads USING btree (lot_id, status, expires_at)`
- `image_uploads_object_key_key`: `CREATE UNIQUE INDEX image_uploads_object_key_key ON public.image_uploads USING btree (object_key)`
- `image_uploads_pkey`: `CREATE UNIQUE INDEX image_uploads_pkey ON public.image_uploads USING btree (id)`
- `image_uploads_request_key_key`: `CREATE UNIQUE INDEX image_uploads_request_key_key ON public.image_uploads USING btree (request_key)`

## invoice_disputes

| Column          | PostgreSQL type             | Nullable | Default           |
| --------------- | --------------------------- | -------- | ----------------- |
| conversation_id | uuid                        | No       | —                 |
| invoice_id      | uuid                        | No       | —                 |
| opened_by_id    | uuid                        | No       | —                 |
| created_at      | timestamp(3) with time zone | No       | CURRENT_TIMESTAMP |

Relations and constraints:

- `invoice_disputes_conversation_id_fkey`: `FOREIGN KEY (conversation_id) REFERENCES support_conversations(id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `invoice_disputes_invoice_id_fkey`: `FOREIGN KEY (invoice_id) REFERENCES invoices(id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `invoice_disputes_opened_by_id_fkey`: `FOREIGN KEY (opened_by_id) REFERENCES users(id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `invoice_disputes_pkey`: `PRIMARY KEY (conversation_id)`

Indexes (including those backing primary/unique keys):

- `invoice_disputes_created_scan_idx`: `CREATE INDEX invoice_disputes_created_scan_idx ON public.invoice_disputes USING btree (created_at, conversation_id)`
- `invoice_disputes_invoice_idx`: `CREATE INDEX invoice_disputes_invoice_idx ON public.invoice_disputes USING btree (invoice_id, created_at)`
- `invoice_disputes_opened_by_idx`: `CREATE INDEX invoice_disputes_opened_by_idx ON public.invoice_disputes USING btree (opened_by_id)`
- `invoice_disputes_pkey`: `CREATE UNIQUE INDEX invoice_disputes_pkey ON public.invoice_disputes USING btree (conversation_id)`

## invoice_lines

| Column                | PostgreSQL type | Nullable | Default           |
| --------------------- | --------------- | -------- | ----------------- |
| id                    | uuid            | No       | gen_random_uuid() |
| invoice_id            | uuid            | No       | —                 |
| lot_id                | uuid            | No       | —                 |
| hammer_kobo           | bigint          | No       | —                 |
| premium_kobo          | bigint          | No       | —                 |
| lot_fee_kobo          | bigint          | No       | —                 |
| vat_kobo              | bigint          | No       | —                 |
| total_kobo            | bigint          | No       | —                 |
| refunded_kobo         | bigint          | No       | 0                 |
| refunded_hammer_kobo  | bigint          | No       | 0                 |
| refunded_premium_kobo | bigint          | No       | 0                 |

Relations and constraints:

- `invoice_lines_hammer_kobo_safe`: `CHECK (hammer_kobo >= 0 AND hammer_kobo <= '9007199254740991'::bigint)`
- `invoice_lines_invoice_id_fkey`: `FOREIGN KEY (invoice_id) REFERENCES invoices(id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `invoice_lines_lot_fee_kobo_safe`: `CHECK (lot_fee_kobo >= 0 AND lot_fee_kobo <= '9007199254740991'::bigint)`
- `invoice_lines_lot_id_fkey`: `FOREIGN KEY (lot_id) REFERENCES lots(id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `invoice_lines_pkey`: `PRIMARY KEY (id)`
- `invoice_lines_premium_kobo_safe`: `CHECK (premium_kobo >= 0 AND premium_kobo <= '9007199254740991'::bigint)`
- `invoice_lines_refunded_within_total`: `CHECK (refunded_kobo >= 0 AND refunded_kobo <= total_kobo AND refunded_hammer_kobo >= 0 AND refunded_hammer_kobo <= hammer_kobo AND refunded_premium_kobo >= 0 AND refunded_premium_kobo <= premium_kobo AND (refunded_hammer_kobo + refunded_premium_kobo) <= refunded_kobo)`
- `invoice_lines_total_kobo_safe`: `CHECK (total_kobo >= 0 AND total_kobo <= '9007199254740991'::bigint)`
- `invoice_lines_total_matches`: `CHECK (total_kobo::numeric = (hammer_kobo::numeric + premium_kobo::numeric + lot_fee_kobo::numeric + vat_kobo::numeric))`
- `invoice_lines_vat_kobo_safe`: `CHECK (vat_kobo >= 0 AND vat_kobo <= '9007199254740991'::bigint)`

Indexes (including those backing primary/unique keys):

- `invoice_lines_invoice_id_id_idx`: `CREATE INDEX invoice_lines_invoice_id_id_idx ON public.invoice_lines USING btree (invoice_id, id)`
- `invoice_lines_lot_id_key`: `CREATE UNIQUE INDEX invoice_lines_lot_id_key ON public.invoice_lines USING btree (lot_id)`
- `invoice_lines_pkey`: `CREATE UNIQUE INDEX invoice_lines_pkey ON public.invoice_lines USING btree (id)`

## invoice_notes

| Column          | PostgreSQL type             | Nullable | Default           |
| --------------- | --------------------------- | -------- | ----------------- |
| id              | uuid                        | No       | —                 |
| invoice_id      | uuid                        | No       | —                 |
| author_id       | uuid                        | No       | —                 |
| body_ciphertext | bytea                       | No       | —                 |
| created_at      | timestamp(3) with time zone | No       | CURRENT_TIMESTAMP |

Relations and constraints:

- `invoice_notes_author_id_fkey`: `FOREIGN KEY (author_id) REFERENCES users(id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `invoice_notes_invoice_id_fkey`: `FOREIGN KEY (invoice_id) REFERENCES invoices(id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `invoice_notes_pkey`: `PRIMARY KEY (id)`

Indexes (including those backing primary/unique keys):

- `invoice_notes_author_idx`: `CREATE INDEX invoice_notes_author_idx ON public.invoice_notes USING btree (author_id)`
- `invoice_notes_invoice_idx`: `CREATE INDEX invoice_notes_invoice_idx ON public.invoice_notes USING btree (invoice_id, created_at, id)`
- `invoice_notes_pkey`: `CREATE UNIQUE INDEX invoice_notes_pkey ON public.invoice_notes USING btree (id)`

## invoices

| Column            | PostgreSQL type             | Nullable | Default                                 |
| ----------------- | --------------------------- | -------- | --------------------------------------- |
| id                | uuid                        | No       | gen_random_uuid()                       |
| number            | character varying(40)       | No       | next_auction_reference('invoice'::text) |
| user_id           | uuid                        | No       | —                                       |
| hammer_total_kobo | bigint                      | No       | —                                       |
| premium_kobo      | bigint                      | No       | —                                       |
| lot_fee_kobo      | bigint                      | No       | —                                       |
| vat_kobo          | bigint                      | No       | —                                       |
| total_kobo        | bigint                      | No       | —                                       |
| currency          | character varying(3)        | No       | 'NGN'::character varying                |
| status            | character varying(24)       | No       | 'pending'::character varying            |
| created_at        | timestamp(3) with time zone | No       | CURRENT_TIMESTAMP                       |
| paid_at           | timestamp(3) with time zone | Yes      | —                                       |
| refunded_kobo     | bigint                      | No       | 0                                       |

Relations and constraints:

- `invoices_currency_ngn`: `CHECK (currency::text = 'NGN'::text)`
- `invoices_hammer_total_kobo_safe`: `CHECK (hammer_total_kobo >= 0 AND hammer_total_kobo <= '9007199254740991'::bigint)`
- `invoices_lot_fee_kobo_safe`: `CHECK (lot_fee_kobo >= 0 AND lot_fee_kobo <= '9007199254740991'::bigint)`
- `invoices_pkey`: `PRIMARY KEY (id)`
- `invoices_premium_kobo_safe`: `CHECK (premium_kobo >= 0 AND premium_kobo <= '9007199254740991'::bigint)`
- `invoices_refunded_when_paid`: `CHECK (refunded_kobo = 0 OR (status::text = ANY (ARRAY['paid'::character varying, 'refunded'::character varying]::text[])))`
- `invoices_refunded_within_total`: `CHECK (refunded_kobo >= 0 AND refunded_kobo <= total_kobo)`
- `invoices_status_allowed`: `CHECK (status::text = ANY (ARRAY['pending'::character varying, 'paid'::character varying, 'refunded'::character varying, 'cancelled'::character varying]::text[]))`
- `invoices_total_kobo_safe`: `CHECK (total_kobo >= 0 AND total_kobo <= '9007199254740991'::bigint)`
- `invoices_total_matches`: `CHECK (total_kobo::numeric = (hammer_total_kobo::numeric + premium_kobo::numeric + lot_fee_kobo::numeric + vat_kobo::numeric))`
- `invoices_user_id_fkey`: `FOREIGN KEY (user_id) REFERENCES users(id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `invoices_vat_kobo_safe`: `CHECK (vat_kobo >= 0 AND vat_kobo <= '9007199254740991'::bigint)`

Indexes (including those backing primary/unique keys):

- `invoices_buyer_status_history_idx`: `CREATE INDEX invoices_buyer_status_history_idx ON public.invoices USING btree (user_id, status, created_at, id)`
- `invoices_created_idx`: `CREATE INDEX invoices_created_idx ON public.invoices USING btree (created_at, id)`
- `invoices_id_user_id_key`: `CREATE UNIQUE INDEX invoices_id_user_id_key ON public.invoices USING btree (id, user_id)`
- `invoices_number_key`: `CREATE UNIQUE INDEX invoices_number_key ON public.invoices USING btree (number)`
- `invoices_pkey`: `CREATE UNIQUE INDEX invoices_pkey ON public.invoices USING btree (id)`
- `invoices_refunded_idx`: `CREATE INDEX invoices_refunded_idx ON public.invoices USING btree (created_at, id) WHERE (refunded_kobo > 0)`
- `invoices_status_created_at_id_idx`: `CREATE INDEX invoices_status_created_at_id_idx ON public.invoices USING btree (status, created_at, id)`
- `invoices_user_id_created_at_id_idx`: `CREATE INDEX invoices_user_id_created_at_id_idx ON public.invoices USING btree (user_id, created_at, id)`
- `invoices_user_paid_idx`: `CREATE INDEX invoices_user_paid_idx ON public.invoices USING btree (user_id, paid_at) WHERE ((status)::text = 'paid'::text)`

## ledger_accounts

| Column     | PostgreSQL type             | Nullable | Default                  |
| ---------- | --------------------------- | -------- | ------------------------ |
| id         | uuid                        | No       | gen_random_uuid()        |
| code       | character varying(120)      | No       | —                        |
| wallet_id  | uuid                        | Yes      | —                        |
| kind       | character varying(24)       | No       | —                        |
| currency   | character varying(3)        | No       | 'NGN'::character varying |
| created_at | timestamp(3) with time zone | No       | CURRENT_TIMESTAMP        |

Relations and constraints:

- `ledger_accounts_currency_ngn`: `CHECK (currency::text = 'NGN'::text)`
- `ledger_accounts_kind_allowed`: `CHECK (kind::text = ANY (ARRAY['available'::character varying, 'held'::character varying, 'system'::character varying]::text[]))`
- `ledger_accounts_pkey`: `PRIMARY KEY (id)`
- `ledger_accounts_wallet_id_fkey`: `FOREIGN KEY (wallet_id) REFERENCES wallets(id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `ledger_accounts_wallet_kind`: `CHECK (kind::text = 'system'::text AND wallet_id IS NULL OR (kind::text = ANY (ARRAY['available'::character varying, 'held'::character varying]::text[])) AND wallet_id IS NOT NULL)`

Indexes (including those backing primary/unique keys):

- `ledger_accounts_code_key`: `CREATE UNIQUE INDEX ledger_accounts_code_key ON public.ledger_accounts USING btree (code)`
- `ledger_accounts_pkey`: `CREATE UNIQUE INDEX ledger_accounts_pkey ON public.ledger_accounts USING btree (id)`
- `ledger_accounts_wallet_id_kind_key`: `CREATE UNIQUE INDEX ledger_accounts_wallet_id_kind_key ON public.ledger_accounts USING btree (wallet_id, kind)`

## ledger_corrections

| Column                | PostgreSQL type             | Nullable | Default                     |
| --------------------- | --------------------------- | -------- | --------------------------- |
| id                    | uuid                        | No       | —                           |
| exception_id          | uuid                        | Yes      | —                           |
| wallet_id             | uuid                        | No       | —                           |
| amount_kobo           | bigint                      | No       | —                           |
| reason                | character varying(500)      | No       | —                           |
| status                | character varying(10)       | No       | 'posted'::character varying |
| requested_by_id       | uuid                        | No       | —                           |
| approved_by_id        | uuid                        | No       | —                           |
| ledger_transaction_id | uuid                        | No       | —                           |
| created_at            | timestamp(3) with time zone | No       | now()                       |
| reference             | character varying(160)      | No       | —                           |

Relations and constraints:

- `ledger_corrections_amount_kobo_check`: `CHECK (amount_kobo <> 0 AND amount_kobo >= '-9007199254740991'::bigint AND amount_kobo <= '9007199254740991'::bigint)`
- `ledger_corrections_approved_by_id_fkey`: `FOREIGN KEY (approved_by_id) REFERENCES users(id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `ledger_corrections_exception_id_fkey`: `FOREIGN KEY (exception_id) REFERENCES reconciliation_exceptions(id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `ledger_corrections_exception_id_key`: `UNIQUE (exception_id)`
- `ledger_corrections_ledger_transaction_id_fkey`: `FOREIGN KEY (ledger_transaction_id) REFERENCES ledger_transactions(id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `ledger_corrections_ledger_transaction_id_key`: `UNIQUE (ledger_transaction_id)`
- `ledger_corrections_pkey`: `PRIMARY KEY (id)`
- `ledger_corrections_reason_check`: `CHECK (length(btrim(reason::text)) >= 10)`
- `ledger_corrections_reference_key`: `UNIQUE (reference)`
- `ledger_corrections_requested_by_id_fkey`: `FOREIGN KEY (requested_by_id) REFERENCES users(id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `ledger_corrections_status_check`: `CHECK (status::text = 'posted'::text)`
- `ledger_corrections_wallet_id_fkey`: `FOREIGN KEY (wallet_id) REFERENCES wallets(id) ON UPDATE RESTRICT ON DELETE RESTRICT`

Indexes (including those backing primary/unique keys):

- `ledger_corrections_approved_by_idx`: `CREATE INDEX ledger_corrections_approved_by_idx ON public.ledger_corrections USING btree (approved_by_id)`
- `ledger_corrections_exception_id_key`: `CREATE UNIQUE INDEX ledger_corrections_exception_id_key ON public.ledger_corrections USING btree (exception_id)`
- `ledger_corrections_ledger_transaction_id_key`: `CREATE UNIQUE INDEX ledger_corrections_ledger_transaction_id_key ON public.ledger_corrections USING btree (ledger_transaction_id)`
- `ledger_corrections_pkey`: `CREATE UNIQUE INDEX ledger_corrections_pkey ON public.ledger_corrections USING btree (id)`
- `ledger_corrections_reference_key`: `CREATE UNIQUE INDEX ledger_corrections_reference_key ON public.ledger_corrections USING btree (reference)`
- `ledger_corrections_requested_by_idx`: `CREATE INDEX ledger_corrections_requested_by_idx ON public.ledger_corrections USING btree (requested_by_id)`
- `ledger_corrections_wallet_idx`: `CREATE INDEX ledger_corrections_wallet_idx ON public.ledger_corrections USING btree (wallet_id, created_at)`

## ledger_entries

| Column          | PostgreSQL type             | Nullable | Default           |
| --------------- | --------------------------- | -------- | ----------------- |
| id              | uuid                        | No       | gen_random_uuid() |
| transaction_id  | uuid                        | No       | —                 |
| account_id      | uuid                        | No       | —                 |
| amount_kobo     | bigint                      | No       | —                 |
| side            | character varying(6)        | No       | —                 |
| idempotency_key | character varying(200)      | No       | —                 |
| created_at      | timestamp(3) with time zone | No       | CURRENT_TIMESTAMP |

Relations and constraints:

- `ledger_entries_account_id_fkey`: `FOREIGN KEY (account_id) REFERENCES ledger_accounts(id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `ledger_entries_balanced`: `TRIGGER DEFERRABLE INITIALLY DEFERRED`
- `ledger_entries_pkey`: `PRIMARY KEY (id)`
- `ledger_entries_positive_amount`: `CHECK (amount_kobo > 0)`
- `ledger_entries_side_allowed`: `CHECK (side::text = ANY (ARRAY['debit'::character varying, 'credit'::character varying]::text[]))`
- `ledger_entries_transaction_id_fkey`: `FOREIGN KEY (transaction_id) REFERENCES ledger_transactions(id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `wallet_entries_funds_invariant`: `TRIGGER DEFERRABLE INITIALLY DEFERRED`

Indexes (including those backing primary/unique keys):

- `ledger_entries_account_id_created_at_id_idx`: `CREATE INDEX ledger_entries_account_id_created_at_id_idx ON public.ledger_entries USING btree (account_id, created_at, id)`
- `ledger_entries_idempotency_key_key`: `CREATE UNIQUE INDEX ledger_entries_idempotency_key_key ON public.ledger_entries USING btree (idempotency_key)`
- `ledger_entries_pkey`: `CREATE UNIQUE INDEX ledger_entries_pkey ON public.ledger_entries USING btree (id)`
- `ledger_entries_transaction_id_idx`: `CREATE INDEX ledger_entries_transaction_id_idx ON public.ledger_entries USING btree (transaction_id)`

## ledger_float

| Column             | PostgreSQL type             | Nullable | Default |
| ------------------ | --------------------------- | -------- | ------- |
| id                 | smallint                    | No       | —       |
| available_kobo     | bigint                      | No       | —       |
| held_kobo          | bigint                      | No       | —       |
| wallets_total      | integer                     | No       | —       |
| wallets_with_money | integer                     | No       | —       |
| refreshed_at       | timestamp(3) with time zone | No       | —       |

Relations and constraints:

- `ledger_float_id_check`: `CHECK (id = 1)`
- `ledger_float_pkey`: `PRIMARY KEY (id)`

Indexes (including those backing primary/unique keys):

- `ledger_float_pkey`: `CREATE UNIQUE INDEX ledger_float_pkey ON public.ledger_float USING btree (id)`

## ledger_integrity_runs

| Column          | PostgreSQL type             | Nullable | Default           |
| --------------- | --------------------------- | -------- | ----------------- |
| id              | uuid                        | No       | gen_random_uuid() |
| ok              | boolean                     | No       | —                 |
| checks          | jsonb                       | No       | —                 |
| trigger         | character varying(8)        | No       | —                 |
| requested_by_id | uuid                        | Yes      | —                 |
| started_at      | timestamp(3) with time zone | No       | —                 |
| finished_at     | timestamp(3) with time zone | No       | now()             |

Relations and constraints:

- `ledger_integrity_runs_pkey`: `PRIMARY KEY (id)`
- `ledger_integrity_runs_requested_by_id_fkey`: `FOREIGN KEY (requested_by_id) REFERENCES users(id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `ledger_integrity_runs_trigger_check`: `CHECK (trigger::text = ANY (ARRAY['schedule'::character varying, 'manual'::character varying]::text[]))`

Indexes (including those backing primary/unique keys):

- `ledger_integrity_runs_pkey`: `CREATE UNIQUE INDEX ledger_integrity_runs_pkey ON public.ledger_integrity_runs USING btree (id)`
- `ledger_integrity_runs_recent_idx`: `CREATE INDEX ledger_integrity_runs_recent_idx ON public.ledger_integrity_runs USING btree (finished_at DESC)`

## ledger_journals

| Column               | PostgreSQL type             | Nullable | Default                                 |
| -------------------- | --------------------------- | -------- | --------------------------------------- |
| transaction_id       | uuid                        | No       | —                                       |
| seq                  | bigint                      | No       | nextval('ledger_journal_seq'::regclass) |
| wallet_id            | uuid                        | Yes      | —                                       |
| created_at           | timestamp(3) with time zone | No       | —                                       |
| kind                 | character varying(12)       | No       | —                                       |
| made_by              | character varying(12)       | No       | —                                       |
| subject_id           | uuid                        | Yes      | —                                       |
| amount_kobo          | bigint                      | No       | —                                       |
| available_after_kobo | bigint                      | Yes      | —                                       |
| held_after_kobo      | bigint                      | Yes      | —                                       |

Relations and constraints:

- `ledger_journals_after_check`: `CHECK (wallet_id IS NULL AND available_after_kobo IS NULL AND held_after_kobo IS NULL OR wallet_id IS NOT NULL AND available_after_kobo >= 0 AND held_after_kobo >= 0 OR wallet_id IS NOT NULL AND available_after_kobo IS NULL AND held_after_kobo IS NULL)`
- `ledger_journals_kind_check`: `CHECK (kind::text = ANY (ARRAY['topup'::character varying, 'hold'::character varying, 'release'::character varying, 'win'::character varying, 'refund'::character varying, 'withdrawal'::character varying, 'storage'::character varying, 'correction'::character varying]::text[]))`
- `ledger_journals_made_by_check`: `CHECK (made_by::text = ANY (ARRAY['paystack'::character varying, 'bid_engine'::character varying, 'lot_close'::character varying, 'storage_job'::character varying, 'staff'::character varying, 'buyer'::character varying, 'system'::character varying]::text[]))`
- `ledger_journals_pkey`: `PRIMARY KEY (transaction_id)`
- `ledger_journals_seq_key`: `UNIQUE (seq)`
- `ledger_journals_transaction_id_fkey`: `FOREIGN KEY (transaction_id) REFERENCES ledger_transactions(id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `ledger_journals_wallet_id_fkey`: `FOREIGN KEY (wallet_id) REFERENCES wallets(id) ON UPDATE RESTRICT ON DELETE RESTRICT`

Indexes (including those backing primary/unique keys):

- `ledger_journals_created_idx`: `CREATE INDEX ledger_journals_created_idx ON public.ledger_journals USING btree (created_at, seq)`
- `ledger_journals_kind_idx`: `CREATE INDEX ledger_journals_kind_idx ON public.ledger_journals USING btree (kind, seq)`
- `ledger_journals_made_by_idx`: `CREATE INDEX ledger_journals_made_by_idx ON public.ledger_journals USING btree (made_by, seq)`
- `ledger_journals_pkey`: `CREATE UNIQUE INDEX ledger_journals_pkey ON public.ledger_journals USING btree (transaction_id)`
- `ledger_journals_seq_key`: `CREATE UNIQUE INDEX ledger_journals_seq_key ON public.ledger_journals USING btree (seq)`
- `ledger_journals_subject_idx`: `CREATE INDEX ledger_journals_subject_idx ON public.ledger_journals USING btree (subject_id) WHERE (subject_id IS NOT NULL)`
- `ledger_journals_wallet_idx`: `CREATE INDEX ledger_journals_wallet_idx ON public.ledger_journals USING btree (wallet_id, seq)`

## ledger_replays

| Column | PostgreSQL type             | Nullable | Default                                    |
| ------ | --------------------------- | -------- | ------------------------------------------ |
| id     | bigint                      | No       | nextval('ledger_replays_id_seq'::regclass) |
| at     | timestamp(3) with time zone | No       | now()                                      |

Relations and constraints:

- `ledger_replays_pkey`: `PRIMARY KEY (id)`

Indexes (including those backing primary/unique keys):

- `ledger_replays_at_idx`: `CREATE INDEX ledger_replays_at_idx ON public.ledger_replays USING btree (at)`
- `ledger_replays_pkey`: `CREATE UNIQUE INDEX ledger_replays_pkey ON public.ledger_replays USING btree (id)`

## ledger_transactions

| Column                    | PostgreSQL type             | Nullable | Default                  |
| ------------------------- | --------------------------- | -------- | ------------------------ |
| id                        | uuid                        | No       | gen_random_uuid()        |
| idempotency_key           | character varying(160)      | No       | —                        |
| reference                 | character varying(160)      | No       | —                        |
| type                      | character varying(24)       | No       | —                        |
| currency                  | character varying(3)        | No       | 'NGN'::character varying |
| writer_xid                | bigint                      | No       | txid_current()           |
| created_at                | timestamp(3) with time zone | No       | CURRENT_TIMESTAMP        |
| amount_kobo               | bigint                      | Yes      | —                        |
| available_delta_kobo      | bigint                      | Yes      | —                        |
| held_delta_kobo           | bigint                      | Yes      | —                        |
| hold_id                   | uuid                        | Yes      | —                        |
| operation                 | character varying(24)       | Yes      | —                        |
| request_hash              | character varying(64)       | Yes      | —                        |
| source_transaction_id     | uuid                        | Yes      | —                        |
| wallet_id                 | uuid                        | Yes      | —                        |
| bank_available_delta_kobo | bigint                      | No       | 0                        |
| bank_held_delta_kobo      | bigint                      | No       | 0                        |

Relations and constraints:

- `bank_funding_journal`: `TRIGGER DEFERRABLE INITIALLY DEFERRED`
- `ledger_transaction_balanced`: `TRIGGER DEFERRABLE INITIALLY DEFERRED`
- `ledger_transactions_currency_ngn`: `CHECK (currency::text = 'NGN'::text)`
- `ledger_transactions_hold_id_wallet_id_fkey`: `FOREIGN KEY (hold_id, wallet_id) REFERENCES wallet_holds(id, wallet_id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `ledger_transactions_pkey`: `PRIMARY KEY (id)`
- `ledger_transactions_source_transaction_id_wallet_id_fkey`: `FOREIGN KEY (source_transaction_id, wallet_id) REFERENCES ledger_transactions(id, wallet_id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `ledger_transactions_type_allowed`: `CHECK (type::text = ANY (ARRAY['topup'::character varying, 'hold'::character varying, 'release'::character varying, 'debit'::character varying, 'refund'::character varying, 'payout'::character varying, 'storage_receipt'::character varying]::text[]))`
- `ledger_transactions_wallet_id_fkey`: `FOREIGN KEY (wallet_id) REFERENCES wallets(id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `wallet_bank_delta_bounds`: `CHECK (bank_available_delta_kobo >= '-9007199254740991'::bigint AND bank_available_delta_kobo <= '9007199254740991'::bigint AND bank_held_delta_kobo >= '-9007199254740991'::bigint AND bank_held_delta_kobo <= '9007199254740991'::bigint)`
- `wallet_journal_matches_postings`: `TRIGGER DEFERRABLE INITIALLY DEFERRED`
- `wallet_journal_metadata`: `CHECK (wallet_id IS NULL AND operation IS NULL AND amount_kobo IS NULL AND request_hash IS NULL AND available_delta_kobo IS NULL AND held_delta_kobo IS NULL AND hold_id IS NULL AND source_transaction_id IS NULL OR wallet_id IS NOT NULL AND operation IS NOT NULL AND amount_kobo IS NOT NULL AND request_hash IS NOT NULL AND available_delta_kobo IS NOT NULL AND held_delta_kobo IS NOT NULL AND amount_kobo >= 1 AND amount_kobo <= '9007199254740991'::bigint AND request_hash::text ~ '^[a-f0-9]{64}$'::text AND (operation::text = ANY (ARRAY['topup'::character varying, 'hold'::character varying, 'release'::character varying, 'capture'::character varying, 'debit'::character varying, 'refund'::character varying, 'payout'::character varying]::text[])) AND type::text = CASE WHEN operation::text = 'capture'::text THEN 'debit'::character varying ELSE operation END::text AND available_delta_kobo >= '-9007199254740991'::bigint AND available_delta_kobo <= '9007199254740991'::bigint AND held_delta_kobo >= '-9007199254740991'::bigint AND held_delta_kobo <= '9007199254740991'::bigint AND (operation::text = ANY (ARRAY['hold'::character varying, 'release'::character varying, 'capture'::character varying]::text[])) = (hold_id IS NOT NULL) AND (operation::text = 'refund'::text) = (source_transaction_id IS NOT NULL) AND CASE WHEN operation::text = ANY (ARRAY['topup'::character varying, 'refund'::character varying]::text[]) THEN available_delta_kobo = amount_kobo AND held_delta_kobo = 0 WHEN operation::text = ANY (ARRAY['debit'::character varying, 'payout'::character varying]::text[]) THEN available_delta_kobo = (- amount_kobo) AND held_delta_kobo = 0 WHEN operation::text = 'hold'::text THEN available_delta_kobo = (- amount_kobo) AND held_delta_kobo = amount_kobo WHEN operation::text = 'release'::text THEN available_delta_kobo = amount_kobo AND held_delta_kobo = (- amount_kobo) WHEN operation::text = 'capture'::text THEN held_delta_kobo < 0 AND available_delta_kobo >= 0 AND (available_delta_kobo::numeric + held_delta_kobo::numeric) = (- amount_kobo::numeric) ELSE false END)`

Indexes (including those backing primary/unique keys):

- `ledger_transactions_created_at_id_idx`: `CREATE INDEX ledger_transactions_created_at_id_idx ON public.ledger_transactions USING btree (created_at, id)`
- `ledger_transactions_hold_id_wallet_id_idx`: `CREATE INDEX ledger_transactions_hold_id_wallet_id_idx ON public.ledger_transactions USING btree (hold_id, wallet_id)`
- `ledger_transactions_id_wallet_id_key`: `CREATE UNIQUE INDEX ledger_transactions_id_wallet_id_key ON public.ledger_transactions USING btree (id, wallet_id)`
- `ledger_transactions_idempotency_key_key`: `CREATE UNIQUE INDEX ledger_transactions_idempotency_key_key ON public.ledger_transactions USING btree (idempotency_key)`
- `ledger_transactions_operation_idx`: `CREATE INDEX ledger_transactions_operation_idx ON public.ledger_transactions USING btree (operation, created_at, id)`
- `ledger_transactions_pkey`: `CREATE UNIQUE INDEX ledger_transactions_pkey ON public.ledger_transactions USING btree (id)`
- `ledger_transactions_reference_key`: `CREATE UNIQUE INDEX ledger_transactions_reference_key ON public.ledger_transactions USING btree (reference)`
- `ledger_transactions_source_transaction_id_wallet_id_idx`: `CREATE INDEX ledger_transactions_source_transaction_id_wallet_id_idx ON public.ledger_transactions USING btree (source_transaction_id, wallet_id)`
- `ledger_transactions_wallet_id_created_at_id_idx`: `CREATE INDEX ledger_transactions_wallet_id_created_at_id_idx ON public.ledger_transactions USING btree (wallet_id, created_at, id)`

## location_opening_hours

| Column      | PostgreSQL type        | Nullable | Default |
| ----------- | ---------------------- | -------- | ------- |
| location_id | uuid                   | No       | —       |
| day         | character varying(10)  | No       | —       |
| opens       | time without time zone | Yes      | —       |
| closes      | time without time zone | Yes      | —       |

Relations and constraints:

- `location_opening_hours_check`: `CHECK ((opens IS NULL) = (closes IS NULL) AND (opens IS NULL OR opens < closes))`
- `location_opening_hours_day_check`: `CHECK (day::text = ANY (ARRAY['monday'::character varying, 'tuesday'::character varying, 'wednesday'::character varying, 'thursday'::character varying, 'friday'::character varying, 'saturday'::character varying, 'sunday'::character varying, 'holiday'::character varying]::text[]))`
- `location_opening_hours_location_id_fkey`: `FOREIGN KEY (location_id) REFERENCES locations(id) ON UPDATE RESTRICT ON DELETE CASCADE`
- `location_opening_hours_pkey`: `PRIMARY KEY (location_id, day)`

Indexes (including those backing primary/unique keys):

- `location_opening_hours_pkey`: `CREATE UNIQUE INDEX location_opening_hours_pkey ON public.location_opening_hours USING btree (location_id, day)`

## location_staff

| Column      | PostgreSQL type             | Nullable | Default |
| ----------- | --------------------------- | -------- | ------- |
| location_id | uuid                        | No       | —       |
| user_id     | uuid                        | No       | —       |
| created_at  | timestamp(3) with time zone | No       | now()   |

Relations and constraints:

- `location_staff_location_id_fkey`: `FOREIGN KEY (location_id) REFERENCES locations(id) ON UPDATE RESTRICT ON DELETE CASCADE`
- `location_staff_pkey`: `PRIMARY KEY (location_id, user_id)`
- `location_staff_user_id_fkey`: `FOREIGN KEY (user_id) REFERENCES users(id) ON UPDATE RESTRICT ON DELETE RESTRICT`

Indexes (including those backing primary/unique keys):

- `location_staff_pkey`: `CREATE UNIQUE INDEX location_staff_pkey ON public.location_staff USING btree (location_id, user_id)`
- `location_staff_user_idx`: `CREATE INDEX location_staff_user_idx ON public.location_staff USING btree (user_id)`

## locations

| Column                  | PostgreSQL type             | Nullable | Default                   |
| ----------------------- | --------------------------- | -------- | ------------------------- |
| id                      | uuid                        | No       | gen_random_uuid()         |
| code                    | character varying(32)       | No       | —                         |
| name                    | character varying(120)      | No       | —                         |
| address                 | text                        | No       | —                         |
| hours                   | jsonb                       | No       | —                         |
| capacity_per_slot       | integer                     | No       | —                         |
| created_at              | timestamp(3) with time zone | No       | CURRENT_TIMESTAMP         |
| archived_at             | timestamp(3) with time zone | Yes      | —                         |
| updated_at              | timestamp(3) with time zone | No       | CURRENT_TIMESTAMP         |
| landmark                | character varying(160)      | Yes      | —                         |
| phone                   | character varying(20)       | Yes      | —                         |
| lat                     | numeric(9,6)                | Yes      | —                         |
| lng                     | numeric(9,6)                | Yes      | —                         |
| status                  | character varying(8)        | No       | 'open'::character varying |
| opens_on                | date                        | Yes      | —                         |
| slot_minutes            | integer                     | No       | 30                        |
| id_required             | boolean                     | No       | true                      |
| delivery_enabled        | boolean                     | No       | false                     |
| bin_required_to_publish | boolean                     | No       | false                     |

Relations and constraints:

- `locations_lat_check`: `CHECK (lat >= '-90'::integer::numeric AND lat <= 90::numeric)`
- `locations_lng_check`: `CHECK (lng >= '-180'::integer::numeric AND lng <= 180::numeric)`
- `locations_pkey`: `PRIMARY KEY (id)`
- `locations_positive_capacity`: `CHECK (capacity_per_slot > 0)`
- `locations_slot_minutes_check`: `CHECK (slot_minutes >= 10 AND slot_minutes <= 240)`
- `locations_status_check`: `CHECK (status::text = ANY (ARRAY['open'::character varying, 'closed'::character varying]::text[]))`

Indexes (including those backing primary/unique keys):

- `locations_archive_id_idx`: `CREATE INDEX locations_archive_id_idx ON public.locations USING btree (archived_at, id)`
- `locations_code_key`: `CREATE UNIQUE INDEX locations_code_key ON public.locations USING btree (code)`
- `locations_deleted_idx`: `CREATE INDEX locations_deleted_idx ON public.locations USING btree (archived_at, id) WHERE (archived_at IS NOT NULL)`
- `locations_name_key`: `CREATE UNIQUE INDEX locations_name_key ON public.locations USING btree (lower((name)::text))`
- `locations_pkey`: `CREATE UNIQUE INDEX locations_pkey ON public.locations USING btree (id)`

## lot_bidder_messages

| Column             | PostgreSQL type             | Nullable | Default |
| ------------------ | --------------------------- | -------- | ------- |
| id                 | uuid                        | No       | —       |
| lot_id             | uuid                        | No       | —       |
| actor_id           | uuid                        | No       | —       |
| message_ciphertext | bytea                       | No       | —       |
| cutoff_at          | timestamp(3) with time zone | No       | —       |
| cursor_user_id     | uuid                        | Yes      | —       |
| recipient_count    | integer                     | No       | 0       |
| completed_at       | timestamp(3) with time zone | Yes      | —       |
| created_at         | timestamp(3) with time zone | No       | now()   |

Relations and constraints:

- `lot_bidder_messages_actor_id_fkey`: `FOREIGN KEY (actor_id) REFERENCES users(id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `lot_bidder_messages_lot_id_fkey`: `FOREIGN KEY (lot_id) REFERENCES lots(id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `lot_bidder_messages_pkey`: `PRIMARY KEY (id)`
- `lot_bidder_messages_recipient_count_check`: `CHECK (recipient_count >= 0)`

Indexes (including those backing primary/unique keys):

- `lot_bidder_messages_pending_idx`: `CREATE INDEX lot_bidder_messages_pending_idx ON public.lot_bidder_messages USING btree (completed_at, created_at, id)`
- `lot_bidder_messages_pkey`: `CREATE UNIQUE INDEX lot_bidder_messages_pkey ON public.lot_bidder_messages USING btree (id)`

## lot_control_commands

| Column              | PostgreSQL type             | Nullable | Default                      |
| ------------------- | --------------------------- | -------- | ---------------------------- |
| id                  | uuid                        | No       | —                            |
| namespace           | character varying(160)      | No       | —                            |
| lot_id              | uuid                        | No       | —                            |
| actor_id            | uuid                        | No       | —                            |
| operation           | character varying(16)       | No       | —                            |
| status              | character varying(16)       | No       | 'pending'::character varying |
| request_ciphertext  | bytea                       | No       | —                            |
| snapshot_ciphertext | bytea                       | Yes      | —                            |
| old_end_at          | bigint                      | Yes      | —                            |
| new_end_at          | bigint                      | Yes      | —                            |
| effective_at        | timestamp(3) with time zone | Yes      | —                            |
| created_at          | timestamp(3) with time zone | No       | now()                        |
| completed_at        | timestamp(3) with time zone | Yes      | —                            |

Relations and constraints:

- `lot_control_commands_actor_id_fkey`: `FOREIGN KEY (actor_id) REFERENCES users(id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `lot_control_commands_lot_id_fkey`: `FOREIGN KEY (lot_id) REFERENCES lots(id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `lot_control_commands_operation_check`: `CHECK (operation::text = ANY (ARRAY['pause'::character varying, 'resume'::character varying, 'extend'::character varying, 'cancel'::character varying]::text[]))`
- `lot_control_commands_pkey`: `PRIMARY KEY (id)`
- `lot_control_commands_status_check`: `CHECK (status::text = ANY (ARRAY['pending'::character varying, 'committed'::character varying, 'completed'::character varying, 'failed'::character varying]::text[]))`

Indexes (including those backing primary/unique keys):

- `lot_control_commands_pkey`: `CREATE UNIQUE INDEX lot_control_commands_pkey ON public.lot_control_commands USING btree (id)`
- `lot_control_history_idx`: `CREATE INDEX lot_control_history_idx ON public.lot_control_commands USING btree (namespace, lot_id, effective_at, id)`
- `lot_control_pending_idx`: `CREATE UNIQUE INDEX lot_control_pending_idx ON public.lot_control_commands USING btree (namespace, lot_id) WHERE ((status)::text = ANY ((ARRAY['pending'::character varying, 'committed'::character varying])::text[]))`
- `lot_control_work_idx`: `CREATE INDEX lot_control_work_idx ON public.lot_control_commands USING btree (namespace, status, created_at, id)`

## lot_costs

| Column         | PostgreSQL type             | Nullable | Default                     |
| -------------- | --------------------------- | -------- | --------------------------- |
| lot_id         | uuid                        | No       | —                           |
| batch_id       | uuid                        | No       | —                           |
| unit_cost_kobo | bigint                      | No       | —                           |
| item_state     | character varying(12)       | No       | 'unsold'::character varying |
| item_since     | timestamp(3) with time zone | No       | CURRENT_TIMESTAMP           |
| updated_at     | timestamp(3) with time zone | No       | CURRENT_TIMESTAMP           |

Relations and constraints:

- `lot_costs_batch_id_fkey`: `FOREIGN KEY (batch_id) REFERENCES batches(id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `lot_costs_item_state_check`: `CHECK (item_state::text = ANY (ARRAY['unsold'::character varying, 'sold'::character varying, 'written_off'::character varying, 'relisted'::character varying]::text[]))`
- `lot_costs_pkey`: `PRIMARY KEY (lot_id)`
- `lot_costs_unit_cost_kobo_check`: `CHECK (unit_cost_kobo >= 0)`

Indexes (including those backing primary/unique keys):

- `lot_costs_batch_idx`: `CREATE INDEX lot_costs_batch_idx ON public.lot_costs USING btree (batch_id, lot_id)`
- `lot_costs_pkey`: `CREATE UNIQUE INDEX lot_costs_pkey ON public.lot_costs USING btree (lot_id)`
- `lot_costs_unsold_idx`: `CREATE INDEX lot_costs_unsold_idx ON public.lot_costs USING btree (item_since) WHERE ((item_state)::text = 'unsold'::text)`

## lot_images

| Column          | PostgreSQL type | Nullable | Default           |
| --------------- | --------------- | -------- | ----------------- |
| id              | uuid            | No       | gen_random_uuid() |
| lot_id          | uuid            | No       | —                 |
| url             | text            | No       | —                 |
| sort_order      | integer         | No       | —                 |
| thumbnail_url   | text            | Yes      | —                 |
| width           | integer         | Yes      | —                 |
| height          | integer         | Yes      | —                 |
| thumbnail_bytes | integer         | Yes      | —                 |
| is_defect       | boolean         | No       | false             |

Relations and constraints:

- `lot_images_derivatives_check`: `CHECK (thumbnail_url IS NULL AND width IS NULL AND height IS NULL AND thumbnail_bytes IS NULL OR thumbnail_url IS NOT NULL AND width IS NOT NULL AND height IS NOT NULL AND thumbnail_bytes IS NOT NULL AND thumbnail_url ~~ 'https://%'::text AND url ~~ 'https://%'::text AND width >= 1 AND width <= 960 AND height >= 1 AND height <= 960 AND thumbnail_bytes >= 1 AND thumbnail_bytes <= 30000)`
- `lot_images_lot_id_fkey`: `FOREIGN KEY (lot_id) REFERENCES lots(id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `lot_images_nonnegative_order`: `CHECK (sort_order >= 0)`
- `lot_images_pkey`: `PRIMARY KEY (id)`

Indexes (including those backing primary/unique keys):

- `lot_images_lot_id_sort_order_key`: `CREATE UNIQUE INDEX lot_images_lot_id_sort_order_key ON public.lot_images USING btree (lot_id, sort_order)`
- `lot_images_pkey`: `CREATE UNIQUE INDEX lot_images_pkey ON public.lot_images USING btree (id)`

## lot_settlements

| Column         | PostgreSQL type             | Nullable | Default                     |
| -------------- | --------------------------- | -------- | --------------------------- |
| lot_id         | uuid                        | No       | —                           |
| namespace      | character varying(160)      | No       | —                           |
| winner_id      | uuid                        | Yes      | —                           |
| group_id       | uuid                        | Yes      | —                           |
| hammer_kobo    | bigint                      | Yes      | —                           |
| fee_version    | character varying(40)       | No       | —                           |
| stream_id      | character varying(80)       | No       | —                           |
| barrier_id     | character varying(80)       | No       | —                           |
| end_at         | timestamp(3) with time zone | No       | —                           |
| closed_at      | timestamp(3) with time zone | No       | —                           |
| snapshot       | jsonb                       | No       | —                           |
| status         | character varying(24)       | No       | 'frozen'::character varying |
| invoice_id     | uuid                        | Yes      | —                           |
| relist_lot_id  | uuid                        | Yes      | —                           |
| payment_due_at | timestamp(3) with time zone | Yes      | —                           |
| last_error_at  | timestamp(3) with time zone | Yes      | —                           |

Relations and constraints:

- `lot_settlements_check`: `CHECK (winner_id IS NULL AND group_id IS NULL AND hammer_kobo IS NULL OR winner_id IS NOT NULL AND group_id IS NOT NULL AND hammer_kobo IS NOT NULL)`
- `lot_settlements_check1`: `CHECK (closed_at >= end_at)`
- `lot_settlements_check2`: `CHECK (status::text <> 'paid'::text OR invoice_id IS NOT NULL)`
- `lot_settlements_check3`: `CHECK (status::text <> 'payment_due'::text OR invoice_id IS NOT NULL AND payment_due_at IS NOT NULL)`
- `lot_settlements_check4`: `CHECK (status::text <> 'defaulted'::text OR relist_lot_id IS NOT NULL)`
- `lot_settlements_fee_version_fkey`: `FOREIGN KEY (fee_version) REFERENCES auction_fee_policies(version) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `lot_settlements_hammer_kobo_check`: `CHECK (hammer_kobo > 0 AND hammer_kobo <= '9007199254740991'::bigint)`
- `lot_settlements_invoice_id_fkey`: `FOREIGN KEY (invoice_id) REFERENCES invoices(id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `lot_settlements_invoice_id_key`: `UNIQUE (invoice_id)`
- `lot_settlements_lot_id_fkey`: `FOREIGN KEY (lot_id) REFERENCES lots(id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `lot_settlements_namespace_fkey`: `FOREIGN KEY (namespace) REFERENCES bid_engine_runtime(namespace) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `lot_settlements_pkey`: `PRIMARY KEY (lot_id)`
- `lot_settlements_relist_lot_id_fkey`: `FOREIGN KEY (relist_lot_id) REFERENCES lots(id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `lot_settlements_relist_lot_id_key`: `UNIQUE (relist_lot_id)`
- `lot_settlements_status_check`: `CHECK (status::text = ANY (ARRAY['frozen'::character varying, 'paid'::character varying, 'unsold'::character varying, 'payment_due'::character varying, 'defaulted'::character varying]::text[]))`
- `lot_settlements_winner_id_fkey`: `FOREIGN KEY (winner_id) REFERENCES users(id) ON UPDATE RESTRICT ON DELETE RESTRICT`

Indexes (including those backing primary/unique keys):

- `lot_settlements_analytics_time_idx`: `CREATE INDEX lot_settlements_analytics_time_idx ON public.lot_settlements USING btree (end_at, lot_id)`
- `lot_settlements_invoice_id_key`: `CREATE UNIQUE INDEX lot_settlements_invoice_id_key ON public.lot_settlements USING btree (invoice_id)`
- `lot_settlements_monitor_closed_idx`: `CREATE INDEX lot_settlements_monitor_closed_idx ON public.lot_settlements USING btree (namespace, closed_at DESC, lot_id DESC)`
- `lot_settlements_pending_idx`: `CREATE INDEX lot_settlements_pending_idx ON public.lot_settlements USING btree (namespace, status, payment_due_at, lot_id)`
- `lot_settlements_pkey`: `CREATE UNIQUE INDEX lot_settlements_pkey ON public.lot_settlements USING btree (lot_id)`
- `lot_settlements_relist_lot_id_key`: `CREATE UNIQUE INDEX lot_settlements_relist_lot_id_key ON public.lot_settlements USING btree (relist_lot_id)`
- `lot_settlements_unsold_queue_idx`: `CREATE INDEX lot_settlements_unsold_queue_idx ON public.lot_settlements USING btree (namespace, closed_at DESC, lot_id DESC) WHERE (((status)::text = 'unsold'::text) AND (relist_lot_id IS NULL))`
- `lot_settlements_unsold_review_idx`: `CREATE INDEX lot_settlements_unsold_review_idx ON public.lot_settlements USING btree (lot_id) WHERE (((status)::text = 'unsold'::text) AND (relist_lot_id IS NULL))`

## lots

| Column               | PostgreSQL type             | Nullable | Default                             |
| -------------------- | --------------------------- | -------- | ----------------------------------- |
| id                   | uuid                        | No       | gen_random_uuid()                   |
| lot_number           | character varying(40)       | No       | next_auction_reference('lot'::text) |
| title                | character varying(200)      | No       | —                                   |
| description          | text                        | No       | —                                   |
| condition            | character varying(24)       | No       | —                                   |
| retail_price_kobo    | bigint                      | No       | —                                   |
| start_price_kobo     | bigint                      | No       | —                                   |
| category_id          | uuid                        | No       | —                                   |
| location_id          | uuid                        | No       | —                                   |
| start_at             | timestamp(3) with time zone | No       | —                                   |
| end_at               | timestamp(3) with time zone | No       | —                                   |
| status               | character varying(24)       | No       | 'draft'::character varying          |
| created_at           | timestamp(3) with time zone | No       | CURRENT_TIMESTAMP                   |
| updated_at           | timestamp(3) with time zone | No       | CURRENT_TIMESTAMP                   |
| is_top_deal          | boolean                     | No       | false                               |
| top_deal_order       | integer                     | No       | 0                                   |
| auto_relist_enabled  | boolean                     | No       | true                                |
| auto_relist_count    | integer                     | No       | 0                                   |
| fixed_price_kobo     | bigint                      | Yes      | —                                   |
| auction_fee_version  | character varying(40)       | Yes      | —                                   |
| schedule_version     | integer                     | No       | 0                                   |
| pre_bids_launching   | boolean                     | No       | false                               |
| bid_round            | integer                     | No       | 0                                   |
| archived_at          | timestamp(3) with time zone | Yes      | —                                   |
| original_run_time_ms | bigint                      | Yes      | —                                   |
| paused_at            | timestamp(3) with time zone | Yes      | —                                   |
| bin_id               | uuid                        | Yes      | —                                   |
| brand_id             | uuid                        | Yes      | —                                   |
| details              | jsonb                       | No       | '{}'::jsonb                         |
| created_by_id        | uuid                        | Yes      | —                                   |
| supplier_id          | uuid                        | Yes      | —                                   |
| run_time_minutes     | integer                     | Yes      | —                                   |
| included             | text[]                      | No       | '{}'::text[]                        |
| defects              | text[]                      | No       | '{}'::text[]                        |
| deleted_at           | timestamp(3) with time zone | Yes      | —                                   |
| delete_reason        | character varying(200)      | Yes      | —                                   |
| deleted_by_id        | uuid                        | Yes      | —                                   |
| coming_soon_at       | timestamp(3) with time zone | Yes      | —                                   |
| batch_id             | uuid                        | Yes      | —                                   |
| written_off_at       | timestamp(3) with time zone | Yes      | —                                   |
| losers_notified_at   | timestamp(3) with time zone | Yes      | —                                   |
| supplier_label       | character varying(60)       | Yes      | —                                   |

Relations and constraints:

- `archived_lot_inactive`: `CHECK (archived_at IS NULL OR (status::text = ANY (ARRAY['draft'::character varying, 'closed'::character varying, 'cancelled'::character varying]::text[])))`
- `lots_auction_fee_version_fkey`: `FOREIGN KEY (auction_fee_version) REFERENCES auction_fee_policies(version) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `lots_auto_relist_count_check`: `CHECK (auto_relist_count >= 0 AND auto_relist_count <= 5)`
- `lots_batch_id_fkey`: `FOREIGN KEY (batch_id) REFERENCES batches(id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `lots_bid_round_check`: `CHECK (bid_round >= 0)`
- `lots_bin_id_fkey`: `FOREIGN KEY (bin_id) REFERENCES bins(id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `lots_brand_id_fkey`: `FOREIGN KEY (brand_id) REFERENCES brands(id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `lots_category_id_fkey`: `FOREIGN KEY (category_id) REFERENCES categories(id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `lots_condition_allowed`: `CHECK (condition::text = ANY (ARRAY['new'::character varying, 'like_new'::character varying, 'open_box'::character varying, 'damaged'::character varying, 'untested'::character varying]::text[]))`
- `lots_created_by_id_fkey`: `FOREIGN KEY (created_by_id) REFERENCES users(id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `lots_defects_limit`: `CHECK (cardinality(defects) <= 20)`
- `lots_deleted_by_id_fkey`: `FOREIGN KEY (deleted_by_id) REFERENCES users(id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `lots_deleted_inactive`: `CHECK (deleted_at IS NULL OR (status::text = ANY (ARRAY['draft'::character varying, 'cancelled'::character varying]::text[])) AND delete_reason IS NOT NULL AND deleted_by_id IS NOT NULL)`
- `lots_details_check`: `CHECK (jsonb_typeof(details) = 'object'::text)`
- `lots_fixed_price_kobo_check`: `CHECK (fixed_price_kobo >= 1 AND fixed_price_kobo <= '9007199254740991'::bigint)`
- `lots_included_limit`: `CHECK (cardinality(included) <= 20)`
- `lots_location_id_fkey`: `FOREIGN KEY (location_id) REFERENCES locations(id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `lots_original_run_time_valid`: `CHECK (original_run_time_ms IS NULL OR original_run_time_ms >= 1 AND original_run_time_ms <= '9007199254740991'::bigint)`
- `lots_pkey`: `PRIMARY KEY (id)`
- `lots_positive_start`: `CHECK (start_price_kobo > 0)`
- `lots_retail_price_kobo_safe`: `CHECK (retail_price_kobo >= 0 AND retail_price_kobo <= '9007199254740991'::bigint)`
- `lots_run_time_minutes_check`: `CHECK (run_time_minutes >= 60 AND run_time_minutes <= 10080)`
- `lots_schedule_version_check`: `CHECK (schedule_version >= 0)`
- `lots_start_price_kobo_safe`: `CHECK (start_price_kobo >= 0 AND start_price_kobo <= '9007199254740991'::bigint)`
- `lots_status_allowed`: `CHECK (status::text = ANY (ARRAY['draft'::character varying, 'scheduled'::character varying, 'open'::character varying, 'closing'::character varying, 'closed'::character varying, 'cancelled'::character varying]::text[]))`
- `lots_supplier_id_fkey`: `FOREIGN KEY (supplier_id) REFERENCES suppliers(id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `lots_top_deal_order_check`: `CHECK (top_deal_order >= 0 AND top_deal_order <= 9999)`
- `lots_valid_dates`: `CHECK (end_at > start_at)`
- `lots_written_off_archived`: `CHECK (written_off_at IS NULL OR archived_at IS NOT NULL)`

Indexes (including those backing primary/unique keys):

- `lots_admin_created_idx`: `CREATE INDEX lots_admin_created_idx ON public.lots USING btree (created_at DESC, id DESC) WHERE (deleted_at IS NULL)`
- `lots_admin_status_end_idx`: `CREATE INDEX lots_admin_status_end_idx ON public.lots USING btree (status, end_at, id) WHERE ((deleted_at IS NULL) AND (archived_at IS NULL))`
- `lots_analytics_launch_idx`: `CREATE INDEX lots_analytics_launch_idx ON public.lots USING btree (start_at, id)`
- `lots_archive_created_idx`: `CREATE INDEX lots_archive_created_idx ON public.lots USING btree (archived_at, created_at, id)`
- `lots_batch_idx`: `CREATE INDEX lots_batch_idx ON public.lots USING btree (batch_id, id) WHERE (batch_id IS NOT NULL)`
- `lots_bin_idx`: `CREATE INDEX lots_bin_idx ON public.lots USING btree (bin_id) WHERE (bin_id IS NOT NULL)`
- `lots_brand_idx`: `CREATE INDEX lots_brand_idx ON public.lots USING btree (brand_id) WHERE (brand_id IS NOT NULL)`
- `lots_category_id_status_end_at_id_idx`: `CREATE INDEX lots_category_id_status_end_at_id_idx ON public.lots USING btree (category_id, status, end_at, id)`
- `lots_coming_soon_idx`: `CREATE INDEX lots_coming_soon_idx ON public.lots USING btree (coming_soon_at, id) WHERE (((status)::text = 'draft'::text) AND (coming_soon_at IS NOT NULL) AND (deleted_at IS NULL) AND (archived_at IS NULL))`
- `lots_condition_browse_idx`: `CREATE INDEX lots_condition_browse_idx ON public.lots USING btree (status, condition, end_at, id)`
- `lots_created_by_idx`: `CREATE INDEX lots_created_by_idx ON public.lots USING btree (created_by_id, created_at DESC) WHERE (created_by_id IS NOT NULL)`
- `lots_deleted_idx`: `CREATE INDEX lots_deleted_idx ON public.lots USING btree (deleted_at DESC, id DESC) WHERE (deleted_at IS NOT NULL)`
- `lots_instant_win_end_at_id_idx`: `CREATE INDEX lots_instant_win_end_at_id_idx ON public.lots USING btree (status, end_at, id) WHERE (fixed_price_kobo IS NOT NULL)`
- `lots_location_id_status_end_at_id_idx`: `CREATE INDEX lots_location_id_status_end_at_id_idx ON public.lots USING btree (location_id, status, end_at, id)`
- `lots_location_no_bin_idx`: `CREATE INDEX lots_location_no_bin_idx ON public.lots USING btree (location_id, id) WHERE ((bin_id IS NULL) AND (archived_at IS NULL))`
- `lots_losers_pending_idx`: `CREATE INDEX lots_losers_pending_idx ON public.lots USING btree (id) WHERE (((status)::text = 'closed'::text) AND (losers_notified_at IS NULL))`
- `lots_lot_number_key`: `CREATE UNIQUE INDEX lots_lot_number_key ON public.lots USING btree (lot_number)`
- `lots_number_trgm_idx`: `CREATE INDEX lots_number_trgm_idx ON public.lots USING gin (lot_number gin_trgm_ops)`
- `lots_paused_live_idx`: `CREATE INDEX lots_paused_live_idx ON public.lots USING btree (status, paused_at, end_at, id) WHERE (paused_at IS NOT NULL)`
- `lots_pkey`: `CREATE UNIQUE INDEX lots_pkey ON public.lots USING btree (id)`
- `lots_staff_review_idx`: `CREATE INDEX lots_staff_review_idx ON public.lots USING btree (created_at, id)`
- `lots_status_end_at_id_idx`: `CREATE INDEX lots_status_end_at_id_idx ON public.lots USING btree (status, end_at, id)`
- `lots_status_start_price_kobo_end_at_id_idx`: `CREATE INDEX lots_status_start_price_kobo_end_at_id_idx ON public.lots USING btree (status, start_price_kobo, end_at, id)`
- `lots_supplier_idx`: `CREATE INDEX lots_supplier_idx ON public.lots USING btree (supplier_id, id) WHERE (supplier_id IS NOT NULL)`
- `lots_supplier_label_active_uniq`: `CREATE UNIQUE INDEX lots_supplier_label_active_uniq ON public.lots USING btree (lower((supplier_label)::text)) WHERE ((supplier_label IS NOT NULL) AND (deleted_at IS NULL) AND ((status)::text = ANY ((ARRAY['draft'::character varying, 'scheduled'::character varying, 'open'::character varying, 'closing'::character varying])::text[])))`
- `lots_supplier_label_search_idx`: `CREATE INDEX lots_supplier_label_search_idx ON public.lots USING btree (lower((supplier_label)::text)) WHERE (supplier_label IS NOT NULL)`
- `lots_title_trgm_idx`: `CREATE INDEX lots_title_trgm_idx ON public.lots USING gin (title gin_trgm_ops)`
- `lots_top_deal_order_idx`: `CREATE INDEX lots_top_deal_order_idx ON public.lots USING btree (is_top_deal, top_deal_order, id)`
- `lots_upcoming_start_idx`: `CREATE INDEX lots_upcoming_start_idx ON public.lots USING btree (status, start_at, id)`

## metrics_daily

Materialised analytics read model; derived data only. Unique indexes support atomic concurrent refresh. No source records are changed.

| Column      | PostgreSQL type | Nullable | Default |
| ----------- | --------------- | -------- | ------- |
| day         | date            | Yes      | —       |
| revenue     | bigint          | Yes      | —       |
| gmv         | bigint          | Yes      | —       |
| sold        | bigint          | Yes      | —       |
| closed      | bigint          | Yes      | —       |
| listed      | bigint          | Yes      | —       |
| bid_lots    | bigint          | Yes      | —       |
| cohort_sold | bigint          | Yes      | —       |
| paid        | bigint          | Yes      | —       |
| collected   | bigint          | Yes      | —       |

Relations and constraints:

Indexes (including those backing primary/unique keys):

- `metrics_daily_day_idx`: `CREATE UNIQUE INDEX metrics_daily_day_idx ON public.metrics_daily USING btree (day)`

## native_push_deliveries

| Column          | PostgreSQL type             | Nullable | Default                      |
| --------------- | --------------------------- | -------- | ---------------------------- |
| id              | uuid                        | No       | gen_random_uuid()            |
| notification_id | uuid                        | No       | —                            |
| device_id       | uuid                        | No       | —                            |
| status          | character varying(16)       | No       | 'pending'::character varying |
| attempts        | integer                     | No       | 0                            |
| ticket_id       | character varying(100)      | Yes      | —                            |
| created_at      | timestamp(3) with time zone | No       | now()                        |
| updated_at      | timestamp(3) with time zone | No       | now()                        |

Relations and constraints:

- `native_push_deliveries_attempts_check`: `CHECK (attempts >= 0 AND attempts <= 3)`
- `native_push_deliveries_device_id_fkey`: `FOREIGN KEY (device_id) REFERENCES native_push_devices(id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `native_push_deliveries_notification_id_device_id_key`: `UNIQUE (notification_id, device_id)`
- `native_push_deliveries_notification_id_fkey`: `FOREIGN KEY (notification_id) REFERENCES notifications(id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `native_push_deliveries_pkey`: `PRIMARY KEY (id)`
- `native_push_deliveries_status_check`: `CHECK (status::text = ANY (ARRAY['pending'::character varying, 'sent'::character varying, 'failed'::character varying, 'unknown'::character varying, 'skipped'::character varying]::text[]))`

Indexes (including those backing primary/unique keys):

- `native_push_deliveries_notification_id_device_id_key`: `CREATE UNIQUE INDEX native_push_deliveries_notification_id_device_id_key ON public.native_push_deliveries USING btree (notification_id, device_id)`
- `native_push_deliveries_pkey`: `CREATE UNIQUE INDEX native_push_deliveries_pkey ON public.native_push_deliveries USING btree (id)`
- `native_push_delivery_pending_idx`: `CREATE INDEX native_push_delivery_pending_idx ON public.native_push_deliveries USING btree (status, created_at, id)`

## native_push_devices

| Column           | PostgreSQL type             | Nullable | Default           |
| ---------------- | --------------------------- | -------- | ----------------- |
| id               | uuid                        | No       | gen_random_uuid() |
| user_id          | uuid                        | No       | —                 |
| session_id       | uuid                        | No       | —                 |
| token_hash       | character varying(64)       | No       | —                 |
| token_ciphertext | bytea                       | No       | —                 |
| platform         | character varying(8)        | No       | —                 |
| enabled          | boolean                     | No       | true              |
| enabled_at       | timestamp(3) with time zone | No       | now()             |
| created_at       | timestamp(3) with time zone | No       | now()             |
| updated_at       | timestamp(3) with time zone | No       | now()             |

Relations and constraints:

- `native_push_devices_check`: `CHECK (length(token_hash::text) = 64 AND octet_length(token_ciphertext) > 28)`
- `native_push_devices_pkey`: `PRIMARY KEY (id)`
- `native_push_devices_platform_check`: `CHECK (platform::text = ANY (ARRAY['android'::character varying, 'ios'::character varying]::text[]))`
- `native_push_devices_session_id_user_id_fkey`: `FOREIGN KEY (session_id, user_id) REFERENCES auth_sessions(id, user_id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `native_push_devices_token_hash_key`: `UNIQUE (token_hash)`
- `native_push_devices_user_id_fkey`: `FOREIGN KEY (user_id) REFERENCES users(id) ON UPDATE RESTRICT ON DELETE RESTRICT`

Indexes (including those backing primary/unique keys):

- `native_push_active_idx`: `CREATE INDEX native_push_active_idx ON public.native_push_devices USING btree (enabled, created_at, id)`
- `native_push_devices_pkey`: `CREATE UNIQUE INDEX native_push_devices_pkey ON public.native_push_devices USING btree (id)`
- `native_push_devices_token_hash_key`: `CREATE UNIQUE INDEX native_push_devices_token_hash_key ON public.native_push_devices USING btree (token_hash)`
- `native_push_owner_idx`: `CREATE INDEX native_push_owner_idx ON public.native_push_devices USING btree (user_id, enabled, id)`
- `native_push_session_idx`: `CREATE INDEX native_push_session_idx ON public.native_push_devices USING btree (session_id, enabled, id)`

## notifications

| Column             | PostgreSQL type             | Nullable | Default                      |
| ------------------ | --------------------------- | -------- | ---------------------------- |
| id                 | uuid                        | No       | gen_random_uuid()            |
| user_id            | uuid                        | No       | —                            |
| channel            | character varying(24)       | No       | —                            |
| template           | character varying(80)       | No       | —                            |
| payload_ciphertext | bytea                       | No       | —                            |
| status             | character varying(24)       | No       | 'pending'::character varying |
| sent_at            | timestamp(3) with time zone | Yes      | —                            |
| created_at         | timestamp(3) with time zone | No       | CURRENT_TIMESTAMP            |
| reference          | character varying(160)      | Yes      | —                            |
| read_at            | timestamp(3) with time zone | Yes      | —                            |
| staff_permission   | character varying(40)       | Yes      | —                            |

Relations and constraints:

- `notifications_channel_allowed`: `CHECK (channel::text = ANY (ARRAY['sms'::character varying, 'push'::character varying, 'email'::character varying, 'in_app'::character varying]::text[]))`
- `notifications_pkey`: `PRIMARY KEY (id)`
- `notifications_reference_key`: `UNIQUE (reference)`
- `notifications_status_allowed`: `CHECK (status::text = ANY (ARRAY['pending'::character varying, 'sent'::character varying, 'failed'::character varying]::text[]))`
- `notifications_user_id_fkey`: `FOREIGN KEY (user_id) REFERENCES users(id) ON UPDATE RESTRICT ON DELETE RESTRICT`

Indexes (including those backing primary/unique keys):

- `notifications_buyer_unread_idx`: `CREATE INDEX notifications_buyer_unread_idx ON public.notifications USING btree (user_id, template, read_at, created_at, id)`
- `notifications_pkey`: `CREATE UNIQUE INDEX notifications_pkey ON public.notifications USING btree (id)`
- `notifications_reference_key`: `CREATE UNIQUE INDEX notifications_reference_key ON public.notifications USING btree (reference)`
- `notifications_staff_inbox_idx`: `CREATE INDEX notifications_staff_inbox_idx ON public.notifications USING btree (user_id, template, staff_permission, read_at, created_at, id)`
- `notifications_status_created_at_id_idx`: `CREATE INDEX notifications_status_created_at_id_idx ON public.notifications USING btree (status, created_at, id)`
- `notifications_user_id_created_at_id_idx`: `CREATE INDEX notifications_user_id_created_at_id_idx ON public.notifications USING btree (user_id, created_at, id)`

## payments

| Column                      | PostgreSQL type             | Nullable | Default                      |
| --------------------------- | --------------------------- | -------- | ---------------------------- |
| id                          | uuid                        | No       | gen_random_uuid()            |
| user_id                     | uuid                        | No       | —                            |
| wallet_id                   | uuid                        | No       | —                            |
| provider                    | character varying(24)       | No       | —                            |
| provider_ref                | character varying(160)      | No       | —                            |
| amount_kobo                 | bigint                      | No       | —                            |
| currency                    | character varying(3)        | No       | 'NGN'::character varying     |
| status                      | character varying(24)       | No       | 'pending'::character varying |
| raw_webhook_ciphertext      | bytea                       | Yes      | —                            |
| verified_at                 | timestamp(3) with time zone | Yes      | —                            |
| created_at                  | timestamp(3) with time zone | No       | CURRENT_TIMESTAMP            |
| fee_kobo                    | bigint                      | Yes      | —                            |
| credit_kobo                 | bigint                      | Yes      | —                            |
| funding_method              | character varying(24)       | Yes      | —                            |
| fee_policy                  | character varying(40)       | Yes      | —                            |
| card_type                   | character varying(16)       | Yes      | —                            |
| initialization_key          | character varying(200)      | Yes      | —                            |
| checkout_url_ciphertext     | bytea                       | Yes      | —                            |
| initialization_attempted_at | timestamp(3) with time zone | Yes      | —                            |
| consented_at                | timestamp(3) with time zone | Yes      | —                            |
| checkout_cancelled_at       | timestamp(3) with time zone | Yes      | —                            |

Relations and constraints:

- `payments_amount_kobo_safe`: `CHECK (amount_kobo >= 0 AND amount_kobo <= '9007199254740991'::bigint)`
- `payments_checkout_cancellation_method`: `CHECK (checkout_cancelled_at IS NULL OR funding_method IS NOT NULL AND (funding_method::text = ANY (ARRAY['card'::character varying, 'checkout_transfer'::character varying]::text[])) AND initialization_key IS NOT NULL)`
- `payments_currency_ngn`: `CHECK (currency::text = 'NGN'::text)`
- `payments_funding_metadata`: `CHECK (funding_method IS NULL AND fee_policy IS NULL AND card_type IS NULL AND initialization_key IS NULL AND checkout_url_ciphertext IS NULL AND initialization_attempted_at IS NULL AND consented_at IS NULL OR funding_method IS NOT NULL AND funding_method::text = 'bank_transfer'::text AND fee_policy IS NOT NULL AND fee_policy::text = 'paystack-dva-v1'::text AND card_type IS NULL AND initialization_key IS NULL AND checkout_url_ciphertext IS NULL AND initialization_attempted_at IS NULL OR funding_method IS NOT NULL AND funding_method::text = 'card'::text AND card_type IS NOT NULL AND (card_type::text = ANY (ARRAY['local'::character varying, 'international'::character varying]::text[])) AND fee_policy IS NOT NULL AND fee_policy::text = CASE WHEN card_type::text = 'local'::text THEN 'paystack-card-local-v1'::text ELSE 'paystack-card-international-v1'::text END AND initialization_key IS NOT NULL AND consented_at IS NOT NULL AND fee_kobo IS NOT NULL AND credit_kobo IS NOT NULL AND (checkout_url_ciphertext IS NULL OR initialization_attempted_at IS NOT NULL) OR funding_method IS NOT NULL AND funding_method::text = 'checkout_transfer'::text AND fee_policy IS NOT NULL AND fee_policy::text = 'paystack-transfer-v1'::text AND card_type IS NULL AND initialization_key IS NOT NULL AND consented_at IS NOT NULL AND fee_kobo IS NOT NULL AND credit_kobo IS NOT NULL AND (checkout_url_ciphertext IS NULL OR initialization_attempted_at IS NOT NULL))`
- `payments_net_amount`: `CHECK (fee_kobo IS NULL AND credit_kobo IS NULL OR fee_kobo IS NOT NULL AND credit_kobo IS NOT NULL AND fee_kobo >= 0 AND credit_kobo > 0 AND amount_kobo::numeric = (fee_kobo::numeric + credit_kobo::numeric))`
- `payments_pkey`: `PRIMARY KEY (id)`
- `payments_positive_amount`: `CHECK (amount_kobo > 0)`
- `payments_status_allowed`: `CHECK (status::text = ANY (ARRAY['pending'::character varying, 'verified'::character varying, 'credited'::character varying, 'failed'::character varying]::text[]))`
- `payments_user_id_fkey`: `FOREIGN KEY (user_id) REFERENCES users(id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `payments_wallet_id_user_id_fkey`: `FOREIGN KEY (wallet_id, user_id) REFERENCES wallets(id, user_id) ON UPDATE RESTRICT ON DELETE RESTRICT`

Indexes (including those backing primary/unique keys):

- `payments_initialization_key_key`: `CREATE UNIQUE INDEX payments_initialization_key_key ON public.payments USING btree (initialization_key)`
- `payments_pkey`: `CREATE UNIQUE INDEX payments_pkey ON public.payments USING btree (id)`
- `payments_provider_provider_ref_key`: `CREATE UNIQUE INDEX payments_provider_provider_ref_key ON public.payments USING btree (provider, provider_ref)`
- `payments_reconcile_idx`: `CREATE INDEX payments_reconcile_idx ON public.payments USING btree (provider, status, verified_at)`
- `payments_status_created_at_id_idx`: `CREATE INDEX payments_status_created_at_id_idx ON public.payments USING btree (status, created_at, id)`
- `payments_user_credited_idx`: `CREATE INDEX payments_user_credited_idx ON public.payments USING btree (user_id, verified_at) WHERE ((status)::text = 'credited'::text)`
- `payments_user_id_created_at_id_idx`: `CREATE INDEX payments_user_id_created_at_id_idx ON public.payments USING btree (user_id, created_at, id)`
- `payments_wallet_id_created_at_id_idx`: `CREATE INDEX payments_wallet_id_created_at_id_idx ON public.payments USING btree (wallet_id, created_at, id)`

## payout_rules

| Column              | PostgreSQL type             | Nullable | Default           |
| ------------------- | --------------------------- | -------- | ----------------- |
| id                  | smallint                    | No       | —                 |
| approval_above_kobo | bigint                      | No       | —                 |
| revision            | integer                     | No       | 1                 |
| updated_at          | timestamp(3) with time zone | No       | CURRENT_TIMESTAMP |
| updated_by_id       | uuid                        | Yes      | —                 |
| daily_limit_kobo    | bigint                      | No       | 50000000          |

Relations and constraints:

- `payout_rules_approval_above_kobo_check`: `CHECK (approval_above_kobo >= 0 AND approval_above_kobo <= '9007199254740991'::bigint)`
- `payout_rules_daily_limit_range`: `CHECK (daily_limit_kobo >= 100000 AND daily_limit_kobo <= '10000000000'::bigint)`
- `payout_rules_id_check`: `CHECK (id = 1)`
- `payout_rules_pkey`: `PRIMARY KEY (id)`
- `payout_rules_revision_check`: `CHECK (revision > 0)`
- `payout_rules_updated_by_id_fkey`: `FOREIGN KEY (updated_by_id) REFERENCES users(id) ON UPDATE RESTRICT ON DELETE RESTRICT`

Indexes (including those backing primary/unique keys):

- `payout_rules_pkey`: `CREATE UNIQUE INDEX payout_rules_pkey ON public.payout_rules USING btree (id)`
- `payout_rules_updated_by_idx`: `CREATE INDEX payout_rules_updated_by_idx ON public.payout_rules USING btree (updated_by_id)`

## phone_reveals

| Column     | PostgreSQL type             | Nullable | Default           |
| ---------- | --------------------------- | -------- | ----------------- |
| id         | uuid                        | No       | gen_random_uuid() |
| user_id    | uuid                        | No       | —                 |
| staff_id   | uuid                        | No       | —                 |
| created_at | timestamp(3) with time zone | No       | now()             |

Relations and constraints:

- `phone_reveals_pkey`: `PRIMARY KEY (id)`
- `phone_reveals_staff_id_fkey`: `FOREIGN KEY (staff_id) REFERENCES users(id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `phone_reveals_user_id_fkey`: `FOREIGN KEY (user_id) REFERENCES users(id) ON UPDATE RESTRICT ON DELETE RESTRICT`

Indexes (including those backing primary/unique keys):

- `phone_reveals_pkey`: `CREATE UNIQUE INDEX phone_reveals_pkey ON public.phone_reveals USING btree (id)`
- `phone_reveals_staff_idx`: `CREATE INDEX phone_reveals_staff_idx ON public.phone_reveals USING btree (staff_id, created_at)`
- `phone_reveals_user_idx`: `CREATE INDEX phone_reveals_user_idx ON public.phone_reveals USING btree (user_id, created_at DESC, id DESC)`

## pickup_arrivals

| Column        | PostgreSQL type             | Nullable | Default                      |
| ------------- | --------------------------- | -------- | ---------------------------- |
| id            | uuid                        | No       | gen_random_uuid()            |
| fulfilment_id | uuid                        | No       | —                            |
| user_id       | uuid                        | No       | —                            |
| request_key   | uuid                        | No       | —                            |
| status        | character varying(24)       | No       | 'waiting'::character varying |
| handled_by_id | uuid                        | Yes      | —                            |
| created_at    | timestamp(3) with time zone | No       | CURRENT_TIMESTAMP            |
| updated_at    | timestamp(3) with time zone | No       | CURRENT_TIMESTAMP            |

Relations and constraints:

- `pickup_arrivals_fulfilment_id_fkey`: `FOREIGN KEY (fulfilment_id) REFERENCES fulfilments(id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `pickup_arrivals_handled_by_id_fkey`: `FOREIGN KEY (handled_by_id) REFERENCES users(id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `pickup_arrivals_pkey`: `PRIMARY KEY (id)`
- `pickup_arrivals_status_check`: `CHECK (status::text = ANY (ARRAY['waiting'::character varying, 'acknowledged'::character varying, 'closed'::character varying, 'cancelled'::character varying]::text[]))`
- `pickup_arrivals_user_id_fkey`: `FOREIGN KEY (user_id) REFERENCES users(id) ON UPDATE RESTRICT ON DELETE RESTRICT`

Indexes (including those backing primary/unique keys):

- `pickup_arrivals_fulfilment_id_idx`: `CREATE INDEX pickup_arrivals_fulfilment_id_idx ON public.pickup_arrivals USING btree (fulfilment_id)`
- `pickup_arrivals_handled_by_id_idx`: `CREATE INDEX pickup_arrivals_handled_by_id_idx ON public.pickup_arrivals USING btree (handled_by_id)`
- `pickup_arrivals_one_active`: `CREATE UNIQUE INDEX pickup_arrivals_one_active ON public.pickup_arrivals USING btree (fulfilment_id) WHERE ((status)::text = ANY ((ARRAY['waiting'::character varying, 'acknowledged'::character varying])::text[]))`
- `pickup_arrivals_pkey`: `CREATE UNIQUE INDEX pickup_arrivals_pkey ON public.pickup_arrivals USING btree (id)`
- `pickup_arrivals_status_created_at_id_idx`: `CREATE INDEX pickup_arrivals_status_created_at_id_idx ON public.pickup_arrivals USING btree (status, created_at, id)`
- `pickup_arrivals_user_id_created_at_id_idx`: `CREATE INDEX pickup_arrivals_user_id_created_at_id_idx ON public.pickup_arrivals USING btree (user_id, created_at, id)`
- `pickup_arrivals_user_id_request_key_key`: `CREATE UNIQUE INDEX pickup_arrivals_user_id_request_key_key ON public.pickup_arrivals USING btree (user_id, request_key)`

## pickup_collection_items

| Column          | PostgreSQL type | Nullable | Default |
| --------------- | --------------- | -------- | ------- |
| invoice_line_id | uuid            | No       | —       |
| receipt_id      | uuid            | No       | —       |

Relations and constraints:

- `pickup_collection_items_invoice_line_id_fkey`: `FOREIGN KEY (invoice_line_id) REFERENCES invoice_lines(id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `pickup_collection_items_pkey`: `PRIMARY KEY (invoice_line_id)`
- `pickup_collection_items_receipt_id_fkey`: `FOREIGN KEY (receipt_id) REFERENCES pickup_collection_receipts(id) ON UPDATE RESTRICT ON DELETE RESTRICT`

Indexes (including those backing primary/unique keys):

- `pickup_collection_items_pkey`: `CREATE UNIQUE INDEX pickup_collection_items_pkey ON public.pickup_collection_items USING btree (invoice_line_id)`
- `pickup_collection_items_receipt_id_idx`: `CREATE INDEX pickup_collection_items_receipt_id_idx ON public.pickup_collection_items USING btree (receipt_id)`

## pickup_collection_receipts

| Column       | PostgreSQL type             | Nullable | Default           |
| ------------ | --------------------------- | -------- | ----------------- |
| id           | uuid                        | No       | —                 |
| visit_id     | uuid                        | No       | —                 |
| staff_id     | uuid                        | No       | —                 |
| finish_visit | boolean                     | No       | true              |
| created_at   | timestamp(3) with time zone | No       | CURRENT_TIMESTAMP |

Relations and constraints:

- `pickup_collection_receipts_pkey`: `PRIMARY KEY (id)`
- `pickup_collection_receipts_staff_id_fkey`: `FOREIGN KEY (staff_id) REFERENCES users(id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `pickup_collection_receipts_visit_id_fkey`: `FOREIGN KEY (visit_id) REFERENCES pickup_visits(id) ON UPDATE RESTRICT ON DELETE RESTRICT`

Indexes (including those backing primary/unique keys):

- `pickup_collection_receipts_pkey`: `CREATE UNIQUE INDEX pickup_collection_receipts_pkey ON public.pickup_collection_receipts USING btree (id)`
- `pickup_collection_receipts_staff_id_created_at_id_idx`: `CREATE INDEX pickup_collection_receipts_staff_id_created_at_id_idx ON public.pickup_collection_receipts USING btree (staff_id, created_at, id)`
- `pickup_collection_receipts_visit_id_created_at_id_idx`: `CREATE INDEX pickup_collection_receipts_visit_id_created_at_id_idx ON public.pickup_collection_receipts USING btree (visit_id, created_at, id)`
- `pickup_receipts_history_idx`: `CREATE INDEX pickup_receipts_history_idx ON public.pickup_collection_receipts USING btree (created_at, id)`

## pickup_storage_adjustments

| Column            | PostgreSQL type             | Nullable | Default           |
| ----------------- | --------------------------- | -------- | ----------------- |
| id                | uuid                        | No       | gen_random_uuid() |
| request_key       | uuid                        | No       | —                 |
| case_id           | uuid                        | No       | —                 |
| actor_id          | uuid                        | No       | —                 |
| action            | character varying(24)       | No       | —                 |
| reason_ciphertext | bytea                       | No       | —                 |
| created_at        | timestamp(3) with time zone | No       | CURRENT_TIMESTAMP |

Relations and constraints:

- `pickup_storage_adjustments_actor_id_fkey`: `FOREIGN KEY (actor_id) REFERENCES users(id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `pickup_storage_adjustments_case_id_fkey`: `FOREIGN KEY (case_id) REFERENCES pickup_storage_cases(id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `pickup_storage_adjustments_pkey`: `PRIMARY KEY (id)`
- `storage_adjustment_action`: `CHECK (action::text = ANY (ARRAY['extend'::character varying, 'waive'::character varying, 'assign'::character varying, 'contact'::character varying]::text[]))`

Indexes (including those backing primary/unique keys):

- `pickup_storage_adjustments_actor_id_created_at_id_idx`: `CREATE INDEX pickup_storage_adjustments_actor_id_created_at_id_idx ON public.pickup_storage_adjustments USING btree (actor_id, created_at, id)`
- `pickup_storage_adjustments_case_id_created_at_id_idx`: `CREATE INDEX pickup_storage_adjustments_case_id_created_at_id_idx ON public.pickup_storage_adjustments USING btree (case_id, created_at, id)`
- `pickup_storage_adjustments_pkey`: `CREATE UNIQUE INDEX pickup_storage_adjustments_pkey ON public.pickup_storage_adjustments USING btree (id)`
- `pickup_storage_adjustments_request_key_key`: `CREATE UNIQUE INDEX pickup_storage_adjustments_request_key_key ON public.pickup_storage_adjustments USING btree (request_key)`

## pickup_storage_cases

| Column            | PostgreSQL type             | Nullable | Default           |
| ----------------- | --------------------------- | -------- | ----------------- |
| id                | uuid                        | No       | gen_random_uuid() |
| invoice_line_id   | uuid                        | No       | —                 |
| user_id           | uuid                        | No       | —                 |
| location_id       | uuid                        | No       | —                 |
| assigned_to_id    | uuid                        | Yes      | —                 |
| daily_kobo        | bigint                      | No       | —                 |
| cap_kobo          | bigint                      | No       | —                 |
| calendar          | jsonb                       | No       | —                 |
| policy_revision   | integer                     | No       | —                 |
| revision          | integer                     | No       | 1                 |
| terms_revision    | integer                     | No       | 1                 |
| ready_at          | timestamp(3) with time zone | No       | —                 |
| notified_at       | timestamp(3) with time zone | No       | —                 |
| original_due_at   | timestamp(3) with time zone | No       | —                 |
| due_at            | timestamp(3) with time zone | No       | —                 |
| review_at         | timestamp(3) with time zone | No       | —                 |
| reminder_one_at   | timestamp(3) with time zone | No       | —                 |
| reminder_two_at   | timestamp(3) with time zone | No       | —                 |
| reminder_one_sent | boolean                     | No       | false             |
| reminder_two_sent | boolean                     | No       | false             |
| reviewed_at       | timestamp(3) with time zone | Yes      | —                 |
| collected_at      | timestamp(3) with time zone | Yes      | —                 |
| carried_kobo      | bigint                      | No       | 0                 |
| paid_kobo         | bigint                      | No       | 0                 |
| waived            | boolean                     | No       | false             |
| created_at        | timestamp(3) with time zone | No       | CURRENT_TIMESTAMP |
| updated_at        | timestamp(3) with time zone | No       | CURRENT_TIMESTAMP |

Relations and constraints:

- `pickup_storage_cases_assigned_to_id_fkey`: `FOREIGN KEY (assigned_to_id) REFERENCES users(id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `pickup_storage_cases_invoice_line_id_fkey`: `FOREIGN KEY (invoice_line_id) REFERENCES invoice_lines(id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `pickup_storage_cases_location_id_fkey`: `FOREIGN KEY (location_id) REFERENCES locations(id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `pickup_storage_cases_pkey`: `PRIMARY KEY (id)`
- `pickup_storage_cases_user_id_fkey`: `FOREIGN KEY (user_id) REFERENCES users(id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `storage_case_amounts`: `CHECK (daily_kobo >= 0 AND daily_kobo <= '9007199254740991'::bigint AND cap_kobo >= 0 AND cap_kobo <= '9007199254740991'::bigint AND carried_kobo >= 0 AND carried_kobo <= cap_kobo AND paid_kobo >= 0 AND paid_kobo <= cap_kobo AND revision > 0 AND policy_revision > 0 AND due_at >= notified_at AND original_due_at >= notified_at AND review_at >= due_at)`
- `storage_terms_revision_positive`: `CHECK (terms_revision > 0)`

Indexes (including those backing primary/unique keys):

- `pickup_storage_cases_assigned_to_id_collected_at_review_at__idx`: `CREATE INDEX pickup_storage_cases_assigned_to_id_collected_at_review_at__idx ON public.pickup_storage_cases USING btree (assigned_to_id, collected_at, review_at, id)`
- `pickup_storage_cases_collected_at_due_at_id_idx`: `CREATE INDEX pickup_storage_cases_collected_at_due_at_id_idx ON public.pickup_storage_cases USING btree (collected_at, due_at, id)`
- `pickup_storage_cases_collected_at_reminder_one_sent_reminde_idx`: `CREATE INDEX pickup_storage_cases_collected_at_reminder_one_sent_reminde_idx ON public.pickup_storage_cases USING btree (collected_at, reminder_one_sent, reminder_one_at, id)`
- `pickup_storage_cases_collected_at_reminder_two_sent_reminde_idx`: `CREATE INDEX pickup_storage_cases_collected_at_reminder_two_sent_reminde_idx ON public.pickup_storage_cases USING btree (collected_at, reminder_two_sent, reminder_two_at, id)`
- `pickup_storage_cases_collected_idx`: `CREATE INDEX pickup_storage_cases_collected_idx ON public.pickup_storage_cases USING btree (collected_at) WHERE (collected_at IS NOT NULL)`
- `pickup_storage_cases_invoice_line_id_key`: `CREATE UNIQUE INDEX pickup_storage_cases_invoice_line_id_key ON public.pickup_storage_cases USING btree (invoice_line_id)`
- `pickup_storage_cases_location_id_collected_at_due_at_id_idx`: `CREATE INDEX pickup_storage_cases_location_id_collected_at_due_at_id_idx ON public.pickup_storage_cases USING btree (location_id, collected_at, due_at, id)`
- `pickup_storage_cases_pkey`: `CREATE UNIQUE INDEX pickup_storage_cases_pkey ON public.pickup_storage_cases USING btree (id)`
- `pickup_storage_cases_review_idx`: `CREATE INDEX pickup_storage_cases_review_idx ON public.pickup_storage_cases USING btree (review_at)`
- `pickup_storage_cases_user_id_due_at_id_idx`: `CREATE INDEX pickup_storage_cases_user_id_due_at_id_idx ON public.pickup_storage_cases USING btree (user_id, due_at, id)`

## pickup_storage_centres

| Column      | PostgreSQL type             | Nullable | Default           |
| ----------- | --------------------------- | -------- | ----------------- |
| location_id | uuid                        | No       | —                 |
| enabled     | boolean                     | No       | false             |
| daily_kobo  | bigint                      | No       | 100000            |
| cap_kobo    | bigint                      | No       | 1000000           |
| calendar    | jsonb                       | No       | —                 |
| revision    | integer                     | No       | 1                 |
| updated_at  | timestamp(3) with time zone | No       | CURRENT_TIMESTAMP |

Relations and constraints:

- `pickup_storage_centres_location_id_fkey`: `FOREIGN KEY (location_id) REFERENCES locations(id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `pickup_storage_centres_pkey`: `PRIMARY KEY (location_id)`
- `storage_centre_amounts`: `CHECK (daily_kobo >= 0 AND daily_kobo <= '9007199254740991'::bigint AND cap_kobo >= 0 AND cap_kobo <= '9007199254740991'::bigint AND revision > 0)`

Indexes (including those backing primary/unique keys):

- `pickup_storage_centres_pkey`: `CREATE UNIQUE INDEX pickup_storage_centres_pkey ON public.pickup_storage_centres USING btree (location_id)`

## pickup_storage_exceptions

| Column          | PostgreSQL type             | Nullable | Default                   |
| --------------- | --------------------------- | -------- | ------------------------- |
| id              | uuid                        | No       | gen_random_uuid()         |
| case_id         | uuid                        | No       | —                         |
| reference       | character varying(180)      | No       | —                         |
| kind            | character varying(48)       | No       | —                         |
| status          | character varying(16)       | No       | 'open'::character varying |
| note_ciphertext | bytea                       | Yes      | —                         |
| created_at      | timestamp(3) with time zone | No       | CURRENT_TIMESTAMP         |
| updated_at      | timestamp(3) with time zone | No       | CURRENT_TIMESTAMP         |

Relations and constraints:

- `pickup_storage_exceptions_case_id_fkey`: `FOREIGN KEY (case_id) REFERENCES pickup_storage_cases(id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `pickup_storage_exceptions_pkey`: `PRIMARY KEY (id)`
- `storage_exception_status`: `CHECK (status::text = ANY (ARRAY['open'::character varying, 'resolved'::character varying]::text[]))`

Indexes (including those backing primary/unique keys):

- `pickup_storage_exceptions_case_id_status_id_idx`: `CREATE INDEX pickup_storage_exceptions_case_id_status_id_idx ON public.pickup_storage_exceptions USING btree (case_id, status, id)`
- `pickup_storage_exceptions_pkey`: `CREATE UNIQUE INDEX pickup_storage_exceptions_pkey ON public.pickup_storage_exceptions USING btree (id)`
- `pickup_storage_exceptions_reference_key`: `CREATE UNIQUE INDEX pickup_storage_exceptions_reference_key ON public.pickup_storage_exceptions USING btree (reference)`
- `pickup_storage_exceptions_status_created_at_id_idx`: `CREATE INDEX pickup_storage_exceptions_status_created_at_id_idx ON public.pickup_storage_exceptions USING btree (status, created_at, id)`

## pickup_storage_payments

| Column                | PostgreSQL type             | Nullable | Default                      |
| --------------------- | --------------------------- | -------- | ---------------------------- |
| confirmation_key      | uuid                        | Yes      | —                            |
| id                    | uuid                        | No       | gen_random_uuid()            |
| case_id               | uuid                        | No       | —                            |
| user_id               | uuid                        | No       | —                            |
| request_key           | uuid                        | No       | —                            |
| case_revision         | integer                     | No       | —                            |
| method                | character varying(24)       | No       | —                            |
| status                | character varying(24)       | No       | 'pending'::character varying |
| storage_kobo          | bigint                      | No       | —                            |
| fee_kobo              | bigint                      | No       | —                            |
| amount_kobo           | bigint                      | No       | —                            |
| provider_ref          | character varying(160)      | No       | —                            |
| checkout_ciphertext   | bytea                       | Yes      | —                            |
| initialization_at     | timestamp(3) with time zone | Yes      | —                            |
| expires_at            | timestamp(3) with time zone | No       | —                            |
| verified_at           | timestamp(3) with time zone | Yes      | —                            |
| settled_at            | timestamp(3) with time zone | Yes      | —                            |
| ledger_transaction_id | uuid                        | Yes      | —                            |
| created_at            | timestamp(3) with time zone | No       | CURRENT_TIMESTAMP            |
| updated_at            | timestamp(3) with time zone | No       | CURRENT_TIMESTAMP            |

Relations and constraints:

- `pickup_storage_payments_case_id_fkey`: `FOREIGN KEY (case_id) REFERENCES pickup_storage_cases(id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `pickup_storage_payments_ledger_transaction_id_fkey`: `FOREIGN KEY (ledger_transaction_id) REFERENCES ledger_transactions(id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `pickup_storage_payments_pkey`: `PRIMARY KEY (id)`
- `pickup_storage_payments_user_id_fkey`: `FOREIGN KEY (user_id) REFERENCES users(id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `storage_payment_amounts`: `CHECK (storage_kobo >= 1 AND storage_kobo <= '9007199254740991'::bigint AND fee_kobo >= 0 AND fee_kobo <= '9007199254740991'::bigint AND amount_kobo = (storage_kobo + fee_kobo) AND amount_kobo <= '9007199254740991'::bigint AND case_revision > 0 AND (method::text = ANY (ARRAY['wallet'::character varying, 'local_card'::character varying, 'international_card'::character varying, 'bank_transfer'::character varying]::text[])) AND (status::text = ANY (ARRAY['pending'::character varying, 'paid'::character varying, 'expired'::character varying, 'cancelled'::character varying, 'review'::character varying]::text[])) AND (method::text <> 'wallet'::text OR fee_kobo = 0) AND (status::text <> 'paid'::text OR settled_at IS NOT NULL AND ledger_transaction_id IS NOT NULL))`

Indexes (including those backing primary/unique keys):

- `pickup_storage_payments_case_id_status_expires_at_id_idx`: `CREATE INDEX pickup_storage_payments_case_id_status_expires_at_id_idx ON public.pickup_storage_payments USING btree (case_id, status, expires_at, id)`
- `pickup_storage_payments_confirmation_key_key`: `CREATE UNIQUE INDEX pickup_storage_payments_confirmation_key_key ON public.pickup_storage_payments USING btree (confirmation_key)`
- `pickup_storage_payments_ledger_transaction_id_key`: `CREATE UNIQUE INDEX pickup_storage_payments_ledger_transaction_id_key ON public.pickup_storage_payments USING btree (ledger_transaction_id)`
- `pickup_storage_payments_pkey`: `CREATE UNIQUE INDEX pickup_storage_payments_pkey ON public.pickup_storage_payments USING btree (id)`
- `pickup_storage_payments_provider_ref_key`: `CREATE UNIQUE INDEX pickup_storage_payments_provider_ref_key ON public.pickup_storage_payments USING btree (provider_ref)`
- `pickup_storage_payments_status_updated_at_id_idx`: `CREATE INDEX pickup_storage_payments_status_updated_at_id_idx ON public.pickup_storage_payments USING btree (status, updated_at, id)`
- `pickup_storage_payments_user_id_created_at_id_idx`: `CREATE INDEX pickup_storage_payments_user_id_created_at_id_idx ON public.pickup_storage_payments USING btree (user_id, created_at, id)`
- `pickup_storage_payments_user_id_request_key_key`: `CREATE UNIQUE INDEX pickup_storage_payments_user_id_request_key_key ON public.pickup_storage_payments USING btree (user_id, request_key)`
- `pickup_storage_payments_verified_idx`: `CREATE INDEX pickup_storage_payments_verified_idx ON public.pickup_storage_payments USING btree (verified_at) WHERE (verified_at IS NOT NULL)`
- `storage_payments_analytics_settled_idx`: `CREATE INDEX storage_payments_analytics_settled_idx ON public.pickup_storage_payments USING btree (settled_at, id) WHERE ((status)::text = 'paid'::text)`

## pickup_storage_scans

| Column     | PostgreSQL type             | Nullable | Default           |
| ---------- | --------------------------- | -------- | ----------------- |
| id         | integer                     | No       | —                 |
| after_id   | uuid                        | Yes      | —                 |
| updated_at | timestamp(3) with time zone | No       | CURRENT_TIMESTAMP |

Relations and constraints:

- `pickup_storage_scans_pkey`: `PRIMARY KEY (id)`

Indexes (including those backing primary/unique keys):

- `pickup_storage_scans_pkey`: `CREATE UNIQUE INDEX pickup_storage_scans_pkey ON public.pickup_storage_scans USING btree (id)`

## pickup_visit_passes

| Column           | PostgreSQL type             | Nullable | Default           |
| ---------------- | --------------------------- | -------- | ----------------- |
| id               | uuid                        | No       | gen_random_uuid() |
| user_id          | uuid                        | No       | —                 |
| location_id      | uuid                        | No       | —                 |
| token_hash       | character varying(64)       | No       | —                 |
| token_ciphertext | bytea                       | No       | —                 |
| code_hash        | character varying(64)       | No       | —                 |
| code_ciphertext  | bytea                       | No       | —                 |
| expires_at       | timestamp(3) with time zone | No       | —                 |
| visit_id         | uuid                        | Yes      | —                 |
| created_at       | timestamp(3) with time zone | No       | CURRENT_TIMESTAMP |
| updated_at       | timestamp(3) with time zone | No       | CURRENT_TIMESTAMP |

Relations and constraints:

- `pickup_visit_passes_location_id_fkey`: `FOREIGN KEY (location_id) REFERENCES locations(id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `pickup_visit_passes_pkey`: `PRIMARY KEY (id)`
- `pickup_visit_passes_user_id_fkey`: `FOREIGN KEY (user_id) REFERENCES users(id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `pickup_visit_passes_visit_id_fkey`: `FOREIGN KEY (visit_id) REFERENCES pickup_visits(id) ON UPDATE RESTRICT ON DELETE RESTRICT`

Indexes (including those backing primary/unique keys):

- `pickup_visit_passes_code_hash_key`: `CREATE UNIQUE INDEX pickup_visit_passes_code_hash_key ON public.pickup_visit_passes USING btree (code_hash)`
- `pickup_visit_passes_location_id_idx`: `CREATE INDEX pickup_visit_passes_location_id_idx ON public.pickup_visit_passes USING btree (location_id)`
- `pickup_visit_passes_pkey`: `CREATE UNIQUE INDEX pickup_visit_passes_pkey ON public.pickup_visit_passes USING btree (id)`
- `pickup_visit_passes_token_hash_key`: `CREATE UNIQUE INDEX pickup_visit_passes_token_hash_key ON public.pickup_visit_passes USING btree (token_hash)`
- `pickup_visit_passes_user_id_location_id_key`: `CREATE UNIQUE INDEX pickup_visit_passes_user_id_location_id_key ON public.pickup_visit_passes USING btree (user_id, location_id)`
- `pickup_visit_passes_visit_id_idx`: `CREATE INDEX pickup_visit_passes_visit_id_idx ON public.pickup_visit_passes USING btree (visit_id)`

## pickup_visits

| Column           | PostgreSQL type             | Nullable | Default                      |
| ---------------- | --------------------------- | -------- | ---------------------------- |
| id               | uuid                        | No       | gen_random_uuid()            |
| user_id          | uuid                        | No       | —                            |
| location_id      | uuid                        | No       | —                            |
| registered_by_id | uuid                        | Yes      | —                            |
| status           | character varying(24)       | No       | 'waiting'::character varying |
| created_at       | timestamp(3) with time zone | No       | CURRENT_TIMESTAMP            |
| finished_at      | timestamp(3) with time zone | Yes      | —                            |

Relations and constraints:

- `pickup_visits_location_id_fkey`: `FOREIGN KEY (location_id) REFERENCES locations(id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `pickup_visits_pkey`: `PRIMARY KEY (id)`
- `pickup_visits_registered_by_id_fkey`: `FOREIGN KEY (registered_by_id) REFERENCES users(id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `pickup_visits_status_check`: `CHECK (status::text = 'waiting'::text AND finished_at IS NULL OR (status::text = ANY (ARRAY['completed'::character varying, 'cancelled'::character varying]::text[])) AND finished_at IS NOT NULL)`
- `pickup_visits_user_id_fkey`: `FOREIGN KEY (user_id) REFERENCES users(id) ON UPDATE RESTRICT ON DELETE RESTRICT`

Indexes (including those backing primary/unique keys):

- `pickup_visits_location_id_status_created_at_id_idx`: `CREATE INDEX pickup_visits_location_id_status_created_at_id_idx ON public.pickup_visits USING btree (location_id, status, created_at, id)`
- `pickup_visits_one_active`: `CREATE UNIQUE INDEX pickup_visits_one_active ON public.pickup_visits USING btree (user_id, location_id) WHERE ((status)::text = 'waiting'::text)`
- `pickup_visits_pkey`: `CREATE UNIQUE INDEX pickup_visits_pkey ON public.pickup_visits USING btree (id)`
- `pickup_visits_registered_by_id_idx`: `CREATE INDEX pickup_visits_registered_by_id_idx ON public.pickup_visits USING btree (registered_by_id)`
- `pickup_visits_status_created_at_id_idx`: `CREATE INDEX pickup_visits_status_created_at_id_idx ON public.pickup_visits USING btree (status, created_at, id)`
- `pickup_visits_user_id_location_id_created_at_id_idx`: `CREATE INDEX pickup_visits_user_id_location_id_created_at_id_idx ON public.pickup_visits USING btree (user_id, location_id, created_at, id)`

## pre_bids

| Column           | PostgreSQL type             | Nullable | Default                                    |
| ---------------- | --------------------------- | -------- | ------------------------------------------ |
| id               | uuid                        | No       | gen_random_uuid()                          |
| lot_id           | uuid                        | No       | —                                          |
| user_id          | uuid                        | No       | —                                          |
| session_id       | uuid                        | No       | —                                          |
| wallet_id        | uuid                        | No       | —                                          |
| hold_id          | uuid                        | No       | —                                          |
| fee_version      | character varying(40)       | No       | —                                          |
| max_kobo         | bigint                      | No       | —                                          |
| total_kobo       | bigint                      | No       | —                                          |
| revision         | integer                     | No       | 1                                          |
| schedule_version | integer                     | No       | —                                          |
| priority         | bigint                      | No       | nextval('pre_bids_priority_seq'::regclass) |
| status           | character varying(16)       | No       | 'active'::character varying                |
| intent_id        | uuid                        | Yes      | —                                          |
| created_at       | timestamp(3) with time zone | No       | now()                                      |
| updated_at       | timestamp(3) with time zone | No       | now()                                      |

Relations and constraints:

- `pre_bids_check`: `CHECK (total_kobo >= max_kobo AND total_kobo <= '9007199254740991'::bigint)`
- `pre_bids_fee_version_fkey`: `FOREIGN KEY (fee_version) REFERENCES auction_fee_policies(version) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `pre_bids_hold_id_fkey`: `FOREIGN KEY (hold_id) REFERENCES wallet_holds(id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `pre_bids_hold_id_key`: `UNIQUE (hold_id)`
- `pre_bids_hold_id_wallet_id_fkey`: `FOREIGN KEY (hold_id, wallet_id) REFERENCES wallet_holds(id, wallet_id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `pre_bids_intent_id_fkey`: `FOREIGN KEY (intent_id) REFERENCES bid_funding_intents(id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `pre_bids_intent_id_key`: `UNIQUE (intent_id)`
- `pre_bids_lot_id_fkey`: `FOREIGN KEY (lot_id) REFERENCES lots(id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `pre_bids_lot_id_user_id_key`: `UNIQUE (lot_id, user_id)`
- `pre_bids_max_kobo_check`: `CHECK (max_kobo >= 1 AND max_kobo <= '9007199254740991'::bigint)`
- `pre_bids_pkey`: `PRIMARY KEY (id)`
- `pre_bids_priority_key`: `UNIQUE (priority)`
- `pre_bids_revision_check`: `CHECK (revision > 0)`
- `pre_bids_schedule_version_check`: `CHECK (schedule_version >= 0)`
- `pre_bids_session_id_fkey`: `FOREIGN KEY (session_id) REFERENCES auth_sessions(id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `pre_bids_session_id_user_id_fkey`: `FOREIGN KEY (session_id, user_id) REFERENCES auth_sessions(id, user_id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `pre_bids_status_check`: `CHECK (status::text = ANY (ARRAY['active'::character varying, 'launching'::character varying, 'accepted'::character varying, 'outbid'::character varying, 'cancelled'::character varying, 'expired'::character varying]::text[]))`
- `pre_bids_user_id_fkey`: `FOREIGN KEY (user_id) REFERENCES users(id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `pre_bids_wallet_id_fkey`: `FOREIGN KEY (wallet_id) REFERENCES wallets(id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `pre_bids_wallet_id_user_id_fkey`: `FOREIGN KEY (wallet_id, user_id) REFERENCES wallets(id, user_id) ON UPDATE RESTRICT ON DELETE RESTRICT`

Indexes (including those backing primary/unique keys):

- `pre_bids_buyer_history_idx`: `CREATE INDEX pre_bids_buyer_history_idx ON public.pre_bids USING btree (user_id, created_at, id)`
- `pre_bids_hold_id_key`: `CREATE UNIQUE INDEX pre_bids_hold_id_key ON public.pre_bids USING btree (hold_id)`
- `pre_bids_intent_id_key`: `CREATE UNIQUE INDEX pre_bids_intent_id_key ON public.pre_bids USING btree (intent_id)`
- `pre_bids_launch_idx`: `CREATE INDEX pre_bids_launch_idx ON public.pre_bids USING btree (lot_id, status, priority, id)`
- `pre_bids_lot_id_user_id_key`: `CREATE UNIQUE INDEX pre_bids_lot_id_user_id_key ON public.pre_bids USING btree (lot_id, user_id)`
- `pre_bids_pkey`: `CREATE UNIQUE INDEX pre_bids_pkey ON public.pre_bids USING btree (id)`
- `pre_bids_priority_key`: `CREATE UNIQUE INDEX pre_bids_priority_key ON public.pre_bids USING btree (priority)`
- `pre_bids_reconcile_idx`: `CREATE INDEX pre_bids_reconcile_idx ON public.pre_bids USING btree (status, updated_at, id)`
- `pre_bids_staff_review_idx`: `CREATE INDEX pre_bids_staff_review_idx ON public.pre_bids USING btree (lot_id, created_at, id)`

## purchases

| Column                      | PostgreSQL type             | Nullable | Default                      |
| --------------------------- | --------------------------- | -------- | ---------------------------- |
| id                          | uuid                        | No       | gen_random_uuid()            |
| lot_id                      | uuid                        | No       | —                            |
| user_id                     | uuid                        | No       | —                            |
| wallet_id                   | uuid                        | No       | —                            |
| namespace                   | character varying(160)      | No       | —                            |
| request_key                 | uuid                        | No       | —                            |
| method                      | character varying(24)       | No       | —                            |
| status                      | character varying(24)       | No       | 'pending'::character varying |
| price_kobo                  | bigint                      | No       | —                            |
| tax_kobo                    | bigint                      | No       | —                            |
| total_kobo                  | bigint                      | No       | —                            |
| amount_kobo                 | bigint                      | No       | —                            |
| processing_fee_kobo         | bigint                      | No       | —                            |
| credit_kobo                 | bigint                      | No       | —                            |
| expires_at                  | timestamp(3) with time zone | No       | —                            |
| provider_ref                | character varying(160)      | No       | —                            |
| initialization_attempted_at | timestamp(3) with time zone | Yes      | —                            |
| checkout_url_ciphertext     | bytea                       | Yes      | —                            |
| verified_at                 | timestamp(3) with time zone | Yes      | —                            |
| credited_at                 | timestamp(3) with time zone | Yes      | —                            |
| invoice_id                  | uuid                        | Yes      | —                            |
| created_at                  | timestamp(3) with time zone | No       | now()                        |
| holds_released_at           | timestamp(3) with time zone | Yes      | —                            |

Relations and constraints:

- `purchases_amount_kobo_check`: `CHECK (amount_kobo >= 1 AND amount_kobo <= '9007199254740991'::bigint)`
- `purchases_check`: `CHECK (total_kobo >= 1 AND total_kobo <= '9007199254740991'::bigint AND total_kobo::numeric = (price_kobo::numeric + tax_kobo::numeric))`
- `purchases_check1`: `CHECK (credit_kobo >= 1 AND credit_kobo <= '9007199254740991'::bigint AND credit_kobo::numeric = (amount_kobo::numeric - processing_fee_kobo::numeric) AND credit_kobo >= total_kobo)`
- `purchases_check2`: `CHECK (status::text <> 'paid'::text OR invoice_id IS NOT NULL)`
- `purchases_check3`: `CHECK (method::text <> 'wallet'::text OR processing_fee_kobo = 0 AND amount_kobo = total_kobo)`
- `purchases_invoice_id_fkey`: `FOREIGN KEY (invoice_id) REFERENCES invoices(id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `purchases_invoice_id_key`: `UNIQUE (invoice_id)`
- `purchases_lot_id_fkey`: `FOREIGN KEY (lot_id) REFERENCES lots(id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `purchases_method_check`: `CHECK (method::text = ANY (ARRAY['wallet'::character varying, 'local_card'::character varying, 'international_card'::character varying, 'bank_transfer'::character varying]::text[]))`
- `purchases_namespace_fkey`: `FOREIGN KEY (namespace) REFERENCES bid_engine_runtime(namespace) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `purchases_pkey`: `PRIMARY KEY (id)`
- `purchases_price_kobo_check`: `CHECK (price_kobo >= 1 AND price_kobo <= '9007199254740991'::bigint)`
- `purchases_processing_fee_kobo_check`: `CHECK (processing_fee_kobo >= 0 AND processing_fee_kobo <= '9007199254740991'::bigint)`
- `purchases_provider_ref_key`: `UNIQUE (provider_ref)`
- `purchases_status_check`: `CHECK (status::text = ANY (ARRAY['pending'::character varying, 'paid'::character varying, 'expired'::character varying, 'cancelled'::character varying]::text[]))`
- `purchases_tax_kobo_check`: `CHECK (tax_kobo >= 0 AND tax_kobo <= '9007199254740991'::bigint)`
- `purchases_user_id_fkey`: `FOREIGN KEY (user_id) REFERENCES users(id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `purchases_user_id_request_key_key`: `UNIQUE (user_id, request_key)`
- `purchases_wallet_id_user_id_fkey`: `FOREIGN KEY (wallet_id, user_id) REFERENCES wallets(id, user_id) ON UPDATE RESTRICT ON DELETE RESTRICT`

Indexes (including those backing primary/unique keys):

- `purchases_active_lot_idx`: `CREATE UNIQUE INDEX purchases_active_lot_idx ON public.purchases USING btree (lot_id) WHERE ((status)::text = ANY ((ARRAY['pending'::character varying, 'paid'::character varying])::text[]))`
- `purchases_buyer_idx`: `CREATE INDEX purchases_buyer_idx ON public.purchases USING btree (user_id, created_at, id)`
- `purchases_credited_idx`: `CREATE INDEX purchases_credited_idx ON public.purchases USING btree (credited_at) WHERE (credited_at IS NOT NULL)`
- `purchases_invoice_id_key`: `CREATE UNIQUE INDEX purchases_invoice_id_key ON public.purchases USING btree (invoice_id)`
- `purchases_lot_status_idx`: `CREATE INDEX purchases_lot_status_idx ON public.purchases USING btree (lot_id, status)`
- `purchases_pkey`: `CREATE UNIQUE INDEX purchases_pkey ON public.purchases USING btree (id)`
- `purchases_provider_ref_key`: `CREATE UNIQUE INDEX purchases_provider_ref_key ON public.purchases USING btree (provider_ref)`
- `purchases_recovery_idx`: `CREATE INDEX purchases_recovery_idx ON public.purchases USING btree (namespace, status, expires_at, id)`
- `purchases_unfinished_idx`: `CREATE INDEX purchases_unfinished_idx ON public.purchases USING btree (namespace, id) WHERE (((status)::text = 'pending'::text) OR (((status)::text = 'paid'::text) AND (holds_released_at IS NULL)))`
- `purchases_user_id_request_key_key`: `CREATE UNIQUE INDEX purchases_user_id_request_key_key ON public.purchases USING btree (user_id, request_key)`
- `purchases_wallet_idx`: `CREATE INDEX purchases_wallet_idx ON public.purchases USING btree (wallet_id)`

## reconciliation_attachments

| Column             | PostgreSQL type             | Nullable | Default |
| ------------------ | --------------------------- | -------- | ------- |
| exception_id       | uuid                        | No       | —       |
| name               | character varying(160)      | No       | —       |
| content_type       | character varying(40)       | No       | —       |
| bytes              | integer                     | No       | —       |
| content_ciphertext | bytea                       | No       | —       |
| created_by_id      | uuid                        | No       | —       |
| created_at         | timestamp(3) with time zone | No       | now()   |

Relations and constraints:

- `reconciliation_attachments_bytes_check`: `CHECK (bytes >= 1 AND bytes <= 5242880)`
- `reconciliation_attachments_content_type_check`: `CHECK (content_type::text = ANY (ARRAY['image/jpeg'::character varying, 'image/png'::character varying, 'image/webp'::character varying, 'application/pdf'::character varying]::text[]))`
- `reconciliation_attachments_created_by_id_fkey`: `FOREIGN KEY (created_by_id) REFERENCES users(id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `reconciliation_attachments_exception_id_fkey`: `FOREIGN KEY (exception_id) REFERENCES reconciliation_exceptions(id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `reconciliation_attachments_name_check`: `CHECK (btrim(name::text) <> ''::text)`
- `reconciliation_attachments_pkey`: `PRIMARY KEY (exception_id)`

Indexes (including those backing primary/unique keys):

- `reconciliation_attachments_created_by_idx`: `CREATE INDEX reconciliation_attachments_created_by_idx ON public.reconciliation_attachments USING btree (created_by_id)`
- `reconciliation_attachments_pkey`: `CREATE UNIQUE INDEX reconciliation_attachments_pkey ON public.reconciliation_attachments USING btree (exception_id)`

## reconciliation_days

| Column             | PostgreSQL type             | Nullable | Default                   |
| ------------------ | --------------------------- | -------- | ------------------------- |
| id                 | uuid                        | No       | gen_random_uuid()         |
| day                | date                        | No       | —                         |
| status             | character varying(8)        | No       | 'open'::character varying |
| checked_at         | timestamp(3) with time zone | Yes      | —                         |
| paystack_in_count  | integer                     | No       | 0                         |
| paystack_in_kobo   | bigint                      | No       | 0                         |
| ours_in_kobo       | bigint                      | No       | 0                         |
| paystack_out_count | integer                     | No       | 0                         |
| paystack_out_kobo  | bigint                      | No       | 0                         |
| ours_out_kobo      | bigint                      | No       | 0                         |
| open_exceptions    | integer                     | No       | 0                         |
| open_kobo          | bigint                      | No       | 0                         |
| closed_by_id       | uuid                        | Yes      | —                         |
| closed_at          | timestamp(3) with time zone | Yes      | —                         |
| close_note         | character varying(500)      | Yes      | —                         |
| created_at         | timestamp(3) with time zone | No       | now()                     |
| updated_at         | timestamp(3) with time zone | No       | now()                     |
| failed_at          | timestamp(3) with time zone | Yes      | —                         |
| failures           | integer                     | No       | 0                         |
| reopened_by_id     | uuid                        | Yes      | —                         |
| reopened_at        | timestamp(3) with time zone | Yes      | —                         |
| reopen_reason      | character varying(500)      | Yes      | —                         |
| adjusted_at        | timestamp(3) with time zone | Yes      | —                         |
| adjusted_by_id     | uuid                        | Yes      | —                         |
| adjusted_note      | character varying(300)      | Yes      | —                         |

Relations and constraints:

- `reconciliation_days_adjusted`: `CHECK ((adjusted_at IS NULL) = (adjusted_by_id IS NULL) AND (adjusted_at IS NULL) = (adjusted_note IS NULL) AND (adjusted_at IS NULL OR status::text = 'closed'::text OR reopened_at IS NOT NULL))`
- `reconciliation_days_adjusted_by_id_fkey`: `FOREIGN KEY (adjusted_by_id) REFERENCES users(id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `reconciliation_days_closed`: `CHECK ((status::text = 'closed'::text) = (closed_at IS NOT NULL) AND (closed_at IS NULL) = (closed_by_id IS NULL) AND (status::text <> 'closed'::text OR open_exceptions = 0 AND checked_at IS NOT NULL) AND (status::text <> 'matched'::text OR open_exceptions = 0))`
- `reconciliation_days_closed_by_id_fkey`: `FOREIGN KEY (closed_by_id) REFERENCES users(id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `reconciliation_days_day_key`: `UNIQUE (day)`
- `reconciliation_days_failures_check`: `CHECK (failures >= 0)`
- `reconciliation_days_open_exceptions_check`: `CHECK (open_exceptions >= 0)`
- `reconciliation_days_open_kobo_check`: `CHECK (open_kobo >= 0)`
- `reconciliation_days_ours_in_kobo_check`: `CHECK (ours_in_kobo >= 0)`
- `reconciliation_days_ours_out_kobo_check`: `CHECK (ours_out_kobo >= 0)`
- `reconciliation_days_paystack_in_count_check`: `CHECK (paystack_in_count >= 0)`
- `reconciliation_days_paystack_in_kobo_check`: `CHECK (paystack_in_kobo >= 0)`
- `reconciliation_days_paystack_out_count_check`: `CHECK (paystack_out_count >= 0)`
- `reconciliation_days_paystack_out_kobo_check`: `CHECK (paystack_out_kobo >= 0)`
- `reconciliation_days_pkey`: `PRIMARY KEY (id)`
- `reconciliation_days_reopened`: `CHECK ((reopened_at IS NULL) = (reopened_by_id IS NULL) AND (reopened_at IS NULL) = (reopen_reason IS NULL))`
- `reconciliation_days_reopened_by_id_fkey`: `FOREIGN KEY (reopened_by_id) REFERENCES users(id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `reconciliation_days_status_check`: `CHECK (status::text = ANY (ARRAY['open'::character varying, 'matched'::character varying, 'closed'::character varying]::text[]))`

Indexes (including those backing primary/unique keys):

- `reconciliation_days_adjusted_by_idx`: `CREATE INDEX reconciliation_days_adjusted_by_idx ON public.reconciliation_days USING btree (adjusted_by_id)`
- `reconciliation_days_closed_by_idx`: `CREATE INDEX reconciliation_days_closed_by_idx ON public.reconciliation_days USING btree (closed_by_id)`
- `reconciliation_days_day_key`: `CREATE UNIQUE INDEX reconciliation_days_day_key ON public.reconciliation_days USING btree (day)`
- `reconciliation_days_pkey`: `CREATE UNIQUE INDEX reconciliation_days_pkey ON public.reconciliation_days USING btree (id)`
- `reconciliation_days_reopened_by_idx`: `CREATE INDEX reconciliation_days_reopened_by_idx ON public.reconciliation_days USING btree (reopened_by_id)`
- `reconciliation_days_status_idx`: `CREATE INDEX reconciliation_days_status_idx ON public.reconciliation_days USING btree (status, day)`

## reconciliation_exceptions

| Column                  | PostgreSQL type             | Nullable | Default                   |
| ----------------------- | --------------------------- | -------- | ------------------------- |
| id                      | uuid                        | No       | gen_random_uuid()         |
| day                     | date                        | No       | —                         |
| reference               | character varying(160)      | No       | —                         |
| direction               | character varying(3)        | No       | —                         |
| source                  | character varying(12)       | No       | —                         |
| kind                    | character varying(20)       | No       | —                         |
| reason                  | character varying(300)      | No       | —                         |
| paystack_kobo           | bigint                      | Yes      | —                         |
| ours_kobo               | bigint                      | Yes      | —                         |
| user_id                 | uuid                        | Yes      | —                         |
| status                  | character varying(10)       | No       | 'open'::character varying |
| note                    | character varying(500)      | Yes      | —                         |
| resolved_by_id          | uuid                        | Yes      | —                         |
| resolved_at             | timestamp(3) with time zone | Yes      | —                         |
| created_at              | timestamp(3) with time zone | No       | now()                     |
| updated_at              | timestamp(3) with time zone | No       | now()                     |
| ledger_kobo             | bigint                      | Yes      | —                         |
| paystack_fee_kobo       | bigint                      | Yes      | —                         |
| origin_day              | date                        | Yes      | —                         |
| ledger_transaction_id   | uuid                        | Yes      | —                         |
| support_conversation_id | uuid                        | Yes      | —                         |
| refund_id               | character varying(64)       | Yes      | —                         |
| refund_status           | character varying(20)       | Yes      | —                         |
| refund_requested_by_id  | uuid                        | Yes      | —                         |
| refund_requested_at     | timestamp(3) with time zone | Yes      | —                         |

Relations and constraints:

- `reconciliation_exceptions_day_fkey`: `FOREIGN KEY (day) REFERENCES reconciliation_days(day) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `reconciliation_exceptions_day_reference_kind_key`: `UNIQUE (day, reference, kind)`
- `reconciliation_exceptions_direction_check`: `CHECK (direction::text = ANY (ARRAY['in'::character varying, 'out'::character varying]::text[]))`
- `reconciliation_exceptions_kind_check`: `CHECK (kind::text = ANY (ARRAY['missing_ours'::character varying, 'missing_paystack'::character varying, 'amount'::character varying, 'no_wallet'::character varying, 'duplicate'::character varying, 'payout'::character varying, 'other'::character varying]::text[]))`
- `reconciliation_exceptions_ledger_kobo_check`: `CHECK (ledger_kobo >= 0)`
- `reconciliation_exceptions_ledger_transaction_id_fkey`: `FOREIGN KEY (ledger_transaction_id) REFERENCES ledger_transactions(id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `reconciliation_exceptions_ours_kobo_check`: `CHECK (ours_kobo >= 0)`
- `reconciliation_exceptions_paystack_fee_kobo_check`: `CHECK (paystack_fee_kobo >= 0)`
- `reconciliation_exceptions_paystack_kobo_check`: `CHECK (paystack_kobo >= 0)`
- `reconciliation_exceptions_pkey`: `PRIMARY KEY (id)`
- `reconciliation_exceptions_reference_check`: `CHECK (btrim(reference::text) <> ''::text)`
- `reconciliation_exceptions_refund`: `CHECK ((refund_status IS NULL) = (refund_requested_at IS NULL) AND (refund_requested_at IS NULL) = (refund_requested_by_id IS NULL) AND (refund_status IS NULL OR kind::text = 'no_wallet'::text) AND (refund_id IS NULL OR refund_status IS NOT NULL))`
- `reconciliation_exceptions_refund_requested_by_id_fkey`: `FOREIGN KEY (refund_requested_by_id) REFERENCES users(id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `reconciliation_exceptions_refund_status_check`: `CHECK (refund_status::text = ANY (ARRAY['requesting'::character varying, 'pending'::character varying, 'processing'::character varying, 'needs_attention'::character varying, 'processed'::character varying, 'failed'::character varying]::text[]))`
- `reconciliation_exceptions_resolution`: `CHECK ((status::text = 'open'::text) = (resolved_at IS NULL) AND (status::text <> 'explained'::text OR note IS NOT NULL AND resolved_by_id IS NOT NULL) AND (status::text <> 'credited'::text OR resolved_by_id IS NOT NULL AND direction::text = 'in'::text) AND (status::text <> 'corrected'::text OR resolved_by_id IS NOT NULL AND ledger_transaction_id IS NOT NULL AND direction::text = 'in'::text) AND (status::text <> 'refunded'::text OR kind::text = 'no_wallet'::text AND refund_status::text = 'processed'::text) AND (status::text <> 'synced'::text OR resolved_by_id IS NOT NULL AND direction::text = 'out'::text))`
- `reconciliation_exceptions_resolved_by_id_fkey`: `FOREIGN KEY (resolved_by_id) REFERENCES users(id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `reconciliation_exceptions_source_check`: `CHECK (source::text = ANY (ARRAY['topup'::character varying, 'buy_now'::character varying, 'storage'::character varying, 'withdrawal'::character varying]::text[]))`
- `reconciliation_exceptions_status_check`: `CHECK (status::text = ANY (ARRAY['open'::character varying, 'cleared'::character varying, 'explained'::character varying, 'credited'::character varying, 'corrected'::character varying, 'refunded'::character varying, 'synced'::character varying]::text[]))`
- `reconciliation_exceptions_support_conversation_id_fkey`: `FOREIGN KEY (support_conversation_id) REFERENCES support_conversations(id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `reconciliation_exceptions_user_id_fkey`: `FOREIGN KEY (user_id) REFERENCES users(id) ON UPDATE RESTRICT ON DELETE RESTRICT`

Indexes (including those backing primary/unique keys):

- `reconciliation_exceptions_conversation_idx`: `CREATE INDEX reconciliation_exceptions_conversation_idx ON public.reconciliation_exceptions USING btree (support_conversation_id)`
- `reconciliation_exceptions_day_idx`: `CREATE INDEX reconciliation_exceptions_day_idx ON public.reconciliation_exceptions USING btree (day, status, id)`
- `reconciliation_exceptions_day_reference_kind_key`: `CREATE UNIQUE INDEX reconciliation_exceptions_day_reference_kind_key ON public.reconciliation_exceptions USING btree (day, reference, kind)`
- `reconciliation_exceptions_ledger_idx`: `CREATE INDEX reconciliation_exceptions_ledger_idx ON public.reconciliation_exceptions USING btree (ledger_transaction_id)`
- `reconciliation_exceptions_origin_idx`: `CREATE INDEX reconciliation_exceptions_origin_idx ON public.reconciliation_exceptions USING btree (origin_day) WHERE (origin_day IS NOT NULL)`
- `reconciliation_exceptions_pkey`: `CREATE UNIQUE INDEX reconciliation_exceptions_pkey ON public.reconciliation_exceptions USING btree (id)`
- `reconciliation_exceptions_refund_by_idx`: `CREATE INDEX reconciliation_exceptions_refund_by_idx ON public.reconciliation_exceptions USING btree (refund_requested_by_id)`
- `reconciliation_exceptions_refund_idx`: `CREATE INDEX reconciliation_exceptions_refund_idx ON public.reconciliation_exceptions USING btree (refund_status) WHERE (refund_status IS NOT NULL)`
- `reconciliation_exceptions_resolver_idx`: `CREATE INDEX reconciliation_exceptions_resolver_idx ON public.reconciliation_exceptions USING btree (resolved_by_id)`
- `reconciliation_exceptions_status_idx`: `CREATE INDEX reconciliation_exceptions_status_idx ON public.reconciliation_exceptions USING btree (status, day)`
- `reconciliation_exceptions_user_idx`: `CREATE INDEX reconciliation_exceptions_user_idx ON public.reconciliation_exceptions USING btree (user_id)`

## reconciliation_paystack_items

| Column             | PostgreSQL type             | Nullable | Default           |
| ------------------ | --------------------------- | -------- | ----------------- |
| id                 | uuid                        | No       | gen_random_uuid() |
| day                | date                        | No       | —                 |
| kind               | character varying(12)       | No       | —                 |
| reference          | character varying(160)      | No       | —                 |
| found              | boolean                     | No       | —                 |
| amount_kobo        | bigint                      | Yes      | —                 |
| fee_kobo           | bigint                      | Yes      | —                 |
| status             | character varying(40)       | Yes      | —                 |
| payload_hash       | character(64)               | No       | —                 |
| payload_ciphertext | bytea                       | No       | —                 |
| fetched_at         | timestamp(3) with time zone | No       | now()             |

Relations and constraints:

- `reconciliation_paystack_items_amount_kobo_check`: `CHECK (amount_kobo >= 0)`
- `reconciliation_paystack_items_day_fkey`: `FOREIGN KEY (day) REFERENCES reconciliation_days(day) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `reconciliation_paystack_items_day_kind_reference_payload_ha_key`: `UNIQUE (day, kind, reference, payload_hash)`
- `reconciliation_paystack_items_fee_kobo_check`: `CHECK (fee_kobo >= 0)`
- `reconciliation_paystack_items_found`: `CHECK (found OR amount_kobo IS NULL AND fee_kobo IS NULL AND status IS NULL)`
- `reconciliation_paystack_items_kind_check`: `CHECK (kind::text = ANY (ARRAY['transaction'::character varying, 'transfer'::character varying]::text[]))`
- `reconciliation_paystack_items_payload_hash_check`: `CHECK (payload_hash ~ '^[a-f0-9]{64}$'::text)`
- `reconciliation_paystack_items_pkey`: `PRIMARY KEY (id)`
- `reconciliation_paystack_items_reference_check`: `CHECK (btrim(reference::text) <> ''::text)`

Indexes (including those backing primary/unique keys):

- `reconciliation_paystack_items_day_kind_reference_payload_ha_key`: `CREATE UNIQUE INDEX reconciliation_paystack_items_day_kind_reference_payload_ha_key ON public.reconciliation_paystack_items USING btree (day, kind, reference, payload_hash)`
- `reconciliation_paystack_items_pkey`: `CREATE UNIQUE INDEX reconciliation_paystack_items_pkey ON public.reconciliation_paystack_items USING btree (id)`
- `reconciliation_paystack_items_reference_idx`: `CREATE INDEX reconciliation_paystack_items_reference_idx ON public.reconciliation_paystack_items USING btree (reference, fetched_at)`

## record_retention

| Column           | PostgreSQL type             | Nullable | Default |
| ---------------- | --------------------------- | -------- | ------- |
| id               | smallint                    | No       | —       |
| purge_after_days | smallint                    | No       | 30      |
| revision         | integer                     | No       | 1       |
| updated_at       | timestamp(3) with time zone | No       | now()   |
| updated_by_id    | uuid                        | Yes      | —       |

Relations and constraints:

- `record_retention_days`: `CHECK (purge_after_days = ANY (ARRAY[30, 60]))`
- `record_retention_id_check`: `CHECK (id = 1)`
- `record_retention_pkey`: `PRIMARY KEY (id)`
- `record_retention_updated_by_id_fkey`: `FOREIGN KEY (updated_by_id) REFERENCES users(id) ON UPDATE RESTRICT ON DELETE RESTRICT`

Indexes (including those backing primary/unique keys):

- `record_retention_pkey`: `CREATE UNIQUE INDEX record_retention_pkey ON public.record_retention USING btree (id)`
- `record_retention_updated_by_idx`: `CREATE INDEX record_retention_updated_by_idx ON public.record_retention USING btree (updated_by_id)`

## refund_request_lines

| Column      | PostgreSQL type | Nullable | Default |
| ----------- | --------------- | -------- | ------- |
| request_id  | uuid            | No       | —       |
| line_id     | uuid            | No       | —       |
| amount_kobo | bigint          | No       | —       |

Relations and constraints:

- `refund_request_lines_amount_kobo_check`: `CHECK (amount_kobo > 0)`
- `refund_request_lines_line_id_fkey`: `FOREIGN KEY (line_id) REFERENCES invoice_lines(id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `refund_request_lines_pkey`: `PRIMARY KEY (request_id, line_id)`
- `refund_request_lines_request_id_fkey`: `FOREIGN KEY (request_id) REFERENCES refund_requests(id) ON UPDATE RESTRICT ON DELETE RESTRICT`

Indexes (including those backing primary/unique keys):

- `refund_request_lines_line_idx`: `CREATE INDEX refund_request_lines_line_idx ON public.refund_request_lines USING btree (line_id)`
- `refund_request_lines_pkey`: `CREATE UNIQUE INDEX refund_request_lines_pkey ON public.refund_request_lines USING btree (request_id, line_id)`

## refund_requests

| Column                | PostgreSQL type             | Nullable | Default                                        |
| --------------------- | --------------------------- | -------- | ---------------------------------------------- |
| id                    | uuid                        | No       | —                                              |
| invoice_id            | uuid                        | No       | —                                              |
| requested_by_id       | uuid                        | No       | —                                              |
| reason                | character varying(24)       | No       | —                                              |
| note_ciphertext       | bytea                       | Yes      | —                                              |
| amount_kobo           | bigint                      | No       | —                                              |
| status                | character varying(12)       | No       | 'requested'::character varying                 |
| decided_by_id         | uuid                        | Yes      | —                                              |
| decided_at            | timestamp(3) with time zone | Yes      | —                                              |
| decision_ciphertext   | bytea                       | Yes      | —                                              |
| created_at            | timestamp(3) with time zone | No       | CURRENT_TIMESTAMP                              |
| first_approved_by_id  | uuid                        | Yes      | —                                              |
| first_approved_at     | timestamp(3) with time zone | Yes      | —                                              |
| first_note_ciphertext | bytea                       | Yes      | —                                              |
| number                | bigint                      | No       | nextval('refund_request_number_seq'::regclass) |
| ticket_id             | uuid                        | Yes      | —                                              |
| resubmits_id          | uuid                        | Yes      | —                                              |

Relations and constraints:

- `refund_requests_amount_kobo_check`: `CHECK (amount_kobo >= 1 AND amount_kobo <= '9007199254740991'::bigint)`
- `refund_requests_decided`: `CHECK ((status::text = 'requested'::text) = (decided_at IS NULL) AND (decided_at IS NULL) = (decided_by_id IS NULL))`
- `refund_requests_decided_by_id_fkey`: `FOREIGN KEY (decided_by_id) REFERENCES users(id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `refund_requests_first_approved_by_id_fkey`: `FOREIGN KEY (first_approved_by_id) REFERENCES users(id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `refund_requests_first_pair`: `CHECK ((first_approved_by_id IS NULL) = (first_approved_at IS NULL))`
- `refund_requests_invoice_id_fkey`: `FOREIGN KEY (invoice_id) REFERENCES invoices(id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `refund_requests_not_own`: `CHECK (status::text <> 'approved'::text OR decided_by_id IS NULL OR decided_by_id <> requested_by_id) NOT VALID`
- `refund_requests_number_key`: `UNIQUE (number)`
- `refund_requests_pkey`: `PRIMARY KEY (id)`
- `refund_requests_reason_check`: `CHECK (reason::text = ANY (ARRAY['not_as_described'::character varying, 'damaged'::character varying, 'missing_item'::character varying, 'duplicate_charge'::character varying, 'goodwill'::character varying, 'other'::character varying]::text[]))`
- `refund_requests_requested_by_id_fkey`: `FOREIGN KEY (requested_by_id) REFERENCES users(id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `refund_requests_resubmits_id_fkey`: `FOREIGN KEY (resubmits_id) REFERENCES refund_requests(id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `refund_requests_resubmits_key`: `UNIQUE (resubmits_id)`
- `refund_requests_status_check`: `CHECK (status::text = ANY (ARRAY['requested'::character varying, 'approved'::character varying, 'rejected'::character varying, 'sent_back'::character varying]::text[]))`
- `refund_requests_ticket_id_fkey`: `FOREIGN KEY (ticket_id) REFERENCES support_conversations(id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `refund_requests_two_people`: `CHECK (first_approved_by_id IS NULL OR decided_by_id IS NULL OR decided_by_id <> first_approved_by_id)`

Indexes (including those backing primary/unique keys):

- `refund_requests_created_scan_idx`: `CREATE INDEX refund_requests_created_scan_idx ON public.refund_requests USING btree (created_at, id)`
- `refund_requests_decided_by_idx`: `CREATE INDEX refund_requests_decided_by_idx ON public.refund_requests USING btree (decided_by_id)`
- `refund_requests_first_approved_by_idx`: `CREATE INDEX refund_requests_first_approved_by_idx ON public.refund_requests USING btree (first_approved_by_id)`
- `refund_requests_invoice_idx`: `CREATE INDEX refund_requests_invoice_idx ON public.refund_requests USING btree (invoice_id, created_at)`
- `refund_requests_number_key`: `CREATE UNIQUE INDEX refund_requests_number_key ON public.refund_requests USING btree (number)`
- `refund_requests_one_open`: `CREATE UNIQUE INDEX refund_requests_one_open ON public.refund_requests USING btree (invoice_id) WHERE ((status)::text = 'requested'::text)`
- `refund_requests_pkey`: `CREATE UNIQUE INDEX refund_requests_pkey ON public.refund_requests USING btree (id)`
- `refund_requests_queue_idx`: `CREATE INDEX refund_requests_queue_idx ON public.refund_requests USING btree (status, created_at, id)`
- `refund_requests_queue_recent_idx`: `CREATE INDEX refund_requests_queue_recent_idx ON public.refund_requests USING btree (created_at DESC, id DESC)`
- `refund_requests_requested_by_idx`: `CREATE INDEX refund_requests_requested_by_idx ON public.refund_requests USING btree (requested_by_id)`
- `refund_requests_resubmits_key`: `CREATE UNIQUE INDEX refund_requests_resubmits_key ON public.refund_requests USING btree (resubmits_id)`
- `refund_requests_ticket_idx`: `CREATE INDEX refund_requests_ticket_idx ON public.refund_requests USING btree (ticket_id)`

## relist_settings

| Column            | PostgreSQL type             | Nullable | Default           |
| ----------------- | --------------------------- | -------- | ----------------- |
| id                | smallint                    | No       | —                 |
| max_retries       | smallint                    | No       | 2                 |
| run_hours         | smallint                    | No       | 24                |
| price_cut_percent | smallint                    | No       | 0                 |
| revision          | integer                     | No       | 0                 |
| updated_at        | timestamp(3) with time zone | No       | CURRENT_TIMESTAMP |

Relations and constraints:

- `relist_settings_id_check`: `CHECK (id = 1)`
- `relist_settings_max_retries_check`: `CHECK (max_retries >= 0 AND max_retries <= 5)`
- `relist_settings_pkey`: `PRIMARY KEY (id)`
- `relist_settings_price_cut_percent_check`: `CHECK (price_cut_percent >= 0 AND price_cut_percent <= 50)`
- `relist_settings_revision_check`: `CHECK (revision >= 0 AND revision < 2147483647)`
- `relist_settings_run_hours_check`: `CHECK (run_hours >= 1 AND run_hours <= 168)`

Indexes (including those backing primary/unique keys):

- `relist_settings_pkey`: `CREATE UNIQUE INDEX relist_settings_pkey ON public.relist_settings USING btree (id)`

## report_buyer_daily

Materialised analytics read model; derived data only. Unique indexes support atomic concurrent refresh. No source records are changed.

| Column  | PostgreSQL type | Nullable | Default |
| ------- | --------------- | -------- | ------- |
| day     | date            | Yes      | —       |
| user_id | uuid            | Yes      | —       |
| bids    | bigint          | Yes      | —       |
| won     | bigint          | Yes      | —       |
| spend   | bigint          | Yes      | —       |

Relations and constraints:

Indexes (including those backing primary/unique keys):

- `report_buyer_daily_key_idx`: `CREATE UNIQUE INDEX report_buyer_daily_key_idx ON public.report_buyer_daily USING btree (day, user_id)`
- `report_buyer_daily_user_idx`: `CREATE INDEX report_buyer_daily_user_idx ON public.report_buyer_daily USING btree (user_id, day)`

## report_export_jobs

| Column          | PostgreSQL type             | Nullable | Default                     |
| --------------- | --------------------------- | -------- | --------------------------- |
| id              | uuid                        | No       | gen_random_uuid()           |
| requested_by_id | uuid                        | No       | —                           |
| idempotency_key | uuid                        | No       | —                           |
| kind            | character varying(12)       | No       | —                           |
| format          | character varying(8)        | No       | —                           |
| title           | character varying(160)      | No       | —                           |
| spec            | jsonb                       | No       | —                           |
| status          | character varying(12)       | No       | 'queued'::character varying |
| attempts        | integer                     | No       | 0                           |
| locked_until    | timestamp(3) with time zone | Yes      | —                           |
| row_count       | integer                     | Yes      | —                           |
| byte_size       | integer                     | Yes      | —                           |
| truncated       | boolean                     | No       | false                       |
| file_key        | character varying(200)      | Yes      | —                           |
| file_name       | character varying(160)      | Yes      | —                           |
| error           | character varying(240)      | Yes      | —                           |
| expires_at      | timestamp(3) with time zone | Yes      | —                           |
| created_at      | timestamp(3) with time zone | No       | now()                       |
| finished_at     | timestamp(3) with time zone | Yes      | —                           |
| made_with       | text[]                      | No       | ARRAY[]::text[]             |

Relations and constraints:

- `report_export_jobs_attempts_check`: `CHECK (attempts >= 0 AND attempts <= 3)`
- `report_export_jobs_byte_size_check`: `CHECK (byte_size >= 0)`
- `report_export_jobs_format_check`: `CHECK (format::text = ANY (ARRAY['xlsx'::character varying, 'csv'::character varying, 'pdf'::character varying]::text[]))`
- `report_export_jobs_kind_check`: `CHECK (kind::text = ANY (ARRAY['report'::character varying, 'custom'::character varying]::text[]))`
- `report_export_jobs_pkey`: `PRIMARY KEY (id)`
- `report_export_jobs_ready_file`: `CHECK (status::text <> 'ready'::text OR file_key IS NOT NULL AND file_name IS NOT NULL AND expires_at IS NOT NULL)`
- `report_export_jobs_requested_by_id_fkey`: `FOREIGN KEY (requested_by_id) REFERENCES users(id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `report_export_jobs_row_count_check`: `CHECK (row_count >= 0)`
- `report_export_jobs_status_check`: `CHECK (status::text = ANY (ARRAY['queued'::character varying, 'running'::character varying, 'ready'::character varying, 'failed'::character varying, 'expired'::character varying]::text[]))`

Indexes (including those backing primary/unique keys):

- `report_export_jobs_expiry_idx`: `CREATE INDEX report_export_jobs_expiry_idx ON public.report_export_jobs USING btree (expires_at)`
- `report_export_jobs_owner_idx`: `CREATE INDEX report_export_jobs_owner_idx ON public.report_export_jobs USING btree (requested_by_id, created_at DESC, id)`
- `report_export_jobs_pkey`: `CREATE UNIQUE INDEX report_export_jobs_pkey ON public.report_export_jobs USING btree (id)`
- `report_export_jobs_queue_idx`: `CREATE INDEX report_export_jobs_queue_idx ON public.report_export_jobs USING btree (status, created_at, id)`
- `report_export_jobs_request_key`: `CREATE UNIQUE INDEX report_export_jobs_request_key ON public.report_export_jobs USING btree (requested_by_id, idempotency_key)`

## report_intake_daily

Materialised analytics read model; derived data only. Unique indexes support atomic concurrent refresh. No source records are changed.

| Column      | PostgreSQL type | Nullable | Default |
| ----------- | --------------- | -------- | ------- |
| day         | date            | Yes      | —       |
| location_id | uuid            | Yes      | —       |
| category_id | uuid            | Yes      | —       |
| staff_id    | uuid            | Yes      | —       |
| lots        | bigint          | Yes      | —       |

Relations and constraints:

Indexes (including those backing primary/unique keys):

- `report_intake_daily_key_idx`: `CREATE UNIQUE INDEX report_intake_daily_key_idx ON public.report_intake_daily USING btree (day, location_id, category_id, staff_id)`

## report_lots_daily

Materialised analytics read model; derived data only. Unique indexes support atomic concurrent refresh. No source records are changed.

| Column      | PostgreSQL type | Nullable | Default |
| ----------- | --------------- | -------- | ------- |
| day         | date            | Yes      | —       |
| block       | smallint        | Yes      | —       |
| category_id | uuid            | Yes      | —       |
| location_id | uuid            | Yes      | —       |
| run_hours   | smallint        | Yes      | —       |
| closed      | bigint          | Yes      | —       |
| sold        | bigint          | Yes      | —       |
| gmv         | bigint          | Yes      | —       |
| retail_sold | bigint          | Yes      | —       |
| bids        | bigint          | Yes      | —       |

Relations and constraints:

Indexes (including those backing primary/unique keys):

- `report_lots_daily_category_idx`: `CREATE INDEX report_lots_daily_category_idx ON public.report_lots_daily USING btree (category_id, day)`
- `report_lots_daily_key_idx`: `CREATE UNIQUE INDEX report_lots_daily_key_idx ON public.report_lots_daily USING btree (day, block, category_id, location_id, run_hours)`
- `report_lots_daily_location_idx`: `CREATE INDEX report_lots_daily_location_idx ON public.report_lots_daily USING btree (location_id, day)`

## report_run_deliveries

| Column       | PostgreSQL type             | Nullable | Default |
| ------------ | --------------------------- | -------- | ------- |
| run_id       | uuid                        | No       | —       |
| recipient_id | uuid                        | No       | —       |
| status       | character varying(8)        | No       | —       |
| reason       | character varying(120)      | Yes      | —       |
| sent_at      | timestamp(3) with time zone | No       | now()   |

Relations and constraints:

- `report_run_deliveries_pkey`: `PRIMARY KEY (run_id, recipient_id)`
- `report_run_deliveries_recipient_id_fkey`: `FOREIGN KEY (recipient_id) REFERENCES report_schedule_recipients(id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `report_run_deliveries_run_id_fkey`: `FOREIGN KEY (run_id) REFERENCES report_runs(id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `report_run_deliveries_status_check`: `CHECK (status::text = ANY (ARRAY['sending'::character varying, 'sent'::character varying, 'skipped'::character varying, 'failed'::character varying]::text[]))`

Indexes (including those backing primary/unique keys):

- `report_run_deliveries_pkey`: `CREATE UNIQUE INDEX report_run_deliveries_pkey ON public.report_run_deliveries USING btree (run_id, recipient_id)`
- `report_run_deliveries_recipient_idx`: `CREATE INDEX report_run_deliveries_recipient_idx ON public.report_run_deliveries USING btree (recipient_id)`

## report_runs

| Column          | PostgreSQL type             | Nullable | Default                     |
| --------------- | --------------------------- | -------- | --------------------------- |
| id              | uuid                        | No       | gen_random_uuid()           |
| schedule_id     | uuid                        | No       | —                           |
| run_key         | character varying(80)       | No       | —                           |
| is_test         | boolean                     | No       | false                       |
| requested_by_id | uuid                        | Yes      | —                           |
| period_from     | date                        | No       | —                           |
| period_to       | date                        | No       | —                           |
| status          | character varying(12)       | No       | 'queued'::character varying |
| attempts        | integer                     | No       | 0                           |
| locked_until    | timestamp(3) with time zone | Yes      | —                           |
| error           | character varying(240)      | Yes      | —                           |
| created_at      | timestamp(3) with time zone | No       | now()                       |
| finished_at     | timestamp(3) with time zone | Yes      | —                           |

Relations and constraints:

- `report_runs_attempts_check`: `CHECK (attempts >= 0 AND attempts <= 3)`
- `report_runs_check`: `CHECK (period_to >= period_from)`
- `report_runs_pkey`: `PRIMARY KEY (id)`
- `report_runs_requested_by_id_fkey`: `FOREIGN KEY (requested_by_id) REFERENCES users(id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `report_runs_schedule_id_fkey`: `FOREIGN KEY (schedule_id) REFERENCES report_schedules(id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `report_runs_status_check`: `CHECK (status::text = ANY (ARRAY['queued'::character varying, 'running'::character varying, 'sent'::character varying, 'partly_sent'::character varying, 'failed'::character varying]::text[]))`

Indexes (including those backing primary/unique keys):

- `report_runs_key`: `CREATE UNIQUE INDEX report_runs_key ON public.report_runs USING btree (schedule_id, run_key)`
- `report_runs_pkey`: `CREATE UNIQUE INDEX report_runs_pkey ON public.report_runs USING btree (id)`
- `report_runs_queue_idx`: `CREATE INDEX report_runs_queue_idx ON public.report_runs USING btree (status, created_at, id)`
- `report_runs_schedule_idx`: `CREATE INDEX report_runs_schedule_idx ON public.report_runs USING btree (schedule_id, created_at DESC, id)`

## report_schedule_recipients

| Column           | PostgreSQL type             | Nullable | Default           |
| ---------------- | --------------------------- | -------- | ----------------- |
| id               | uuid                        | No       | gen_random_uuid() |
| schedule_id      | uuid                        | No       | —                 |
| user_id          | uuid                        | Yes      | —                 |
| email_ciphertext | bytea                       | Yes      | —                 |
| email_hash       | character varying(64)       | Yes      | —                 |
| added_by_id      | uuid                        | No       | —                 |
| removed_at       | timestamp(3) with time zone | Yes      | —                 |
| removed_reason   | character varying(16)       | Yes      | —                 |
| created_at       | timestamp(3) with time zone | No       | now()             |

Relations and constraints:

- `report_schedule_recipients_added_by_id_fkey`: `FOREIGN KEY (added_by_id) REFERENCES users(id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `report_schedule_recipients_one_kind`: `CHECK (user_id IS NOT NULL AND email_ciphertext IS NULL AND email_hash IS NULL OR user_id IS NULL AND email_ciphertext IS NOT NULL AND email_hash IS NOT NULL)`
- `report_schedule_recipients_pkey`: `PRIMARY KEY (id)`
- `report_schedule_recipients_removed_reason_check`: `CHECK (removed_reason::text = ANY (ARRAY['removed'::character varying, 'unsubscribed'::character varying]::text[]))`
- `report_schedule_recipients_schedule_id_fkey`: `FOREIGN KEY (schedule_id) REFERENCES report_schedules(id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `report_schedule_recipients_user_id_fkey`: `FOREIGN KEY (user_id) REFERENCES users(id) ON UPDATE RESTRICT ON DELETE RESTRICT`

Indexes (including those backing primary/unique keys):

- `report_schedule_recipients_email_key`: `CREATE UNIQUE INDEX report_schedule_recipients_email_key ON public.report_schedule_recipients USING btree (schedule_id, email_hash)`
- `report_schedule_recipients_pkey`: `CREATE UNIQUE INDEX report_schedule_recipients_pkey ON public.report_schedule_recipients USING btree (id)`
- `report_schedule_recipients_user_key`: `CREATE UNIQUE INDEX report_schedule_recipients_user_key ON public.report_schedule_recipients USING btree (schedule_id, user_id)`

## report_schedules

| Column        | PostgreSQL type             | Nullable | Default                     |
| ------------- | --------------------------- | -------- | --------------------------- |
| id            | uuid                        | No       | gen_random_uuid()           |
| created_by_id | uuid                        | No       | —                           |
| report        | character varying(24)       | No       | —                           |
| query         | jsonb                       | No       | —                           |
| formats       | text[]                      | No       | —                           |
| frequency     | character varying(8)        | No       | —                           |
| send_hour     | smallint                    | No       | —                           |
| weekday       | smallint                    | Yes      | —                           |
| month_day     | smallint                    | Yes      | —                           |
| status        | character varying(8)        | No       | 'active'::character varying |
| paused_reason | character varying(200)      | Yes      | —                           |
| next_run_at   | timestamp(3) with time zone | No       | —                           |
| last_run_at   | timestamp(3) with time zone | Yes      | —                           |
| last_status   | character varying(12)       | Yes      | —                           |
| created_at    | timestamp(3) with time zone | No       | now()                       |
| updated_at    | timestamp(3) with time zone | No       | now()                       |

Relations and constraints:

- `report_schedules_created_by_id_fkey`: `FOREIGN KEY (created_by_id) REFERENCES users(id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `report_schedules_formats_check`: `CHECK (cardinality(formats) >= 1 AND cardinality(formats) <= 2 AND formats <@ ARRAY['pdf'::text, 'xlsx'::text])`
- `report_schedules_frequency_check`: `CHECK (frequency::text = ANY (ARRAY['daily'::character varying, 'weekly'::character varying, 'monthly'::character varying]::text[]))`
- `report_schedules_last_status_check`: `CHECK (last_status::text = ANY (ARRAY['sent'::character varying, 'partly_sent'::character varying, 'failed'::character varying]::text[]))`
- `report_schedules_month_day_check`: `CHECK (month_day >= 1 AND month_day <= 28)`
- `report_schedules_pkey`: `PRIMARY KEY (id)`
- `report_schedules_send_hour_check`: `CHECK (send_hour >= 0 AND send_hour <= 23)`
- `report_schedules_status_check`: `CHECK (status::text = ANY (ARRAY['active'::character varying, 'paused'::character varying, 'deleted'::character varying]::text[]))`
- `report_schedules_timing`: `CHECK (frequency::text = 'daily'::text AND weekday IS NULL AND month_day IS NULL OR frequency::text = 'weekly'::text AND weekday IS NOT NULL AND month_day IS NULL OR frequency::text = 'monthly'::text AND weekday IS NULL AND month_day IS NOT NULL)`
- `report_schedules_weekday_check`: `CHECK (weekday >= 1 AND weekday <= 7)`

Indexes (including those backing primary/unique keys):

- `report_schedules_due_idx`: `CREATE INDEX report_schedules_due_idx ON public.report_schedules USING btree (status, next_run_at)`
- `report_schedules_list_idx`: `CREATE INDEX report_schedules_list_idx ON public.report_schedules USING btree (created_at DESC, id)`
- `report_schedules_pkey`: `CREATE UNIQUE INDEX report_schedules_pkey ON public.report_schedules USING btree (id)`

## risk_account_states

| Column                   | PostgreSQL type             | Nullable | Default           |
| ------------------------ | --------------------------- | -------- | ----------------- |
| user_id                  | uuid                        | No       | —                 |
| watched_at               | timestamp(3) with time zone | Yes      | —                 |
| watched_by_id            | uuid                        | Yes      | —                 |
| watch_note               | text                        | Yes      | —                 |
| withdrawals_held_at      | timestamp(3) with time zone | Yes      | —                 |
| withdrawals_held_reason  | text                        | Yes      | —                 |
| withdrawals_held_flag_id | uuid                        | Yes      | —                 |
| suspended_by_rule        | character varying(40)       | Yes      | —                 |
| updated_at               | timestamp(3) with time zone | No       | CURRENT_TIMESTAMP |

Relations and constraints:

- `risk_account_states_pkey`: `PRIMARY KEY (user_id)`
- `risk_account_states_suspended_by_rule_fkey`: `FOREIGN KEY (suspended_by_rule) REFERENCES risk_rules(key) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `risk_account_states_user_id_fkey`: `FOREIGN KEY (user_id) REFERENCES users(id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `risk_account_states_watched_by_id_fkey`: `FOREIGN KEY (watched_by_id) REFERENCES users(id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `risk_account_states_withdrawals_held_flag_id_fkey`: `FOREIGN KEY (withdrawals_held_flag_id) REFERENCES risk_flags(id) ON UPDATE RESTRICT ON DELETE RESTRICT`

Indexes (including those backing primary/unique keys):

- `risk_account_states_pkey`: `CREATE UNIQUE INDEX risk_account_states_pkey ON public.risk_account_states USING btree (user_id)`
- `risk_account_states_watched_idx`: `CREATE INDEX risk_account_states_watched_idx ON public.risk_account_states USING btree (watched_at DESC, user_id) WHERE (watched_at IS NOT NULL)`

## risk_flags

| Column              | PostgreSQL type             | Nullable | Default                   |
| ------------------- | --------------------------- | -------- | ------------------------- |
| id                  | uuid                        | No       | gen_random_uuid()         |
| user_id             | uuid                        | No       | —                         |
| rule_key            | character varying(40)       | No       | —                         |
| severity            | character varying(8)        | No       | —                         |
| status              | character varying(12)       | No       | 'open'::character varying |
| auto_action         | character varying(20)       | No       | 'none'::character varying |
| dedupe_key          | character varying(240)      | No       | —                         |
| related_user_ids    | uuid[]                      | No       | '{}'::uuid[]              |
| withdrawal_id       | uuid                        | Yes      | —                         |
| evidence_ciphertext | bytea                       | No       | —                         |
| created_at          | timestamp(3) with time zone | No       | CURRENT_TIMESTAMP         |
| resolved_at         | timestamp(3) with time zone | Yes      | —                         |
| resolved_by_id      | uuid                        | Yes      | —                         |
| resolution_note     | text                        | Yes      | —                         |

Relations and constraints:

- `risk_flags_auto_action_check`: `CHECK (auto_action::text = ANY (ARRAY['none'::character varying, 'held'::character varying, 'suspended'::character varying]::text[]))`
- `risk_flags_check`: `CHECK ((status::text = 'open'::text) = (resolved_at IS NULL))`
- `risk_flags_dedupe_key_key`: `UNIQUE (dedupe_key)`
- `risk_flags_pkey`: `PRIMARY KEY (id)`
- `risk_flags_resolved_by_id_fkey`: `FOREIGN KEY (resolved_by_id) REFERENCES users(id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `risk_flags_rule_key_fkey`: `FOREIGN KEY (rule_key) REFERENCES risk_rules(key) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `risk_flags_severity_check`: `CHECK (severity::text = ANY (ARRAY['high'::character varying, 'medium'::character varying, 'low'::character varying]::text[]))`
- `risk_flags_status_check`: `CHECK (status::text = ANY (ARRAY['open'::character varying, 'dismissed'::character varying, 'actioned'::character varying]::text[]))`
- `risk_flags_user_id_fkey`: `FOREIGN KEY (user_id) REFERENCES users(id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `risk_flags_withdrawal_id_fkey`: `FOREIGN KEY (withdrawal_id) REFERENCES withdrawals(id) ON UPDATE RESTRICT ON DELETE RESTRICT`

Indexes (including those backing primary/unique keys):

- `risk_flags_dedupe_key_key`: `CREATE UNIQUE INDEX risk_flags_dedupe_key_key ON public.risk_flags USING btree (dedupe_key)`
- `risk_flags_pkey`: `CREATE UNIQUE INDEX risk_flags_pkey ON public.risk_flags USING btree (id)`
- `risk_flags_queue_idx`: `CREATE INDEX risk_flags_queue_idx ON public.risk_flags USING btree (status, severity, created_at DESC, id)`
- `risk_flags_rule_idx`: `CREATE INDEX risk_flags_rule_idx ON public.risk_flags USING btree (user_id, rule_key, created_at)`
- `risk_flags_user_idx`: `CREATE INDEX risk_flags_user_idx ON public.risk_flags USING btree (user_id, created_at DESC, id)`

## risk_rules

| Column        | PostgreSQL type             | Nullable | Default           |
| ------------- | --------------------------- | -------- | ----------------- |
| key           | character varying(40)       | No       | —                 |
| enabled       | boolean                     | No       | true              |
| severity      | character varying(8)        | No       | —                 |
| action        | character varying(20)       | No       | —                 |
| params        | jsonb                       | No       | '{}'::jsonb       |
| revision      | integer                     | No       | 0                 |
| updated_at    | timestamp(3) with time zone | No       | CURRENT_TIMESTAMP |
| updated_by_id | uuid                        | Yes      | —                 |

Relations and constraints:

- `risk_rules_action_check`: `CHECK (action::text = ANY (ARRAY['flag'::character varying, 'hold_withdrawals'::character varying, 'suspend'::character varying]::text[]))`
- `risk_rules_pkey`: `PRIMARY KEY (key)`
- `risk_rules_revision_check`: `CHECK (revision >= 0 AND revision < 2147483647)`
- `risk_rules_severity_check`: `CHECK (severity::text = ANY (ARRAY['high'::character varying, 'medium'::character varying, 'low'::character varying]::text[]))`
- `risk_rules_updated_by_id_fkey`: `FOREIGN KEY (updated_by_id) REFERENCES users(id) ON UPDATE RESTRICT ON DELETE RESTRICT`

Indexes (including those backing primary/unique keys):

- `risk_rules_pkey`: `CREATE UNIQUE INDEX risk_rules_pkey ON public.risk_rules USING btree (key)`

## risk_scan_cursors

| Column     | PostgreSQL type             | Nullable | Default           |
| ---------- | --------------------------- | -------- | ----------------- |
| source     | character varying(20)       | No       | —                 |
| last_at    | timestamp(3) with time zone | No       | —                 |
| last_id    | uuid                        | No       | —                 |
| updated_at | timestamp(3) with time zone | No       | CURRENT_TIMESTAMP |

Relations and constraints:

- `risk_scan_cursors_pkey`: `PRIMARY KEY (source)`
- `risk_scan_cursors_source_check`: `CHECK (source::text = ANY (ARRAY['sessions'::character varying, 'bids'::character varying, 'cancellations'::character varying, 'refunds'::character varying, 'disputes'::character varying]::text[]))`

Indexes (including those backing primary/unique keys):

- `risk_scan_cursors_pkey`: `CREATE UNIQUE INDEX risk_scan_cursors_pkey ON public.risk_scan_cursors USING btree (source)`

## saved_groups

| Column        | PostgreSQL type             | Nullable | Default           |
| ------------- | --------------------------- | -------- | ----------------- |
| id            | uuid                        | No       | gen_random_uuid() |
| name          | character varying(60)       | No       | —                 |
| filters       | jsonb                       | No       | —                 |
| created_by_id | uuid                        | No       | —                 |
| archived_at   | timestamp(3) with time zone | Yes      | —                 |
| created_at    | timestamp(3) with time zone | No       | now()             |

Relations and constraints:

- `saved_groups_created_by_id_fkey`: `FOREIGN KEY (created_by_id) REFERENCES users(id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `saved_groups_pkey`: `PRIMARY KEY (id)`

Indexes (including those backing primary/unique keys):

- `saved_groups_active_name_idx`: `CREATE UNIQUE INDEX saved_groups_active_name_idx ON public.saved_groups USING btree (lower((name)::text)) WHERE (archived_at IS NULL)`
- `saved_groups_pkey`: `CREATE UNIQUE INDEX saved_groups_pkey ON public.saved_groups USING btree (id)`

## saved_search_matches

| Column          | PostgreSQL type             | Nullable | Default |
| --------------- | --------------------------- | -------- | ------- |
| user_id         | uuid                        | No       | —       |
| lot_id          | uuid                        | No       | —       |
| saved_search_id | uuid                        | No       | —       |
| matched_at      | timestamp(3) with time zone | No       | now()   |
| emailed_at      | timestamp(3) with time zone | Yes      | —       |
| seen_at         | timestamp(3) with time zone | Yes      | —       |

Relations and constraints:

- `saved_search_matches_lot_id_fkey`: `FOREIGN KEY (lot_id) REFERENCES lots(id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `saved_search_matches_pkey`: `PRIMARY KEY (user_id, lot_id)`
- `saved_search_matches_saved_search_id_fkey`: `FOREIGN KEY (saved_search_id) REFERENCES buyer_saved_searches(id) ON UPDATE RESTRICT ON DELETE CASCADE`
- `saved_search_matches_user_id_fkey`: `FOREIGN KEY (user_id) REFERENCES users(id) ON UPDATE RESTRICT ON DELETE RESTRICT`

Indexes (including those backing primary/unique keys):

- `saved_search_matches_digest_idx`: `CREATE INDEX saved_search_matches_digest_idx ON public.saved_search_matches USING btree (user_id, matched_at) WHERE (emailed_at IS NULL)`
- `saved_search_matches_lot_idx`: `CREATE INDEX saved_search_matches_lot_idx ON public.saved_search_matches USING btree (lot_id)`
- `saved_search_matches_pkey`: `CREATE UNIQUE INDEX saved_search_matches_pkey ON public.saved_search_matches USING btree (user_id, lot_id)`
- `saved_search_matches_search_idx`: `CREATE INDEX saved_search_matches_search_idx ON public.saved_search_matches USING btree (saved_search_id, matched_at DESC, lot_id)`
- `saved_search_matches_unseen_idx`: `CREATE INDEX saved_search_matches_unseen_idx ON public.saved_search_matches USING btree (user_id, matched_at DESC, lot_id) WHERE (seen_at IS NULL)`

## saved_search_scans

| Column           | PostgreSQL type             | Nullable | Default |
| ---------------- | --------------------------- | -------- | ------- |
| lot_id           | uuid                        | No       | —       |
| schedule_version | integer                     | No       | —       |
| scanned_at       | timestamp(3) with time zone | No       | now()   |

Relations and constraints:

- `saved_search_scans_lot_id_fkey`: `FOREIGN KEY (lot_id) REFERENCES lots(id) ON UPDATE RESTRICT ON DELETE CASCADE`
- `saved_search_scans_pkey`: `PRIMARY KEY (lot_id)`

Indexes (including those backing primary/unique keys):

- `saved_search_scans_pkey`: `CREATE UNIQUE INDEX saved_search_scans_pkey ON public.saved_search_scans USING btree (lot_id)`

## search_index_jobs

| Column          | PostgreSQL type             | Nullable | Default                                        |
| --------------- | --------------------------- | -------- | ---------------------------------------------- |
| lot_id          | uuid                        | No       | —                                              |
| version         | bigint                      | No       | nextval('search_index_revision_seq'::regclass) |
| applied_version | bigint                      | No       | 0                                              |
| updated_at      | timestamp(3) with time zone | No       | now()                                          |

Relations and constraints:

- `search_index_jobs_lot_id_fkey`: `FOREIGN KEY (lot_id) REFERENCES lots(id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `search_index_jobs_pkey`: `PRIMARY KEY (lot_id)`
- `search_index_jobs_version_check`: `CHECK (version > 0 AND applied_version >= 0 AND applied_version <= version)`

Indexes (including those backing primary/unique keys):

- `search_index_jobs_pending_idx`: `CREATE INDEX search_index_jobs_pending_idx ON public.search_index_jobs USING btree (version) WHERE (version > applied_version)`
- `search_index_jobs_pkey`: `CREATE UNIQUE INDEX search_index_jobs_pkey ON public.search_index_jobs USING btree (lot_id)`

## service_notice

| Column     | PostgreSQL type             | Nullable | Default                   |
| ---------- | --------------------------- | -------- | ------------------------- |
| id         | smallint                    | No       | —                         |
| message    | character varying(160)      | Yes      | —                         |
| tone       | character varying(8)        | No       | 'info'::character varying |
| ends_at    | timestamp(3) with time zone | Yes      | —                         |
| revision   | integer                     | No       | 0                         |
| updated_at | timestamp(3) with time zone | No       | CURRENT_TIMESTAMP         |

Relations and constraints:

- `service_notice_id_check`: `CHECK (id = 1)`
- `service_notice_message_has_end`: `CHECK ((message IS NULL) = (ends_at IS NULL))`
- `service_notice_message_length`: `CHECK (message IS NULL OR char_length(message::text) >= 1 AND char_length(message::text) <= 160)`
- `service_notice_pkey`: `PRIMARY KEY (id)`
- `service_notice_revision_check`: `CHECK (revision >= 0 AND revision < 2147483647)`
- `service_notice_tone_check`: `CHECK (tone::text = ANY (ARRAY['info'::character varying, 'warning'::character varying]::text[]))`

Indexes (including those backing primary/unique keys):

- `service_notice_pkey`: `CREATE UNIQUE INDEX service_notice_pkey ON public.service_notice USING btree (id)`

## session_risk_events

| Column     | PostgreSQL type             | Nullable | Default               |
| ---------- | --------------------------- | -------- | --------------------- |
| id         | uuid                        | No       | gen_random_uuid()     |
| family_id  | uuid                        | No       | —                     |
| user_id    | uuid                        | No       | —                     |
| audience   | character varying(8)        | No       | —                     |
| kind       | character varying(24)       | No       | —                     |
| points     | integer                     | No       | —                     |
| score      | integer                     | No       | —                     |
| outcome    | character varying(8)        | No       | —                     |
| enforced   | boolean                     | No       | —                     |
| detail     | character varying(120)      | No       | ''::character varying |
| place      | character varying(80)       | No       | ''::character varying |
| created_at | timestamp(3) with time zone | No       | now()                 |

Relations and constraints:

- `session_risk_events_audience`: `CHECK (audience::text = ANY (ARRAY['staff'::character varying, 'buyer'::character varying]::text[]))`
- `session_risk_events_kind`: `CHECK (kind::text = ANY (ARRAY['impossible-travel'::character varying, 'browser-changed'::character varying, 'refused-pages'::character varying, 'many-exports'::character varying, 'many-profiles'::character varying, 'failed-confirmation'::character varying, 'risky-withdrawal'::character varying]::text[]))`
- `session_risk_events_outcome`: `CHECK (outcome::text = ANY (ARRAY['none'::character varying, 'confirm'::character varying, 'end'::character varying, 'review'::character varying]::text[]))`
- `session_risk_events_pkey`: `PRIMARY KEY (id)`
- `session_risk_events_points`: `CHECK (points >= 0 AND score >= points)`
- `session_risk_events_user_id_fkey`: `FOREIGN KEY (user_id) REFERENCES users(id) ON UPDATE RESTRICT ON DELETE RESTRICT`

Indexes (including those backing primary/unique keys):

- `session_risk_events_family_idx`: `CREATE INDEX session_risk_events_family_idx ON public.session_risk_events USING btree (family_id, created_at DESC)`
- `session_risk_events_pkey`: `CREATE UNIQUE INDEX session_risk_events_pkey ON public.session_risk_events USING btree (id)`
- `session_risk_events_recent_idx`: `CREATE INDEX session_risk_events_recent_idx ON public.session_risk_events USING btree (created_at DESC, id)`
- `session_risk_events_user_idx`: `CREATE INDEX session_risk_events_user_idx ON public.session_risk_events USING btree (user_id, created_at DESC, id)`

## session_risk_states

| Column          | PostgreSQL type             | Nullable | Default |
| --------------- | --------------------------- | -------- | ------- |
| family_id       | uuid                        | No       | —       |
| user_id         | uuid                        | No       | —       |
| country         | character varying(2)        | Yes      | —       |
| country_at      | timestamp(3) with time zone | Yes      | —       |
| device_label    | character varying(80)       | Yes      | —       |
| settled_at      | timestamp(3) with time zone | Yes      | —       |
| settled_country | character varying(2)        | Yes      | —       |
| settled_device  | character varying(80)       | Yes      | —       |
| created_at      | timestamp(3) with time zone | No       | now()   |

Relations and constraints:

- `session_risk_states_pkey`: `PRIMARY KEY (family_id)`
- `session_risk_states_user_id_fkey`: `FOREIGN KEY (user_id) REFERENCES users(id) ON UPDATE RESTRICT ON DELETE RESTRICT`

Indexes (including those backing primary/unique keys):

- `session_risk_states_pkey`: `CREATE UNIQUE INDEX session_risk_states_pkey ON public.session_risk_states USING btree (family_id)`
- `session_risk_states_user_idx`: `CREATE INDEX session_risk_states_user_idx ON public.session_risk_states USING btree (user_id, country_at DESC)`

## staff_actions

| Column            | PostgreSQL type             | Nullable | Default           |
| ----------------- | --------------------------- | -------- | ----------------- |
| id                | uuid                        | No       | —                 |
| actor_id          | uuid                        | No       | —                 |
| hash              | character varying(64)       | No       | —                 |
| result_ciphertext | bytea                       | No       | —                 |
| created_at        | timestamp(3) with time zone | No       | CURRENT_TIMESTAMP |

Relations and constraints:

- `staff_actions_actor_id_fkey`: `FOREIGN KEY (actor_id) REFERENCES users(id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `staff_actions_pkey`: `PRIMARY KEY (id)`

Indexes (including those backing primary/unique keys):

- `staff_actions_actor_id_created_at_id_idx`: `CREATE INDEX staff_actions_actor_id_created_at_id_idx ON public.staff_actions USING btree (actor_id, created_at, id)`
- `staff_actions_pkey`: `CREATE UNIQUE INDEX staff_actions_pkey ON public.staff_actions USING btree (id)`

## staff_activity_events

| Column           | PostgreSQL type             | Nullable | Default           |
| ---------------- | --------------------------- | -------- | ----------------- |
| id               | uuid                        | No       | gen_random_uuid() |
| source_key       | character varying(240)      | No       | —                 |
| kind             | character varying(40)       | No       | —                 |
| entity_id        | uuid                        | No       | —                 |
| recipient_cursor | uuid                        | Yes      | —                 |
| created_at       | timestamp(3) with time zone | No       | now()             |
| processed_at     | timestamp(3) with time zone | Yes      | —                 |

Relations and constraints:

- `staff_activity_events_kind_check`: `CHECK (kind::text = ANY (ARRAY['withdrawal.review'::character varying, 'bid-cancellation.review'::character varying, 'support.open'::character varying, 'support.reply'::character varying, 'sale.completed'::character varying, 'workspace.changed'::character varying, 'bidding.paused'::character varying, 'bidding.resumed'::character varying, 'risk.flag'::character varying, 'email-group.review'::character varying, 'system.disk'::character varying, 'expense.review'::character varying, 'reconciliation.exceptions'::character varying, 'ledger.integrity'::character varying, 'refund.review'::character varying, 'withdrawal.failed'::character varying, 'payouts.low_balance'::character varying, 'reconciliation.failed'::character varying, 'reconciliation.weekly'::character varying, 'support.sla'::character varying, 'system.backup'::character varying, 'security.session'::character varying]::text[]))`
- `staff_activity_events_pkey`: `PRIMARY KEY (id)`
- `staff_activity_events_source_key_key`: `UNIQUE (source_key)`

Indexes (including those backing primary/unique keys):

- `staff_activity_events_pkey`: `CREATE UNIQUE INDEX staff_activity_events_pkey ON public.staff_activity_events USING btree (id)`
- `staff_activity_events_source_key_key`: `CREATE UNIQUE INDEX staff_activity_events_source_key_key ON public.staff_activity_events USING btree (source_key)`
- `staff_activity_pending_idx`: `CREATE INDEX staff_activity_pending_idx ON public.staff_activity_events USING btree (processed_at, created_at, id)`
- `staff_activity_priority_idx`: `CREATE INDEX staff_activity_priority_idx ON public.staff_activity_events USING btree ((
CASE
WHEN ((kind)::text = 'workspace.changed'::text) THEN 1
ELSE 0
END), created_at, id) WHERE (processed_at IS NULL)`

## staff_credentials

| Column                 | PostgreSQL type             | Nullable | Default           |
| ---------------------- | --------------------------- | -------- | ----------------- |
| user_id                | uuid                        | No       | —                 |
| password_hash          | text                        | No       | —                 |
| totp_secret_ciphertext | bytea                       | Yes      | —                 |
| last_counter           | bigint                      | Yes      | —                 |
| created_at             | timestamp(3) with time zone | No       | CURRENT_TIMESTAMP |
| failed_attempts        | integer                     | No       | 0                 |
| locked_until           | timestamp(3) with time zone | Yes      | —                 |
| password_changed_at    | timestamp(3) with time zone | Yes      | —                 |
| two_step_due_at        | timestamp(3) with time zone | Yes      | —                 |
| lock_level             | integer                     | No       | 0                 |
| last_failed_at         | timestamp(3) with time zone | Yes      | —                 |

Relations and constraints:

- `staff_credentials_failed_attempts_range`: `CHECK (failed_attempts >= 0 AND failed_attempts <= 5)`
- `staff_credentials_last_counter_check`: `CHECK (last_counter >= 0)`
- `staff_credentials_lock_level_range`: `CHECK (lock_level >= 0 AND lock_level <= 3)`
- `staff_credentials_pkey`: `PRIMARY KEY (user_id)`
- `staff_credentials_user_id_fkey`: `FOREIGN KEY (user_id) REFERENCES users(id) ON UPDATE RESTRICT ON DELETE RESTRICT`

Indexes (including those backing primary/unique keys):

- `staff_credentials_pkey`: `CREATE UNIQUE INDEX staff_credentials_pkey ON public.staff_credentials USING btree (user_id)`

## staff_invitations

| Column            | PostgreSQL type             | Nullable | Default           |
| ----------------- | --------------------------- | -------- | ----------------- |
| id                | uuid                        | No       | gen_random_uuid() |
| user_id           | uuid                        | No       | —                 |
| token_hash        | character varying(64)       | No       | —                 |
| secret_ciphertext | bytea                       | No       | —                 |
| expires_at        | timestamp(3) with time zone | No       | —                 |
| used_at           | timestamp(3) with time zone | Yes      | —                 |
| attempts          | integer                     | No       | 0                 |

Relations and constraints:

- `staff_invitation_attempts`: `CHECK (attempts >= 0 AND attempts <= 5)`
- `staff_invitations_pkey`: `PRIMARY KEY (id)`
- `staff_invitations_user_id_fkey`: `FOREIGN KEY (user_id) REFERENCES users(id) ON UPDATE RESTRICT ON DELETE RESTRICT`

Indexes (including those backing primary/unique keys):

- `staff_invitations_pkey`: `CREATE UNIQUE INDEX staff_invitations_pkey ON public.staff_invitations USING btree (id)`
- `staff_invitations_token_hash_key`: `CREATE UNIQUE INDEX staff_invitations_token_hash_key ON public.staff_invitations USING btree (token_hash)`
- `staff_invitations_user_id_expires_at_id_idx`: `CREATE INDEX staff_invitations_user_id_expires_at_id_idx ON public.staff_invitations USING btree (user_id, expires_at, id)`

## staff_lot_views

| Column     | PostgreSQL type             | Nullable | Default           |
| ---------- | --------------------------- | -------- | ----------------- |
| id         | uuid                        | No       | gen_random_uuid() |
| user_id    | uuid                        | No       | —                 |
| name       | character varying(40)       | No       | —                 |
| query      | jsonb                       | No       | —                 |
| sort_order | integer                     | No       | 0                 |
| created_at | timestamp(3) with time zone | No       | CURRENT_TIMESTAMP |

Relations and constraints:

- `staff_lot_views_pkey`: `PRIMARY KEY (id)`
- `staff_lot_views_user_id_fkey`: `FOREIGN KEY (user_id) REFERENCES users(id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `staff_lot_views_user_id_name_key`: `UNIQUE (user_id, name)`

Indexes (including those backing primary/unique keys):

- `staff_lot_views_pkey`: `CREATE UNIQUE INDEX staff_lot_views_pkey ON public.staff_lot_views USING btree (id)`
- `staff_lot_views_user_id_name_key`: `CREATE UNIQUE INDEX staff_lot_views_user_id_name_key ON public.staff_lot_views USING btree (user_id, name)`
- `staff_lot_views_user_idx`: `CREATE INDEX staff_lot_views_user_idx ON public.staff_lot_views USING btree (user_id, sort_order, id)`

## staff_memberships

| Column  | PostgreSQL type | Nullable | Default |
| ------- | --------------- | -------- | ------- |
| user_id | uuid            | No       | —       |
| role_id | uuid            | No       | —       |

Relations and constraints:

- `staff_memberships_pkey`: `PRIMARY KEY (user_id)`
- `staff_memberships_role_id_fkey`: `FOREIGN KEY (role_id) REFERENCES staff_roles(id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `staff_memberships_user_id_fkey`: `FOREIGN KEY (user_id) REFERENCES users(id) ON UPDATE RESTRICT ON DELETE RESTRICT`

Indexes (including those backing primary/unique keys):

- `staff_memberships_pkey`: `CREATE UNIQUE INDEX staff_memberships_pkey ON public.staff_memberships USING btree (user_id)`
- `staff_memberships_role_id_user_id_idx`: `CREATE INDEX staff_memberships_role_id_user_id_idx ON public.staff_memberships USING btree (role_id, user_id)`

## staff_password_resets

| Column          | PostgreSQL type             | Nullable | Default           |
| --------------- | --------------------------- | -------- | ----------------- |
| id              | uuid                        | No       | gen_random_uuid() |
| user_id         | uuid                        | No       | —                 |
| token_hash      | character varying(64)       | No       | —                 |
| requested_by_id | uuid                        | Yes      | —                 |
| expires_at      | timestamp(3) with time zone | No       | —                 |
| used_at         | timestamp(3) with time zone | Yes      | —                 |
| attempts        | integer                     | No       | 0                 |
| created_at      | timestamp(3) with time zone | No       | now()             |

Relations and constraints:

- `staff_password_resets_attempts_range`: `CHECK (attempts >= 0 AND attempts <= 5)`
- `staff_password_resets_pkey`: `PRIMARY KEY (id)`
- `staff_password_resets_requested_by_id_fkey`: `FOREIGN KEY (requested_by_id) REFERENCES users(id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `staff_password_resets_token_hash_key`: `UNIQUE (token_hash)`
- `staff_password_resets_user_id_fkey`: `FOREIGN KEY (user_id) REFERENCES users(id) ON UPDATE RESTRICT ON DELETE RESTRICT`

Indexes (including those backing primary/unique keys):

- `staff_password_resets_pkey`: `CREATE UNIQUE INDEX staff_password_resets_pkey ON public.staff_password_resets USING btree (id)`
- `staff_password_resets_token_hash_key`: `CREATE UNIQUE INDEX staff_password_resets_token_hash_key ON public.staff_password_resets USING btree (token_hash)`
- `staff_password_resets_user_idx`: `CREATE INDEX staff_password_resets_user_idx ON public.staff_password_resets USING btree (user_id, expires_at, id)`

## staff_refunds

| Column            | PostgreSQL type             | Nullable | Default           |
| ----------------- | --------------------------- | -------- | ----------------- |
| id                | uuid                        | No       | gen_random_uuid() |
| invoice_id        | uuid                        | No       | —                 |
| actor_id          | uuid                        | No       | —                 |
| amount_kobo       | bigint                      | No       | —                 |
| reason_ciphertext | bytea                       | No       | —                 |
| created_at        | timestamp(3) with time zone | No       | CURRENT_TIMESTAMP |
| fee_kobo          | bigint                      | No       | 0                 |
| request_id        | uuid                        | Yes      | —                 |
| hammer_kobo       | bigint                      | Yes      | —                 |

Relations and constraints:

- `staff_refund_fee`: `CHECK (fee_kobo >= 0 AND fee_kobo <= amount_kobo)`
- `staff_refund_hammer`: `CHECK (hammer_kobo IS NULL OR hammer_kobo >= 0 AND hammer_kobo <= amount_kobo)`
- `staff_refund_positive`: `CHECK (amount_kobo > 0)`
- `staff_refunds_actor_id_fkey`: `FOREIGN KEY (actor_id) REFERENCES users(id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `staff_refunds_invoice_id_fkey`: `FOREIGN KEY (invoice_id) REFERENCES invoices(id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `staff_refunds_pkey`: `PRIMARY KEY (id)`
- `staff_refunds_request_id_fkey`: `FOREIGN KEY (request_id) REFERENCES refund_requests(id) ON UPDATE RESTRICT ON DELETE RESTRICT`

Indexes (including those backing primary/unique keys):

- `staff_refunds_created_at_id_idx`: `CREATE INDEX staff_refunds_created_at_id_idx ON public.staff_refunds USING btree (created_at, id)`
- `staff_refunds_invoice_idx`: `CREATE INDEX staff_refunds_invoice_idx ON public.staff_refunds USING btree (invoice_id, created_at)`
- `staff_refunds_pkey`: `CREATE UNIQUE INDEX staff_refunds_pkey ON public.staff_refunds USING btree (id)`
- `staff_refunds_request_id_key`: `CREATE UNIQUE INDEX staff_refunds_request_id_key ON public.staff_refunds USING btree (request_id)`

## staff_roles

| Column        | PostgreSQL type             | Nullable | Default           |
| ------------- | --------------------------- | -------- | ----------------- |
| id            | uuid                        | No       | gen_random_uuid() |
| name          | character varying(80)       | No       | —                 |
| key           | character varying(80)       | No       | —                 |
| permissions   | text[]                      | No       | —                 |
| built_in      | boolean                     | No       | false             |
| revision      | integer                     | No       | 1                 |
| archived_at   | timestamp(3) with time zone | Yes      | —                 |
| created_by_id | uuid                        | Yes      | —                 |
| created_at    | timestamp(3) with time zone | No       | CURRENT_TIMESTAMP |
| updated_at    | timestamp(3) with time zone | No       | CURRENT_TIMESTAMP |

Relations and constraints:

- `staff_role_permissions`: `CHECK (permissions <@ ARRAY['dashboard.view'::text, 'inventory.read'::text, 'inventory.write'::text, 'auctions.manage'::text, 'pickup.manage'::text, 'buyers.read'::text, 'buyers.manage'::text, 'support.manage'::text, 'finance.read'::text, 'refunds.manage'::text, 'withdrawals.manage'::text, 'wallet.manage'::text, 'fees.manage'::text, 'bids.cancel'::text, 'audit.read'::text, 'records.archive'::text, 'staff.manage'::text, 'records.purge'::text, 'setup.manage'::text, 'setup.read'::text, 'bids.read'::text, 'storage.manage'::text, 'storage.adjust'::text, 'lots.relist'::text, 'lots.delete'::text, 'batches.read'::text, 'batches.receive'::text, 'batches.manage'::text, 'batches.costs'::text, 'suppliers.read'::text, 'suppliers.bank'::text, 'lots.cost'::text, 'invoices.read'::text, 'invoices.manage'::text, 'refunds.request'::text, 'company.manage'::text, 'risk.read'::text, 'risk.manage'::text, 'buyers.contact'::text, 'buyers.export'::text, 'buyers.email'::text, 'buyers.email_group'::text, 'buyers.email_approve'::text, 'email.templates'::text, 'expenses.read'::text, 'expenses.record'::text, 'expenses.approve'::text, 'expenses.budget'::text, 'reconciliation.manage'::text, 'wallets.read'::text, 'wallets.freeze'::text, 'support.lead'::text, 'reports.view'::text, 'reports.manage'::text, 'lots.control'::text, 'auctions.control_all'::text, 'buyers.names'::text, 'reconciliation.correct'::text, 'risk.rules'::text, 'ledger.check'::text, 'system.view'::text] AND revision > 0)`
- `staff_roles_created_by_id_fkey`: `FOREIGN KEY (created_by_id) REFERENCES users(id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `staff_roles_pkey`: `PRIMARY KEY (id)`

Indexes (including those backing primary/unique keys):

- `staff_roles_archived_at_created_at_id_idx`: `CREATE INDEX staff_roles_archived_at_created_at_id_idx ON public.staff_roles USING btree (archived_at, created_at, id)`
- `staff_roles_key_key`: `CREATE UNIQUE INDEX staff_roles_key_key ON public.staff_roles USING btree (key)`
- `staff_roles_pkey`: `CREATE UNIQUE INDEX staff_roles_pkey ON public.staff_roles USING btree (id)`

## staff_sign_ins

| Column          | PostgreSQL type             | Nullable | Default                   |
| --------------- | --------------------------- | -------- | ------------------------- |
| family_id       | uuid                        | No       | —                         |
| user_id         | uuid                        | No       | —                         |
| device_hash     | character varying(64)       | No       | —                         |
| device_label    | character varying(80)       | No       | —                         |
| ip_masked       | character varying(48)       | No       | —                         |
| method          | character varying(16)       | No       | —                         |
| new_device      | boolean                     | No       | false                     |
| created_at      | timestamp(3) with time zone | No       | now()                     |
| countries       | character varying(2)[]      | No       | '{}'::character varying[] |
| attention       | character varying(16)[]     | No       | '{}'::character varying[] |
| confirmed_until | timestamp(3) with time zone | Yes      | —                         |

Relations and constraints:

- `staff_sign_ins_device_hash_format`: `CHECK (device_hash::text ~ '^[a-f0-9]{64}$'::text)`
- `staff_sign_ins_method`: `CHECK (method::text = ANY (ARRAY['password'::character varying, 'password_totp'::character varying, 'recovery'::character varying]::text[]))`
- `staff_sign_ins_pkey`: `PRIMARY KEY (family_id)`
- `staff_sign_ins_user_id_fkey`: `FOREIGN KEY (user_id) REFERENCES users(id) ON UPDATE RESTRICT ON DELETE RESTRICT`

Indexes (including those backing primary/unique keys):

- `staff_sign_ins_device_idx`: `CREATE INDEX staff_sign_ins_device_idx ON public.staff_sign_ins USING btree (user_id, device_hash, created_at)`
- `staff_sign_ins_pkey`: `CREATE UNIQUE INDEX staff_sign_ins_pkey ON public.staff_sign_ins USING btree (family_id)`
- `staff_sign_ins_user_idx`: `CREATE INDEX staff_sign_ins_user_idx ON public.staff_sign_ins USING btree (user_id, created_at DESC, family_id)`

## strike_reasons

| Column        | PostgreSQL type             | Nullable | Default |
| ------------- | --------------------------- | -------- | ------- |
| code          | character varying(24)       | No       | —       |
| label         | character varying(60)       | No       | —       |
| position      | integer                     | No       | 0       |
| archived_at   | timestamp(3) with time zone | Yes      | —       |
| created_at    | timestamp(3) with time zone | No       | now()   |
| updated_at    | timestamp(3) with time zone | No       | now()   |
| updated_by_id | uuid                        | Yes      | —       |

Relations and constraints:

- `strike_reasons_code_check`: `CHECK (code::text ~ '^[a-z][a-z0-9_]{1,23}$'::text)`
- `strike_reasons_pkey`: `PRIMARY KEY (code)`
- `strike_reasons_updated_by_id_fkey`: `FOREIGN KEY (updated_by_id) REFERENCES users(id) ON UPDATE RESTRICT ON DELETE RESTRICT`

Indexes (including those backing primary/unique keys):

- `strike_reasons_active_label_idx`: `CREATE UNIQUE INDEX strike_reasons_active_label_idx ON public.strike_reasons USING btree (lower((label)::text)) WHERE (archived_at IS NULL)`
- `strike_reasons_pkey`: `CREATE UNIQUE INDEX strike_reasons_pkey ON public.strike_reasons USING btree (code)`

## strikes

| Column       | PostgreSQL type             | Nullable | Default           |
| ------------ | --------------------------- | -------- | ----------------- |
| id           | uuid                        | No       | gen_random_uuid() |
| user_id      | uuid                        | No       | —                 |
| issued_by_id | uuid                        | Yes      | —                 |
| reference    | character varying(160)      | No       | —                 |
| reason       | text                        | No       | —                 |
| created_at   | timestamp(3) with time zone | No       | CURRENT_TIMESTAMP |
| revoked_at   | timestamp(3) with time zone | Yes      | —                 |
| reason_code  | character varying(24)       | Yes      | —                 |

Relations and constraints:

- `strikes_issued_by_id_fkey`: `FOREIGN KEY (issued_by_id) REFERENCES users(id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `strikes_pkey`: `PRIMARY KEY (id)`
- `strikes_reason_code_fkey`: `FOREIGN KEY (reason_code) REFERENCES strike_reasons(code) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `strikes_user_id_fkey`: `FOREIGN KEY (user_id) REFERENCES users(id) ON UPDATE RESTRICT ON DELETE RESTRICT`

Indexes (including those backing primary/unique keys):

- `strikes_issued_by_id_id_idx`: `CREATE INDEX strikes_issued_by_id_id_idx ON public.strikes USING btree (issued_by_id, id)`
- `strikes_pkey`: `CREATE UNIQUE INDEX strikes_pkey ON public.strikes USING btree (id)`
- `strikes_reference_key`: `CREATE UNIQUE INDEX strikes_reference_key ON public.strikes USING btree (reference)`
- `strikes_user_id_revoked_at_created_at_id_idx`: `CREATE INDEX strikes_user_id_revoked_at_created_at_id_idx ON public.strikes USING btree (user_id, revoked_at, created_at, id)`

## suppliers

| Column             | PostgreSQL type             | Nullable | Default           |
| ------------------ | --------------------------- | -------- | ----------------- |
| id                 | uuid                        | No       | gen_random_uuid() |
| name               | character varying(120)      | No       | —                 |
| type               | character varying(24)       | No       | —                 |
| contact_name       | character varying(120)      | Yes      | —                 |
| phone              | character varying(20)       | Yes      | —                 |
| email              | character varying(200)      | Yes      | —                 |
| payment_terms      | character varying(120)      | Yes      | —                 |
| notes              | character varying(1000)     | Yes      | —                 |
| active             | boolean                     | No       | true              |
| created_at         | timestamp(3) with time zone | No       | now()             |
| updated_at         | timestamp(3) with time zone | No       | now()             |
| deleted_at         | timestamp(3) with time zone | Yes      | —                 |
| phone_ciphertext   | bytea                       | Yes      | —                 |
| address_ciphertext | bytea                       | Yes      | —                 |
| bank_ciphertext    | bytea                       | Yes      | —                 |
| usual_category_ids | uuid[]                      | No       | '{}'::uuid[]      |
| created_by_id      | uuid                        | Yes      | —                 |

Relations and constraints:

- `suppliers_created_by_id_fkey`: `FOREIGN KEY (created_by_id) REFERENCES users(id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `suppliers_pkey`: `PRIMARY KEY (id)`
- `suppliers_type_check`: `CHECK (type::text = ANY (ARRAY['marketplace_returns'::character varying, 'overseas_pallets'::character varying, 'retailer'::character varying, 'individual'::character varying]::text[]))`

Indexes (including those backing primary/unique keys):

- `suppliers_created_by_idx`: `CREATE INDEX suppliers_created_by_idx ON public.suppliers USING btree (created_by_id)`
- `suppliers_deleted_idx`: `CREATE INDEX suppliers_deleted_idx ON public.suppliers USING btree (deleted_at, id) WHERE (deleted_at IS NOT NULL)`
- `suppliers_name_key`: `CREATE UNIQUE INDEX suppliers_name_key ON public.suppliers USING btree (lower((name)::text))`
- `suppliers_order_idx`: `CREATE INDEX suppliers_order_idx ON public.suppliers USING btree (active, name, id)`
- `suppliers_pkey`: `CREATE UNIQUE INDEX suppliers_pkey ON public.suppliers USING btree (id)`

## support_agents

| Column           | PostgreSQL type             | Nullable | Default                      |
| ---------------- | --------------------------- | -------- | ---------------------------- |
| user_id          | uuid                        | No       | —                            |
| team_id          | uuid                        | No       | —                            |
| presence         | character varying(8)        | No       | 'offline'::character varying |
| chat_limit       | integer                     | No       | 4                            |
| sound            | boolean                     | No       | true                         |
| last_active_at   | timestamp(3) with time zone | Yes      | —                            |
| last_assigned_at | timestamp(3) with time zone | Yes      | —                            |
| updated_at       | timestamp(3) with time zone | No       | now()                        |
| title_count      | boolean                     | No       | true                         |

Relations and constraints:

- `support_agents_chat_limit_check`: `CHECK (chat_limit >= 1 AND chat_limit <= 20)`
- `support_agents_pkey`: `PRIMARY KEY (user_id)`
- `support_agents_presence_check`: `CHECK (presence::text = ANY (ARRAY['online'::character varying, 'away'::character varying, 'offline'::character varying]::text[]))`
- `support_agents_team_id_fkey`: `FOREIGN KEY (team_id) REFERENCES support_teams(id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `support_agents_user_id_fkey`: `FOREIGN KEY (user_id) REFERENCES users(id) ON UPDATE RESTRICT ON DELETE RESTRICT`

Indexes (including those backing primary/unique keys):

- `support_agents_pkey`: `CREATE UNIQUE INDEX support_agents_pkey ON public.support_agents USING btree (user_id)`
- `support_agents_team_presence_idx`: `CREATE INDEX support_agents_team_presence_idx ON public.support_agents USING btree (team_id, presence, last_assigned_at)`

## support_assistant_flows

| Column        | PostgreSQL type             | Nullable | Default     |
| ------------- | --------------------------- | -------- | ----------- |
| key           | character varying(16)       | No       | —           |
| enabled       | boolean                     | No       | true        |
| copy          | jsonb                       | No       | '{}'::jsonb |
| version       | integer                     | No       | 0           |
| updated_by_id | uuid                        | Yes      | —           |
| updated_at    | timestamp(3) with time zone | No       | now()       |

Relations and constraints:

- `support_assistant_flows_copy_check`: `CHECK (jsonb_typeof(copy) = 'object'::text)`
- `support_assistant_flows_key_check`: `CHECK (key::text = ANY (ARRAY['greeting'::character varying, 'topup'::character varying, 'pickup'::character varying, 'refund'::character varying, 'bidding'::character varying, 'account'::character varying, 'articles'::character varying]::text[]))`
- `support_assistant_flows_pkey`: `PRIMARY KEY (key)`
- `support_assistant_flows_updated_by_id_fkey`: `FOREIGN KEY (updated_by_id) REFERENCES users(id) ON UPDATE RESTRICT ON DELETE RESTRICT`

Indexes (including those backing primary/unique keys):

- `support_assistant_flows_pkey`: `CREATE UNIQUE INDEX support_assistant_flows_pkey ON public.support_assistant_flows USING btree (key)`

## support_attachments

| Column             | PostgreSQL type        | Nullable | Default                    |
| ------------------ | ---------------------- | -------- | -------------------------- |
| id                 | uuid                   | No       | gen_random_uuid()          |
| message_id         | uuid                   | No       | —                          |
| content_ciphertext | bytea                  | Yes      | —                          |
| object_key         | character varying(240) | Yes      | —                          |
| bytes              | integer                | No       | —                          |
| kind               | character varying(8)   | No       | 'image'::character varying |
| name_ciphertext    | bytea                  | Yes      | —                          |
| thumb_ciphertext   | bytea                  | Yes      | —                          |

Relations and constraints:

- `support_attachments_bytes_check`: `CHECK (bytes > 0 AND bytes <= CASE WHEN kind::text = 'pdf'::text THEN 5242880 ELSE 220000 END)`
- `support_attachments_check`: `CHECK ((content_ciphertext IS NULL) <> (object_key IS NULL))`
- `support_attachments_kind_check`: `CHECK (kind::text = ANY (ARRAY['image'::character varying, 'pdf'::character varying]::text[]))`
- `support_attachments_kind_fields`: `CHECK (kind::text = 'image'::text OR name_ciphertext IS NOT NULL AND thumb_ciphertext IS NULL)`
- `support_attachments_message_id_fkey`: `FOREIGN KEY (message_id) REFERENCES support_messages(id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `support_attachments_object_key_key`: `UNIQUE (object_key)`
- `support_attachments_pkey`: `PRIMARY KEY (id)`

Indexes (including those backing primary/unique keys):

- `support_attachments_message_id_id_idx`: `CREATE INDEX support_attachments_message_id_id_idx ON public.support_attachments USING btree (message_id, id)`
- `support_attachments_object_key_id_idx`: `CREATE INDEX support_attachments_object_key_id_idx ON public.support_attachments USING btree (object_key, id)`
- `support_attachments_object_key_key`: `CREATE UNIQUE INDEX support_attachments_object_key_key ON public.support_attachments USING btree (object_key)`
- `support_attachments_pkey`: `CREATE UNIQUE INDEX support_attachments_pkey ON public.support_attachments USING btree (id)`

## support_categories

| Column | PostgreSQL type       | Nullable | Default |
| ------ | --------------------- | -------- | ------- |
| key    | character varying(24) | No       | —       |
| label  | character varying(60) | No       | —       |
| sort   | integer               | No       | 0       |
| active | boolean               | No       | true    |

Relations and constraints:

- `support_categories_key_check`: `CHECK (key::text ~ '^[a-z][a-z0-9_]{1,23}$'::text)`
- `support_categories_label_check`: `CHECK (btrim(label::text) <> ''::text)`
- `support_categories_pkey`: `PRIMARY KEY (key)`

Indexes (including those backing primary/unique keys):

- `support_categories_pkey`: `CREATE UNIQUE INDEX support_categories_pkey ON public.support_categories USING btree (key)`

## support_conversations

| Column                          | PostgreSQL type             | Nullable | Default                                                 |
| ------------------------------- | --------------------------- | -------- | ------------------------------------------------------- |
| id                              | uuid                        | No       | gen_random_uuid()                                       |
| number                          | character varying(12)       | No       | —                                                       |
| buyer_id                        | uuid                        | Yes      | —                                                       |
| created_by_id                   | uuid                        | Yes      | —                                                       |
| assignee_id                     | uuid                        | Yes      | —                                                       |
| create_key                      | uuid                        | No       | —                                                       |
| request_hash                    | character varying(64)       | No       | —                                                       |
| subject_ciphertext              | bytea                       | No       | —                                                       |
| reference_ciphertext            | bytea                       | No       | —                                                       |
| topic                           | character varying(24)       | No       | —                                                       |
| status                          | character varying(24)       | No       | 'open'::character varying                               |
| mode                            | character varying(16)       | No       | 'assistant'::character varying                          |
| version                         | integer                     | No       | 0                                                       |
| created_at                      | timestamp(3) with time zone | No       | now()                                                   |
| updated_at                      | timestamp(3) with time zone | No       | now()                                                   |
| bid_cancellation_fee_consent_at | timestamp(3) with time zone | Yes      | —                                                       |
| state                           | character varying(16)       | No       | 'assistant'::character varying                          |
| ticket_no                       | bigint                      | No       | nextval('support_ticket_no_seq'::regclass)              |
| channel                         | character varying(12)       | No       | 'live_chat'::character varying                          |
| priority                        | character varying(8)        | No       | 'normal'::character varying                             |
| category_key                    | character varying(24)       | Yes      | —                                                       |
| team_id                         | uuid                        | Yes      | —                                                       |
| tags                            | character varying(32)[]     | No       | (ARRAY[]::character varying[])::character varying(32)[] |
| waiting_since                   | timestamp(3) with time zone | Yes      | —                                                       |
| handed_over_at                  | timestamp(3) with time zone | Yes      | —                                                       |
| sla_first_due_at                | timestamp(3) with time zone | Yes      | —                                                       |
| sla_next_due_at                 | timestamp(3) with time zone | Yes      | —                                                       |
| first_replied_at                | timestamp(3) with time zone | Yes      | —                                                       |
| solved_at                       | timestamp(3) with time zone | Yes      | —                                                       |
| closed_at                       | timestamp(3) with time zone | Yes      | —                                                       |
| snoozed_until                   | timestamp(3) with time zone | Yes      | —                                                       |
| last_message_at                 | timestamp(3) with time zone | No       | now()                                                   |
| sla_breached_at                 | timestamp(3) with time zone | Yes      | —                                                       |
| rating                          | smallint                    | Yes      | —                                                       |
| rating_comment_ciphertext       | bytea                       | Yes      | —                                                       |
| rated_at                        | timestamp(3) with time zone | Yes      | —                                                       |
| buyer_seen_sequence             | integer                     | Yes      | —                                                       |
| buyer_seen_at                   | timestamp(3) with time zone | Yes      | —                                                       |
| staff_seen_sequence             | integer                     | Yes      | —                                                       |
| staff_seen_at                   | timestamp(3) with time zone | Yes      | —                                                       |
| assistant_state                 | jsonb                       | No       | '{}'::jsonb                                             |
| notified_at                     | timestamp(3) with time zone | Yes      | —                                                       |
| anonymised_at                   | timestamp(3) with time zone | Yes      | —                                                       |

Relations and constraints:

- `support_conversations_assignee_id_fkey`: `FOREIGN KEY (assignee_id) REFERENCES users(id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `support_conversations_assistant_state_check`: `CHECK (jsonb_typeof(assistant_state) = 'object'::text)`
- `support_conversations_buyer_id_fkey`: `FOREIGN KEY (buyer_id) REFERENCES users(id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `support_conversations_buyer_seen_pair`: `CHECK ((buyer_seen_sequence IS NULL) = (buyer_seen_at IS NULL))`
- `support_conversations_buyer_seen_sequence_check`: `CHECK (buyer_seen_sequence >= 0)`
- `support_conversations_category_key_fkey`: `FOREIGN KEY (category_key) REFERENCES support_categories(key) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `support_conversations_channel_check`: `CHECK (channel::text = ANY (ARRAY['live_chat'::character varying, 'email'::character varying, 'ticket'::character varying]::text[]))`
- `support_conversations_closed`: `CHECK ((state::text = 'closed'::text) = (closed_at IS NOT NULL))`
- `support_conversations_created_by_id_create_key_key`: `UNIQUE (created_by_id, create_key)`
- `support_conversations_created_by_id_fkey`: `FOREIGN KEY (created_by_id) REFERENCES users(id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `support_conversations_mode_check`: `CHECK (mode::text = ANY (ARRAY['assistant'::character varying, 'human'::character varying]::text[]))`
- `support_conversations_number_key`: `UNIQUE (number)`
- `support_conversations_owner_check`: `CHECK (anonymised_at IS NOT NULL OR buyer_id IS NOT NULL AND created_by_id IS NOT NULL)`
- `support_conversations_pkey`: `PRIMARY KEY (id)`
- `support_conversations_priority_check`: `CHECK (priority::text = ANY (ARRAY['low'::character varying, 'normal'::character varying, 'high'::character varying, 'urgent'::character varying]::text[]))`
- `support_conversations_rated`: `CHECK ((rating IS NULL) = (rated_at IS NULL) AND (rating IS NOT NULL OR rating_comment_ciphertext IS NULL))`
- `support_conversations_rating_check`: `CHECK (rating >= 1 AND rating <= 5)`
- `support_conversations_snooze`: `CHECK ((state::text = 'snoozed'::text) = (snoozed_until IS NOT NULL))`
- `support_conversations_staff_seen_pair`: `CHECK ((staff_seen_sequence IS NULL) = (staff_seen_at IS NULL))`
- `support_conversations_staff_seen_sequence_check`: `CHECK (staff_seen_sequence >= 0)`
- `support_conversations_state_check`: `CHECK (state::text = ANY (ARRAY['assistant'::character varying, 'waiting'::character varying, 'open'::character varying, 'waiting_buyer'::character varying, 'snoozed'::character varying, 'solved'::character varying, 'closed'::character varying]::text[]))`
- `support_conversations_state_legacy`: `CHECK (state::text = 'assistant'::text AND status::text = 'open'::text AND mode::text = 'assistant'::text OR state::text = 'waiting'::text AND status::text = 'open'::text AND mode::text = 'human'::text OR (state::text = ANY (ARRAY['open'::character varying, 'waiting_buyer'::character varying, 'snoozed'::character varying]::text[])) AND status::text = 'in_progress'::text AND mode::text = 'human'::text OR (state::text = ANY (ARRAY['solved'::character varying, 'closed'::character varying]::text[])) AND status::text = 'resolved'::text)`
- `support_conversations_status_check`: `CHECK (status::text = ANY (ARRAY['open'::character varying, 'in_progress'::character varying, 'resolved'::character varying]::text[]))`
- `support_conversations_tags`: `CHECK (array_position(tags, ''::character varying) IS NULL)`
- `support_conversations_tags_check`: `CHECK (cardinality(tags) <= 10)`
- `support_conversations_team_id_fkey`: `FOREIGN KEY (team_id) REFERENCES support_teams(id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `support_conversations_ticket_no_key`: `UNIQUE (ticket_no)`
- `support_conversations_topic_check`: `CHECK (topic::text = ANY (ARRAY['bidding'::character varying, 'payments'::character varying, 'wallet'::character varying, 'withdrawals'::character varying, 'pickup'::character varying, 'condition'::character varying, 'account'::character varying, 'other'::character varying]::text[]))`
- `support_conversations_version_check`: `CHECK (version >= 0)`

Indexes (including those backing primary/unique keys):

- `support_conversations_assignee_id_status_id_idx`: `CREATE INDEX support_conversations_assignee_id_status_id_idx ON public.support_conversations USING btree (assignee_id, status, id)`
- `support_conversations_buyer_id_status_updated_at_id_idx`: `CREATE INDEX support_conversations_buyer_id_status_updated_at_id_idx ON public.support_conversations USING btree (buyer_id, status, updated_at, id)`
- `support_conversations_buyer_id_updated_at_id_idx`: `CREATE INDEX support_conversations_buyer_id_updated_at_id_idx ON public.support_conversations USING btree (buyer_id, updated_at, id)`
- `support_conversations_category_idx`: `CREATE INDEX support_conversations_category_idx ON public.support_conversations USING btree (category_key, state)`
- `support_conversations_created_by_id_create_key_key`: `CREATE UNIQUE INDEX support_conversations_created_by_id_create_key_key ON public.support_conversations USING btree (created_by_id, create_key)`
- `support_conversations_created_idx`: `CREATE INDEX support_conversations_created_idx ON public.support_conversations USING btree (created_at)`
- `support_conversations_inbox_idx`: `CREATE INDEX support_conversations_inbox_idx ON public.support_conversations USING btree (state, assignee_id, last_message_at DESC, id)`
- `support_conversations_next_sla_idx`: `CREATE INDEX support_conversations_next_sla_idx ON public.support_conversations USING btree (sla_next_due_at) WHERE (sla_next_due_at IS NOT NULL)`
- `support_conversations_number_key`: `CREATE UNIQUE INDEX support_conversations_number_key ON public.support_conversations USING btree (number)`
- `support_conversations_pkey`: `CREATE UNIQUE INDEX support_conversations_pkey ON public.support_conversations USING btree (id)`
- `support_conversations_retention_idx`: `CREATE INDEX support_conversations_retention_idx ON public.support_conversations USING btree (closed_at, id) WHERE ((anonymised_at IS NULL) AND (closed_at IS NOT NULL))`
- `support_conversations_sla_idx`: `CREATE INDEX support_conversations_sla_idx ON public.support_conversations USING btree (sla_first_due_at) WHERE (sla_first_due_at IS NOT NULL)`
- `support_conversations_snooze_idx`: `CREATE INDEX support_conversations_snooze_idx ON public.support_conversations USING btree (snoozed_until) WHERE (snoozed_until IS NOT NULL)`
- `support_conversations_solved_idx`: `CREATE INDEX support_conversations_solved_idx ON public.support_conversations USING btree (solved_at) WHERE ((state)::text = 'solved'::text)`
- `support_conversations_status_updated_at_id_idx`: `CREATE INDEX support_conversations_status_updated_at_id_idx ON public.support_conversations USING btree (status, updated_at, id)`
- `support_conversations_ticket_no_key`: `CREATE UNIQUE INDEX support_conversations_ticket_no_key ON public.support_conversations USING btree (ticket_no)`
- `support_conversations_updated_at_id_idx`: `CREATE INDEX support_conversations_updated_at_id_idx ON public.support_conversations USING btree (updated_at, id)`

## support_messages

| Column          | PostgreSQL type             | Nullable | Default           |
| --------------- | --------------------------- | -------- | ----------------- |
| id              | uuid                        | No       | gen_random_uuid() |
| conversation_id | uuid                        | No       | —                 |
| author_id       | uuid                        | Yes      | —                 |
| kind            | character varying(16)       | No       | —                 |
| internal        | boolean                     | No       | false             |
| body_ciphertext | bytea                       | No       | —                 |
| sequence        | integer                     | No       | —                 |
| request_key     | uuid                        | No       | —                 |
| request_hash    | character varying(64)       | No       | —                 |
| created_at      | timestamp(3) with time zone | No       | now()             |
| edited_at       | timestamp(3) with time zone | Yes      | —                 |
| deleted_at      | timestamp(3) with time zone | Yes      | —                 |
| cards           | jsonb                       | No       | '[]'::jsonb       |
| actions         | jsonb                       | No       | '[]'::jsonb       |

Relations and constraints:

- `support_messages_actions_shape`: `CHECK (jsonb_typeof(actions) = 'array'::text AND jsonb_array_length(actions) <= 8 AND (jsonb_array_length(actions) = 0 OR kind::text = 'assistant'::text))`
- `support_messages_author_id_fkey`: `FOREIGN KEY (author_id) REFERENCES users(id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `support_messages_cards_shape`: `CHECK (jsonb_typeof(cards) = 'array'::text AND jsonb_array_length(cards) <= 5)`
- `support_messages_check`: `CHECK (NOT internal OR (kind::text = ANY (ARRAY['staff'::character varying, 'system'::character varying]::text[])))`
- `support_messages_check1`: `CHECK ((kind::text = ANY (ARRAY['buyer'::character varying, 'staff'::character varying]::text[])) = (author_id IS NOT NULL))`
- `support_messages_conversation_id_fkey`: `FOREIGN KEY (conversation_id) REFERENCES support_conversations(id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `support_messages_conversation_id_request_key_key`: `UNIQUE (conversation_id, request_key)`
- `support_messages_conversation_id_sequence_key`: `UNIQUE (conversation_id, sequence)`
- `support_messages_edit_staff`: `CHECK (edited_at IS NULL AND deleted_at IS NULL OR kind::text = 'staff'::text)`
- `support_messages_kind_check`: `CHECK (kind::text = ANY (ARRAY['buyer'::character varying, 'staff'::character varying, 'assistant'::character varying, 'system'::character varying]::text[]))`
- `support_messages_pkey`: `PRIMARY KEY (id)`
- `support_messages_sequence_check`: `CHECK (sequence >= 0)`

Indexes (including those backing primary/unique keys):

- `support_messages_author_id_created_at_id_idx`: `CREATE INDEX support_messages_author_id_created_at_id_idx ON public.support_messages USING btree (author_id, created_at, id)`
- `support_messages_conversation_id_internal_created_at_id_idx`: `CREATE INDEX support_messages_conversation_id_internal_created_at_id_idx ON public.support_messages USING btree (conversation_id, internal, created_at, id)`
- `support_messages_conversation_id_internal_sequence_idx`: `CREATE INDEX support_messages_conversation_id_internal_sequence_idx ON public.support_messages USING btree (conversation_id, internal, sequence)`
- `support_messages_conversation_id_request_key_key`: `CREATE UNIQUE INDEX support_messages_conversation_id_request_key_key ON public.support_messages USING btree (conversation_id, request_key)`
- `support_messages_conversation_id_sequence_key`: `CREATE UNIQUE INDEX support_messages_conversation_id_sequence_key ON public.support_messages USING btree (conversation_id, sequence)`
- `support_messages_pkey`: `CREATE UNIQUE INDEX support_messages_pkey ON public.support_messages USING btree (id)`

## support_presence

| Column     | PostgreSQL type             | Nullable | Default |
| ---------- | --------------------------- | -------- | ------- |
| user_id    | uuid                        | No       | —       |
| accepting  | boolean                     | No       | false   |
| expires_at | timestamp(3) with time zone | No       | —       |

Relations and constraints:

- `support_presence_pkey`: `PRIMARY KEY (user_id)`
- `support_presence_user_id_fkey`: `FOREIGN KEY (user_id) REFERENCES users(id) ON UPDATE RESTRICT ON DELETE RESTRICT`

Indexes (including those backing primary/unique keys):

- `support_presence_accepting_expires_at_idx`: `CREATE INDEX support_presence_accepting_expires_at_idx ON public.support_presence USING btree (accepting, expires_at)`
- `support_presence_pkey`: `CREATE UNIQUE INDEX support_presence_pkey ON public.support_presence USING btree (user_id)`

## support_saved_replies

| Column        | PostgreSQL type             | Nullable | Default           |
| ------------- | --------------------------- | -------- | ----------------- |
| id            | uuid                        | No       | gen_random_uuid() |
| owner_id      | uuid                        | Yes      | —                 |
| title         | character varying(80)       | No       | —                 |
| body          | text                        | No       | —                 |
| category_key  | character varying(24)       | Yes      | —                 |
| created_by_id | uuid                        | No       | —                 |
| updated_by_id | uuid                        | No       | —                 |
| version       | integer                     | No       | 0                 |
| created_at    | timestamp(3) with time zone | No       | now()             |
| updated_at    | timestamp(3) with time zone | No       | now()             |
| archived_at   | timestamp(3) with time zone | Yes      | —                 |

Relations and constraints:

- `support_saved_replies_body_check`: `CHECK (char_length(body) >= 1 AND char_length(body) <= 4000)`
- `support_saved_replies_category_key_fkey`: `FOREIGN KEY (category_key) REFERENCES support_categories(key) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `support_saved_replies_created_by_id_fkey`: `FOREIGN KEY (created_by_id) REFERENCES users(id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `support_saved_replies_owner_id_fkey`: `FOREIGN KEY (owner_id) REFERENCES users(id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `support_saved_replies_pkey`: `PRIMARY KEY (id)`
- `support_saved_replies_title_check`: `CHECK (btrim(title::text) <> ''::text)`
- `support_saved_replies_updated_by_id_fkey`: `FOREIGN KEY (updated_by_id) REFERENCES users(id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `support_saved_replies_version_check`: `CHECK (version >= 0)`

Indexes (including those backing primary/unique keys):

- `support_saved_replies_list_idx`: `CREATE INDEX support_saved_replies_list_idx ON public.support_saved_replies USING btree (owner_id, archived_at, title, id)`
- `support_saved_replies_pkey`: `CREATE UNIQUE INDEX support_saved_replies_pkey ON public.support_saved_replies USING btree (id)`
- `support_saved_replies_title_key`: `CREATE UNIQUE INDEX support_saved_replies_title_key ON public.support_saved_replies USING btree (COALESCE(owner_id, '00000000-0000-0000-0000-000000000000'::uuid), lower((title)::text)) WHERE (archived_at IS NULL)`

## support_settings

| Column                     | PostgreSQL type             | Nullable | Default                                                                                                        |
| -------------------------- | --------------------------- | -------- | -------------------------------------------------------------------------------------------------------------- |
| id                         | smallint                    | No       | 1                                                                                                              |
| opens_minute               | integer                     | No       | 480                                                                                                            |
| closes_minute              | integer                     | No       | 1200                                                                                                           |
| open_days                  | smallint[]                  | No       | ARRAY[(0)::smallint, (1)::smallint, (2)::smallint, (3)::smallint, (4)::smallint, (5)::smallint, (6)::smallint] |
| chat_first_reply_minutes   | integer                     | No       | 5                                                                                                              |
| ticket_first_reply_minutes | integer                     | No       | 120                                                                                                            |
| next_reply_minutes         | integer                     | No       | 240                                                                                                            |
| default_chat_limit         | integer                     | No       | 4                                                                                                              |
| auto_close_hours           | integer                     | No       | 72                                                                                                             |
| away_after_minutes         | integer                     | No       | 10                                                                                                             |
| updated_by_id              | uuid                        | Yes      | —                                                                                                              |
| updated_at                 | timestamp(3) with time zone | No       | now()                                                                                                          |

Relations and constraints:

- `support_settings_auto_close_hours_check`: `CHECK (auto_close_hours >= 1 AND auto_close_hours <= 720)`
- `support_settings_away_after_minutes_check`: `CHECK (away_after_minutes >= 1 AND away_after_minutes <= 240)`
- `support_settings_chat_first_reply_minutes_check`: `CHECK (chat_first_reply_minutes >= 1 AND chat_first_reply_minutes <= 1440)`
- `support_settings_check`: `CHECK (opens_minute < closes_minute)`
- `support_settings_closes_minute_check`: `CHECK (closes_minute >= 1 AND closes_minute <= 1440)`
- `support_settings_default_chat_limit_check`: `CHECK (default_chat_limit >= 1 AND default_chat_limit <= 20)`
- `support_settings_id_check`: `CHECK (id = 1)`
- `support_settings_next_reply_minutes_check`: `CHECK (next_reply_minutes >= 1 AND next_reply_minutes <= 10080)`
- `support_settings_open_days_check`: `CHECK (open_days <@ ARRAY[0::smallint, 1::smallint, 2::smallint, 3::smallint, 4::smallint, 5::smallint, 6::smallint] AND cardinality(open_days) >= 1 AND cardinality(open_days) <= 7)`
- `support_settings_opens_minute_check`: `CHECK (opens_minute >= 0 AND opens_minute <= 1439)`
- `support_settings_pkey`: `PRIMARY KEY (id)`
- `support_settings_ticket_first_reply_minutes_check`: `CHECK (ticket_first_reply_minutes >= 1 AND ticket_first_reply_minutes <= 10080)`
- `support_settings_updated_by_id_fkey`: `FOREIGN KEY (updated_by_id) REFERENCES users(id) ON UPDATE RESTRICT ON DELETE RESTRICT`

Indexes (including those backing primary/unique keys):

- `support_settings_pkey`: `CREATE UNIQUE INDEX support_settings_pkey ON public.support_settings USING btree (id)`

## support_teams

| Column     | PostgreSQL type             | Nullable | Default           |
| ---------- | --------------------------- | -------- | ----------------- |
| id         | uuid                        | No       | gen_random_uuid() |
| key        | character varying(40)       | No       | —                 |
| name       | character varying(80)       | No       | —                 |
| created_at | timestamp(3) with time zone | No       | now()             |

Relations and constraints:

- `support_teams_key_check`: `CHECK (key::text ~ '^[a-z][a-z0-9-]{1,39}$'::text)`
- `support_teams_key_key`: `UNIQUE (key)`
- `support_teams_name_check`: `CHECK (btrim(name::text) <> ''::text)`
- `support_teams_pkey`: `PRIMARY KEY (id)`

Indexes (including those backing primary/unique keys):

- `support_teams_key_key`: `CREATE UNIQUE INDEX support_teams_key_key ON public.support_teams USING btree (key)`
- `support_teams_pkey`: `CREATE UNIQUE INDEX support_teams_pkey ON public.support_teams USING btree (id)`

## support_ticket_events

| Column          | PostgreSQL type             | Nullable | Default           |
| --------------- | --------------------------- | -------- | ----------------- |
| id              | uuid                        | No       | gen_random_uuid() |
| conversation_id | uuid                        | No       | —                 |
| type            | character varying(24)       | No       | —                 |
| actor_id        | uuid                        | Yes      | —                 |
| data            | jsonb                       | No       | '{}'::jsonb       |
| request_key     | uuid                        | Yes      | —                 |
| created_at      | timestamp(3) with time zone | No       | now()             |

Relations and constraints:

- `support_ticket_events_actor_id_fkey`: `FOREIGN KEY (actor_id) REFERENCES users(id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `support_ticket_events_conversation_id_fkey`: `FOREIGN KEY (conversation_id) REFERENCES support_conversations(id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `support_ticket_events_conversation_id_request_key_key`: `UNIQUE (conversation_id, request_key)`
- `support_ticket_events_pkey`: `PRIMARY KEY (id)`
- `support_ticket_events_type_check`: `CHECK (type::text = ANY (ARRAY['created'::character varying, 'state'::character varying, 'assigned'::character varying, 'transferred'::character varying, 'priority'::character varying, 'category'::character varying, 'tags'::character varying, 'snoozed'::character varying, 'sla_breached'::character varying, 'first_reply'::character varying, 'reopened'::character varying, 'closed'::character varying, 'assistant'::character varying, 'rated'::character varying, 'retention_files'::character varying, 'retention_done'::character varying, 'refund'::character varying, 'dispute'::character varying]::text[]))`

Indexes (including those backing primary/unique keys):

- `support_ticket_events_actor_idx`: `CREATE INDEX support_ticket_events_actor_idx ON public.support_ticket_events USING btree (actor_id)`
- `support_ticket_events_conversation_id_request_key_key`: `CREATE UNIQUE INDEX support_ticket_events_conversation_id_request_key_key ON public.support_ticket_events USING btree (conversation_id, request_key)`
- `support_ticket_events_conversation_idx`: `CREATE INDEX support_ticket_events_conversation_idx ON public.support_ticket_events USING btree (conversation_id, created_at)`
- `support_ticket_events_pkey`: `CREATE UNIQUE INDEX support_ticket_events_pkey ON public.support_ticket_events USING btree (id)`
- `support_ticket_events_type_idx`: `CREATE INDEX support_ticket_events_type_idx ON public.support_ticket_events USING btree (type, created_at)`

## unsold_dismissals

| Column       | PostgreSQL type             | Nullable | Default           |
| ------------ | --------------------------- | -------- | ----------------- |
| lot_id       | uuid                        | No       | —                 |
| actor_id     | uuid                        | No       | —                 |
| dismissed_at | timestamp(3) with time zone | No       | CURRENT_TIMESTAMP |

Relations and constraints:

- `unsold_dismissals_actor_id_fkey`: `FOREIGN KEY (actor_id) REFERENCES users(id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `unsold_dismissals_lot_id_fkey`: `FOREIGN KEY (lot_id) REFERENCES lots(id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `unsold_dismissals_pkey`: `PRIMARY KEY (lot_id)`

Indexes (including those backing primary/unique keys):

- `unsold_dismissals_actor_idx`: `CREATE INDEX unsold_dismissals_actor_idx ON public.unsold_dismissals USING btree (actor_id)`
- `unsold_dismissals_pkey`: `CREATE UNIQUE INDEX unsold_dismissals_pkey ON public.unsold_dismissals USING btree (lot_id)`
- `unsold_dismissals_recent_idx`: `CREATE INDEX unsold_dismissals_recent_idx ON public.unsold_dismissals USING btree (dismissed_at DESC, lot_id DESC)`

## unsold_relists

| Column        | PostgreSQL type             | Nullable | Default           |
| ------------- | --------------------------- | -------- | ----------------- |
| lot_id        | uuid                        | No       | —                 |
| relist_lot_id | uuid                        | No       | —                 |
| actor_id      | uuid                        | No       | —                 |
| created_at    | timestamp(3) with time zone | No       | CURRENT_TIMESTAMP |

Relations and constraints:

- `unsold_relists_actor_id_fkey`: `FOREIGN KEY (actor_id) REFERENCES users(id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `unsold_relists_check`: `CHECK (lot_id <> relist_lot_id)`
- `unsold_relists_lot_id_fkey`: `FOREIGN KEY (lot_id) REFERENCES lots(id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `unsold_relists_pkey`: `PRIMARY KEY (lot_id)`
- `unsold_relists_relist_lot_id_fkey`: `FOREIGN KEY (relist_lot_id) REFERENCES lots(id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `unsold_relists_relist_lot_id_key`: `UNIQUE (relist_lot_id)`

Indexes (including those backing primary/unique keys):

- `unsold_relists_pkey`: `CREATE UNIQUE INDEX unsold_relists_pkey ON public.unsold_relists USING btree (lot_id)`
- `unsold_relists_relist_lot_id_key`: `CREATE UNIQUE INDEX unsold_relists_relist_lot_id_key ON public.unsold_relists USING btree (relist_lot_id)`

## users

| Column                      | PostgreSQL type             | Nullable | Default                         |
| --------------------------- | --------------------------- | -------- | ------------------------------- |
| id                          | uuid                        | No       | gen_random_uuid()               |
| name                        | character varying(120)      | No       | —                               |
| phone_ciphertext            | bytea                       | Yes      | —                               |
| phone_hash                  | character varying(64)       | Yes      | —                               |
| email_ciphertext            | bytea                       | Yes      | —                               |
| email_hash                  | character varying(64)       | Yes      | —                               |
| bvn_ciphertext              | bytea                       | Yes      | —                               |
| bvn_hash                    | character varying(64)       | Yes      | —                               |
| role                        | character varying(24)       | No       | 'buyer'::character varying      |
| status                      | character varying(24)       | No       | 'active'::character varying     |
| kyc_status                  | character varying(24)       | No       | 'unverified'::character varying |
| phone_verified_at           | timestamp(3) with time zone | Yes      | —                               |
| created_at                  | timestamp(3) with time zone | No       | CURRENT_TIMESTAMP               |
| updated_at                  | timestamp(3) with time zone | No       | CURRENT_TIMESTAMP               |
| email_verified_at           | timestamp(3) with time zone | Yes      | —                               |
| wallet_consented_at         | timestamp(3) with time zone | Yes      | —                               |
| topup_fee_policy            | character varying(40)       | Yes      | —                               |
| buyer_password_hash         | text                        | Yes      | —                               |
| address_ciphertext          | bytea                       | Yes      | —                               |
| authenticator_enabled       | boolean                     | No       | false                           |
| authenticator_version       | integer                     | No       | 0                               |
| archived_at                 | timestamp(3) with time zone | Yes      | —                               |
| staff_preferences           | jsonb                       | No       | '{}'::jsonb                     |
| hidden_from_staff_directory | boolean                     | No       | false                           |
| saved_search_digest         | boolean                     | No       | true                            |
| ending_soon_reminders       | boolean                     | No       | true                            |
| email_status                | character varying(12)       | No       | 'ok'::character varying         |
| email_status_at             | timestamp(3) with time zone | Yes      | —                               |
| marketing_opt_in            | boolean                     | No       | false                           |
| marketing_opt_in_at         | timestamp(3) with time zone | Yes      | —                               |
| buyer_number                | bigint                      | Yes      | —                               |
| suspended_until             | timestamp(3) with time zone | Yes      | —                               |
| email_inbox_hash            | character varying(64)       | Yes      | —                               |

Relations and constraints:

- `archived_user_suspended`: `CHECK (archived_at IS NULL OR status::text = 'suspended'::text)`
- `users_authenticator_version_check`: `CHECK (authenticator_version >= 0)`
- `users_buyer_number_key`: `UNIQUE (buyer_number)`
- `users_bvn_envelope`: `CHECK (bvn_ciphertext IS NULL AND bvn_hash IS NULL OR octet_length(bvn_ciphertext) >= 29 AND bvn_hash::text ~ '^[a-f0-9]{64}$'::text AND bvn_ciphertext IS NOT NULL AND bvn_hash IS NOT NULL)`
- `users_email_envelope`: `CHECK (email_ciphertext IS NULL AND email_hash IS NULL OR octet_length(email_ciphertext) >= 29 AND email_hash::text ~ '^[a-f0-9]{64}$'::text AND email_ciphertext IS NOT NULL AND email_hash IS NOT NULL)`
- `users_email_inbox_hash_format`: `CHECK (email_inbox_hash IS NULL OR email_inbox_hash::text ~ '^[a-f0-9]{64}$'::text)`
- `users_email_status_check`: `CHECK (email_status::text = ANY (ARRAY['ok'::character varying, 'bounced'::character varying, 'complained'::character varying]::text[]))`
- `users_email_verification_requires_email`: `CHECK (email_verified_at IS NULL OR email_hash IS NOT NULL)`
- `users_identity_required`: `CHECK (phone_hash IS NOT NULL OR email_hash IS NOT NULL)`
- `users_kyc_status_allowed`: `CHECK (kyc_status::text = ANY (ARRAY['unverified'::character varying, 'pending'::character varying, 'verified'::character varying, 'rejected'::character varying]::text[]))`
- `users_phone_envelope`: `CHECK (octet_length(phone_ciphertext) >= 29 AND phone_hash::text ~ '^[a-f0-9]{64}$'::text)`
- `users_phone_pair`: `CHECK ((phone_hash IS NULL) = (phone_ciphertext IS NULL))`
- `users_phone_verification_requires_phone`: `CHECK (phone_verified_at IS NULL OR phone_hash IS NOT NULL)`
- `users_pkey`: `PRIMARY KEY (id)`
- `users_role_allowed`: `CHECK (role::text = ANY (ARRAY['buyer'::character varying, 'admin'::character varying, 'manager'::character varying, 'intake'::character varying, 'warehouse'::character varying, 'finance'::character varying, 'support'::character varying, 'supplier'::character varying]::text[]))`
- `users_status_allowed`: `CHECK (status::text = ANY (ARRAY['active'::character varying, 'suspended'::character varying]::text[]))`
- `users_topup_consent`: `CHECK (wallet_consented_at IS NULL AND topup_fee_policy IS NULL OR wallet_consented_at IS NOT NULL AND topup_fee_policy::text = 'paystack-dva-v1'::text)`

Indexes (including those backing primary/unique keys):

- `users_archive_created_idx`: `CREATE INDEX users_archive_created_idx ON public.users USING btree (archived_at, created_at, id)`
- `users_buyer_created_idx`: `CREATE INDEX users_buyer_created_idx ON public.users USING btree (role, created_at DESC, id DESC)`
- `users_buyer_number_key`: `CREATE UNIQUE INDEX users_buyer_number_key ON public.users USING btree (buyer_number)`
- `users_bvn_hash_key`: `CREATE UNIQUE INDEX users_bvn_hash_key ON public.users USING btree (bvn_hash)`
- `users_email_hash_key`: `CREATE UNIQUE INDEX users_email_hash_key ON public.users USING btree (email_hash)`
- `users_email_inbox_hash_key`: `CREATE UNIQUE INDEX users_email_inbox_hash_key ON public.users USING btree (email_inbox_hash)`
- `users_name_trgm_idx`: `CREATE INDEX users_name_trgm_idx ON public.users USING gin (name gin_trgm_ops)`
- `users_phone_hash_key`: `CREATE UNIQUE INDEX users_phone_hash_key ON public.users USING btree (phone_hash)`
- `users_pkey`: `CREATE UNIQUE INDEX users_pkey ON public.users USING btree (id)`
- `users_role_id_idx`: `CREATE INDEX users_role_id_idx ON public.users USING btree (role, id)`
- `users_staff_directory_idx`: `CREATE INDEX users_staff_directory_idx ON public.users USING btree (hidden_from_staff_directory, role, id)`
- `users_suspended_until_idx`: `CREATE INDEX users_suspended_until_idx ON public.users USING btree (suspended_until) WHERE (suspended_until IS NOT NULL)`

## virtual_accounts

| Column                    | PostgreSQL type             | Nullable | Default           |
| ------------------------- | --------------------------- | -------- | ----------------- |
| id                        | uuid                        | No       | gen_random_uuid() |
| user_id                   | uuid                        | No       | —                 |
| provider                  | character varying(24)       | No       | —                 |
| provider_ref              | character varying(160)      | No       | —                 |
| bank_name                 | character varying(120)      | No       | —                 |
| account_number_ciphertext | bytea                       | No       | —                 |
| consented_at              | timestamp(3) with time zone | No       | —                 |
| created_at                | timestamp(3) with time zone | No       | CURRENT_TIMESTAMP |
| customer_code             | character varying(160)      | Yes      | —                 |

Relations and constraints:

- `virtual_accounts_pkey`: `PRIMARY KEY (id)`
- `virtual_accounts_user_id_fkey`: `FOREIGN KEY (user_id) REFERENCES users(id) ON UPDATE RESTRICT ON DELETE RESTRICT`

Indexes (including those backing primary/unique keys):

- `virtual_accounts_customer_code_key`: `CREATE UNIQUE INDEX virtual_accounts_customer_code_key ON public.virtual_accounts USING btree (customer_code)`
- `virtual_accounts_pkey`: `CREATE UNIQUE INDEX virtual_accounts_pkey ON public.virtual_accounts USING btree (id)`
- `virtual_accounts_provider_provider_ref_key`: `CREATE UNIQUE INDEX virtual_accounts_provider_provider_ref_key ON public.virtual_accounts USING btree (provider, provider_ref)`
- `virtual_accounts_user_id_id_idx`: `CREATE INDEX virtual_accounts_user_id_id_idx ON public.virtual_accounts USING btree (user_id, id)`

## wallet_balances

| Column         | PostgreSQL type             | Nullable | Default |
| -------------- | --------------------------- | -------- | ------- |
| wallet_id      | uuid                        | No       | —       |
| available_kobo | bigint                      | No       | —       |
| held_kobo      | bigint                      | No       | —       |
| updated_at     | timestamp(3) with time zone | No       | now()   |

Relations and constraints:

- `wallet_balances_available_kobo_check`: `CHECK (available_kobo >= 0)`
- `wallet_balances_held_kobo_check`: `CHECK (held_kobo >= 0)`
- `wallet_balances_pkey`: `PRIMARY KEY (wallet_id)`
- `wallet_balances_wallet_id_fkey`: `FOREIGN KEY (wallet_id) REFERENCES wallets(id) ON UPDATE RESTRICT ON DELETE RESTRICT`

Indexes (including those backing primary/unique keys):

- `wallet_balances_funded_idx`: `CREATE INDEX wallet_balances_funded_idx ON public.wallet_balances USING btree (wallet_id) WHERE ((available_kobo + held_kobo) > 0)`
- `wallet_balances_pkey`: `CREATE UNIQUE INDEX wallet_balances_pkey ON public.wallet_balances USING btree (wallet_id)`

## wallet_controls

| Column              | PostgreSQL type             | Nullable | Default           |
| ------------------- | --------------------------- | -------- | ----------------- |
| id                  | smallint                    | No       | —                 |
| deposits_enabled    | boolean                     | No       | true              |
| withdrawals_enabled | boolean                     | No       | true              |
| revision            | integer                     | No       | 0                 |
| updated_at          | timestamp(3) with time zone | No       | CURRENT_TIMESTAMP |

Relations and constraints:

- `wallet_controls_id_check`: `CHECK (id = 1)`
- `wallet_controls_pkey`: `PRIMARY KEY (id)`
- `wallet_controls_revision_check`: `CHECK (revision >= 0 AND revision < 2147483647)`

Indexes (including those backing primary/unique keys):

- `wallet_controls_pkey`: `CREATE UNIQUE INDEX wallet_controls_pkey ON public.wallet_controls USING btree (id)`

## wallet_freezes

| Column          | PostgreSQL type             | Nullable | Default           |
| --------------- | --------------------------- | -------- | ----------------- |
| id              | uuid                        | No       | gen_random_uuid() |
| wallet_id       | uuid                        | No       | —                 |
| reason          | text                        | No       | —                 |
| frozen_by       | uuid                        | No       | —                 |
| frozen_at       | timestamp(3) with time zone | No       | now()             |
| freeze_key      | character varying(160)      | No       | —                 |
| unfrozen_by     | uuid                        | Yes      | —                 |
| unfrozen_at     | timestamp(3) with time zone | Yes      | —                 |
| unfreeze_reason | text                        | Yes      | —                 |
| unfreeze_key    | character varying(160)      | Yes      | —                 |

Relations and constraints:

- `wallet_freezes_freeze_key_key`: `UNIQUE (freeze_key)`
- `wallet_freezes_frozen_by_fkey`: `FOREIGN KEY (frozen_by) REFERENCES users(id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `wallet_freezes_pkey`: `PRIMARY KEY (id)`
- `wallet_freezes_reason_check`: `CHECK (char_length(reason) >= 10 AND char_length(reason) <= 500)`
- `wallet_freezes_unfreeze_check`: `CHECK (unfrozen_at IS NULL AND unfrozen_by IS NULL AND unfreeze_reason IS NULL AND unfreeze_key IS NULL OR unfrozen_at IS NOT NULL AND unfrozen_by IS NOT NULL AND unfreeze_key IS NOT NULL AND char_length(unfreeze_reason) >= 10 AND char_length(unfreeze_reason) <= 500 AND unfrozen_at >= frozen_at)`
- `wallet_freezes_unfreeze_key_key`: `UNIQUE (unfreeze_key)`
- `wallet_freezes_unfrozen_by_fkey`: `FOREIGN KEY (unfrozen_by) REFERENCES users(id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `wallet_freezes_wallet_id_fkey`: `FOREIGN KEY (wallet_id) REFERENCES wallets(id) ON UPDATE RESTRICT ON DELETE RESTRICT`

Indexes (including those backing primary/unique keys):

- `wallet_freezes_active_key`: `CREATE UNIQUE INDEX wallet_freezes_active_key ON public.wallet_freezes USING btree (wallet_id) WHERE (unfrozen_at IS NULL)`
- `wallet_freezes_freeze_key_key`: `CREATE UNIQUE INDEX wallet_freezes_freeze_key_key ON public.wallet_freezes USING btree (freeze_key)`
- `wallet_freezes_pkey`: `CREATE UNIQUE INDEX wallet_freezes_pkey ON public.wallet_freezes USING btree (id)`
- `wallet_freezes_unfreeze_key_key`: `CREATE UNIQUE INDEX wallet_freezes_unfreeze_key_key ON public.wallet_freezes USING btree (unfreeze_key)`
- `wallet_freezes_wallet_idx`: `CREATE INDEX wallet_freezes_wallet_idx ON public.wallet_freezes USING btree (wallet_id, frozen_at DESC)`

## wallet_holds

| Column           | PostgreSQL type             | Nullable | Default                     |
| ---------------- | --------------------------- | -------- | --------------------------- |
| id               | uuid                        | No       | —                           |
| wallet_id        | uuid                        | No       | —                           |
| amount_kobo      | bigint                      | No       | —                           |
| status           | character varying(24)       | No       | 'active'::character varying |
| created_at       | timestamp(3) with time zone | No       | CURRENT_TIMESTAMP           |
| updated_at       | timestamp(3) with time zone | No       | CURRENT_TIMESTAMP           |
| bank_amount_kobo | bigint                      | No       | 0                           |

Relations and constraints:

- `bank_funding_hold`: `TRIGGER DEFERRABLE INITIALLY DEFERRED`
- `wallet_hold_bank_amount`: `CHECK (bank_amount_kobo >= 0 AND bank_amount_kobo <= amount_kobo)`
- `wallet_holds_amount`: `CHECK (amount_kobo >= 1 AND amount_kobo <= '9007199254740991'::bigint)`
- `wallet_holds_funds_invariant`: `TRIGGER DEFERRABLE INITIALLY DEFERRED`
- `wallet_holds_pkey`: `PRIMARY KEY (id)`
- `wallet_holds_status`: `CHECK (status::text = ANY (ARRAY['active'::character varying, 'released'::character varying, 'captured'::character varying]::text[]))`
- `wallet_holds_wallet_id_fkey`: `FOREIGN KEY (wallet_id) REFERENCES wallets(id) ON UPDATE RESTRICT ON DELETE RESTRICT`

Indexes (including those backing primary/unique keys):

- `wallet_holds_id_wallet_id_key`: `CREATE UNIQUE INDEX wallet_holds_id_wallet_id_key ON public.wallet_holds USING btree (id, wallet_id)`
- `wallet_holds_pkey`: `CREATE UNIQUE INDEX wallet_holds_pkey ON public.wallet_holds USING btree (id)`
- `wallet_holds_wallet_id_status_id_idx`: `CREATE INDEX wallet_holds_wallet_id_status_id_idx ON public.wallet_holds USING btree (wallet_id, status, id)`

## wallets

| Column     | PostgreSQL type             | Nullable | Default                  |
| ---------- | --------------------------- | -------- | ------------------------ |
| id         | uuid                        | No       | gen_random_uuid()        |
| user_id    | uuid                        | No       | —                        |
| currency   | character varying(3)        | No       | 'NGN'::character varying |
| created_at | timestamp(3) with time zone | No       | CURRENT_TIMESTAMP        |

Relations and constraints:

- `wallets_currency_ngn`: `CHECK (currency::text = 'NGN'::text)`
- `wallets_pkey`: `PRIMARY KEY (id)`
- `wallets_user_id_fkey`: `FOREIGN KEY (user_id) REFERENCES users(id) ON UPDATE RESTRICT ON DELETE RESTRICT`

Indexes (including those backing primary/unique keys):

- `wallets_id_user_id_key`: `CREATE UNIQUE INDEX wallets_id_user_id_key ON public.wallets USING btree (id, user_id)`
- `wallets_pkey`: `CREATE UNIQUE INDEX wallets_pkey ON public.wallets USING btree (id)`
- `wallets_user_id_key`: `CREATE UNIQUE INDEX wallets_user_id_key ON public.wallets USING btree (user_id)`

## watchlist

| Column                  | PostgreSQL type             | Nullable | Default           |
| ----------------------- | --------------------------- | -------- | ----------------- |
| user_id                 | uuid                        | No       | —                 |
| lot_id                  | uuid                        | No       | —                 |
| created_at              | timestamp(3) with time zone | No       | CURRENT_TIMESTAMP |
| result_handled_at       | timestamp(3) with time zone | Yes      | —                 |
| launch_reminded_version | integer                     | Yes      | —                 |
| live_notified_version   | integer                     | Yes      | —                 |
| ending_reminded_version | integer                     | Yes      | —                 |

Relations and constraints:

- `watchlist_launch_versions_check`: `CHECK ((launch_reminded_version IS NULL OR launch_reminded_version >= 0) AND (live_notified_version IS NULL OR live_notified_version >= 0))`
- `watchlist_lot_id_fkey`: `FOREIGN KEY (lot_id) REFERENCES lots(id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `watchlist_pkey`: `PRIMARY KEY (user_id, lot_id)`
- `watchlist_user_id_fkey`: `FOREIGN KEY (user_id) REFERENCES users(id) ON UPDATE RESTRICT ON DELETE RESTRICT`

Indexes (including those backing primary/unique keys):

- `watchlist_lot_id_user_id_idx`: `CREATE INDEX watchlist_lot_id_user_id_idx ON public.watchlist USING btree (lot_id, user_id)`
- `watchlist_pending_result_idx`: `CREATE INDEX watchlist_pending_result_idx ON public.watchlist USING btree (lot_id, user_id) WHERE (result_handled_at IS NULL)`
- `watchlist_pkey`: `CREATE UNIQUE INDEX watchlist_pkey ON public.watchlist USING btree (user_id, lot_id)`
- `watchlist_user_id_created_at_lot_id_idx`: `CREATE INDEX watchlist_user_id_created_at_lot_id_idx ON public.watchlist USING btree (user_id, created_at, lot_id)`

## withdrawal_bank_changes

| Column             | PostgreSQL type             | Nullable | Default                    |
| ------------------ | --------------------------- | -------- | -------------------------- |
| id                 | uuid                        | No       | —                          |
| user_id            | uuid                        | No       | —                          |
| session_id         | uuid                        | No       | —                          |
| source_bank_id     | uuid                        | No       | —                          |
| target_bank_id     | uuid                        | Yes      | —                          |
| request_key        | uuid                        | No       | —                          |
| request_hash       | character varying(64)       | No       | —                          |
| password_snapshot  | character varying(64)       | No       | —                          |
| bvn_hash           | character varying(64)       | No       | —                          |
| account_hash       | character varying(64)       | No       | —                          |
| details_ciphertext | bytea                       | No       | —                          |
| code_hash          | character varying(64)       | No       | —                          |
| code_ciphertext    | bytea                       | No       | —                          |
| customer_code      | character varying(160)      | Yes      | —                          |
| status             | character varying(24)       | No       | 'draft'::character varying |
| attempts           | integer                     | No       | 0                          |
| expires_at         | timestamp(3) with time zone | No       | —                          |
| emailed_at         | timestamp(3) with time zone | Yes      | —                          |
| confirmed_at       | timestamp(3) with time zone | Yes      | —                          |
| created_at         | timestamp(3) with time zone | No       | CURRENT_TIMESTAMP          |

Relations and constraints:

- `withdrawal_bank_changes_attempts_check`: `CHECK (attempts >= 0 AND attempts <= 5)`
- `withdrawal_bank_changes_check`: `CHECK ((status::text <> ALL (ARRAY['verifying'::character varying, 'complete'::character varying]::text[])) OR target_bank_id IS NOT NULL AND confirmed_at IS NOT NULL)`
- `withdrawal_bank_changes_pkey`: `PRIMARY KEY (id)`
- `withdrawal_bank_changes_session_id_user_id_fkey`: `FOREIGN KEY (session_id, user_id) REFERENCES auth_sessions(id, user_id) ON DELETE RESTRICT`
- `withdrawal_bank_changes_source_bank_id_user_id_fkey`: `FOREIGN KEY (source_bank_id, user_id) REFERENCES withdrawal_banks(id, user_id) ON DELETE RESTRICT`
- `withdrawal_bank_changes_status_check`: `CHECK (status::text = ANY (ARRAY['draft'::character varying, 'verifying'::character varying, 'complete'::character varying, 'rejected'::character varying, 'expired'::character varying]::text[]))`
- `withdrawal_bank_changes_target_bank_id_user_id_fkey`: `FOREIGN KEY (target_bank_id, user_id) REFERENCES withdrawal_banks(id, user_id) ON DELETE RESTRICT`
- `withdrawal_bank_changes_user_id_fkey`: `FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE RESTRICT`
- `withdrawal_bank_changes_user_id_request_key_key`: `UNIQUE (user_id, request_key)`

Indexes (including those backing primary/unique keys):

- `withdrawal_bank_changes_active_user_key`: `CREATE UNIQUE INDEX withdrawal_bank_changes_active_user_key ON public.withdrawal_bank_changes USING btree (user_id) WHERE ((status)::text = ANY ((ARRAY['draft'::character varying, 'verifying'::character varying])::text[]))`
- `withdrawal_bank_changes_customer_code_status_idx`: `CREATE INDEX withdrawal_bank_changes_customer_code_status_idx ON public.withdrawal_bank_changes USING btree (customer_code, status)`
- `withdrawal_bank_changes_pkey`: `CREATE UNIQUE INDEX withdrawal_bank_changes_pkey ON public.withdrawal_bank_changes USING btree (id)`
- `withdrawal_bank_changes_user_id_request_key_key`: `CREATE UNIQUE INDEX withdrawal_bank_changes_user_id_request_key_key ON public.withdrawal_bank_changes USING btree (user_id, request_key)`
- `withdrawal_bank_changes_user_id_status_created_at_idx`: `CREATE INDEX withdrawal_bank_changes_user_id_status_created_at_idx ON public.withdrawal_bank_changes USING btree (user_id, status, created_at)`

## withdrawal_banks

| Column             | PostgreSQL type             | Nullable | Default                      |
| ------------------ | --------------------------- | -------- | ---------------------------- |
| id                 | uuid                        | No       | gen_random_uuid()            |
| user_id            | uuid                        | No       | —                            |
| account_hash       | character varying(64)       | No       | —                            |
| details_ciphertext | bytea                       | No       | —                            |
| customer_code      | character varying(160)      | Yes      | —                            |
| recipient_code     | character varying(160)      | Yes      | —                            |
| status             | character varying(24)       | No       | 'pending'::character varying |
| created_at         | timestamp(3) with time zone | No       | CURRENT_TIMESTAMP            |
| verified_at        | timestamp(3) with time zone | Yes      | —                            |
| is_current         | boolean                     | No       | true                         |

Relations and constraints:

- `withdrawal_banks_account_hash_key`: `UNIQUE (account_hash)`
- `withdrawal_banks_check`: `CHECK ((status::text = 'verified'::text) = (verified_at IS NOT NULL))`
- `withdrawal_banks_id_user_key`: `UNIQUE (id, user_id)`
- `withdrawal_banks_pkey`: `PRIMARY KEY (id)`
- `withdrawal_banks_status_check`: `CHECK (status::text = ANY (ARRAY['pending'::character varying, 'verified'::character varying, 'rejected'::character varying]::text[]))`
- `withdrawal_banks_user_id_fkey`: `FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE RESTRICT`

Indexes (including those backing primary/unique keys):

- `withdrawal_banks_account_hash_key`: `CREATE UNIQUE INDEX withdrawal_banks_account_hash_key ON public.withdrawal_banks USING btree (account_hash)`
- `withdrawal_banks_current_user_key`: `CREATE UNIQUE INDEX withdrawal_banks_current_user_key ON public.withdrawal_banks USING btree (user_id) WHERE is_current`
- `withdrawal_banks_customer_code_status_idx`: `CREATE INDEX withdrawal_banks_customer_code_status_idx ON public.withdrawal_banks USING btree (customer_code, status)`
- `withdrawal_banks_id_user_key`: `CREATE UNIQUE INDEX withdrawal_banks_id_user_key ON public.withdrawal_banks USING btree (id, user_id)`
- `withdrawal_banks_pkey`: `CREATE UNIQUE INDEX withdrawal_banks_pkey ON public.withdrawal_banks USING btree (id)`
- `withdrawal_banks_user_id_is_current_idx`: `CREATE INDEX withdrawal_banks_user_id_is_current_idx ON public.withdrawal_banks USING btree (user_id, is_current)`

## withdrawals

| Column                   | PostgreSQL type             | Nullable | Default                                    |
| ------------------------ | --------------------------- | -------- | ------------------------------------------ |
| id                       | uuid                        | No       | —                                          |
| user_id                  | uuid                        | No       | —                                          |
| wallet_id                | uuid                        | No       | —                                          |
| bank_id                  | uuid                        | No       | —                                          |
| session_id               | uuid                        | No       | —                                          |
| request_key              | uuid                        | No       | —                                          |
| request_hash             | character varying(64)       | No       | —                                          |
| reference                | character varying(160)      | No       | —                                          |
| amount_kobo              | bigint                      | No       | —                                          |
| fee_kobo                 | bigint                      | No       | —                                          |
| levy_kobo                | bigint                      | No       | —                                          |
| total_kobo               | bigint                      | No       | —                                          |
| hold_id                  | uuid                        | Yes      | —                                          |
| payout_id                | uuid                        | Yes      | —                                          |
| status                   | character varying(24)       | No       | 'draft'::character varying                 |
| review_required          | boolean                     | No       | false                                      |
| password_snapshot        | text                        | No       | —                                          |
| code_hash                | character varying(64)       | No       | —                                          |
| code_ciphertext          | bytea                       | No       | —                                          |
| emailed_at               | timestamp(3) with time zone | Yes      | —                                          |
| attempts                 | integer                     | No       | 0                                          |
| expires_at               | timestamp(3) with time zone | No       | —                                          |
| created_at               | timestamp(3) with time zone | No       | CURRENT_TIMESTAMP                          |
| confirmed_at             | timestamp(3) with time zone | Yes      | —                                          |
| attempted_at             | timestamp(3) with time zone | Yes      | —                                          |
| checked_at               | timestamp(3) with time zone | Yes      | —                                          |
| settled_fee_kobo         | bigint                      | Yes      | —                                          |
| returned_kobo            | bigint                      | Yes      | —                                          |
| processing_issue         | character varying(32)       | Yes      | —                                          |
| number                   | bigint                      | No       | nextval('withdrawal_number_seq'::regclass) |
| review_reasons           | text[]                      | No       | '{}'::text[]                               |
| decided_by_id            | uuid                        | Yes      | —                                          |
| decided_at               | timestamp(3) with time zone | Yes      | —                                          |
| decision_note_ciphertext | bytea                       | Yes      | —                                          |
| id_requested_at          | timestamp(3) with time zone | Yes      | —                                          |
| id_requested_by_id       | uuid                        | Yes      | —                                          |
| failure_reason           | character varying(200)      | Yes      | —                                          |
| retry_of_id              | uuid                        | Yes      | —                                          |
| levy_status              | character varying(10)       | Yes      | —                                          |
| levy_hold_id             | uuid                        | Yes      | —                                          |
| levy_decided_by_id       | uuid                        | Yes      | —                                          |
| levy_decided_at          | timestamp(3) with time zone | Yes      | —                                          |
| levy_note_ciphertext     | bytea                       | Yes      | —                                          |
| id_received_at           | timestamp(3) with time zone | Yes      | —                                          |
| id_received_by_id        | uuid                        | Yes      | —                                          |

Relations and constraints:

- `withdrawal_bank_owner`: `FOREIGN KEY (bank_id, user_id) REFERENCES withdrawal_banks(id, user_id) ON DELETE RESTRICT`
- `withdrawal_hold_wallet`: `FOREIGN KEY (hold_id, wallet_id) REFERENCES wallet_holds(id, wallet_id) ON DELETE RESTRICT`
- `withdrawal_payout_wallet`: `FOREIGN KEY (payout_id, wallet_id) REFERENCES ledger_transactions(id, wallet_id) ON DELETE RESTRICT`
- `withdrawal_receipt_amounts`: `CHECK ((settled_fee_kobo IS NULL OR settled_fee_kobo >= 0 AND settled_fee_kobo <= total_kobo) AND (returned_kobo IS NULL OR returned_kobo >= 0 AND returned_kobo <= total_kobo))`
- `withdrawal_success_receipt`: `CHECK (status::text <> 'success'::text OR payout_id IS NOT NULL)`
- `withdrawals_amount_kobo_check`: `CHECK (amount_kobo >= 1 AND amount_kobo <= '9007199254740991'::bigint)`
- `withdrawals_attempts_check`: `CHECK (attempts >= 0 AND attempts <= 5)`
- `withdrawals_bank_id_fkey`: `FOREIGN KEY (bank_id) REFERENCES withdrawal_banks(id) ON DELETE RESTRICT`
- `withdrawals_check`: `CHECK (total_kobo::numeric = (amount_kobo::numeric + fee_kobo::numeric + levy_kobo::numeric))`
- `withdrawals_decided_by_id_fkey`: `FOREIGN KEY (decided_by_id) REFERENCES users(id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `withdrawals_fee_kobo_check`: `CHECK (fee_kobo >= 0)`
- `withdrawals_hold_id_fkey`: `FOREIGN KEY (hold_id) REFERENCES wallet_holds(id) ON DELETE RESTRICT`
- `withdrawals_hold_id_key`: `UNIQUE (hold_id)`
- `withdrawals_hold_id_wallet_id_key`: `UNIQUE (hold_id, wallet_id)`
- `withdrawals_id_received_by_id_fkey`: `FOREIGN KEY (id_received_by_id) REFERENCES users(id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `withdrawals_id_received_needs_request`: `CHECK (id_received_at IS NULL OR id_requested_at IS NOT NULL)`
- `withdrawals_id_received_not_own`: `CHECK (id_received_by_id IS NULL OR id_received_by_id <> user_id)`
- `withdrawals_id_received_pair`: `CHECK ((id_received_at IS NULL) = (id_received_by_id IS NULL))`
- `withdrawals_id_requested_by_id_fkey`: `FOREIGN KEY (id_requested_by_id) REFERENCES users(id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `withdrawals_levy_decided`: `CHECK (COALESCE(levy_status::text = ANY (ARRAY['returned'::character varying, 'kept'::character varying]::text[]), false) = (levy_decided_by_id IS NOT NULL AND levy_decided_at IS NOT NULL AND levy_note_ciphertext IS NOT NULL))`
- `withdrawals_levy_decided_by_id_fkey`: `FOREIGN KEY (levy_decided_by_id) REFERENCES users(id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `withdrawals_levy_hold_fkey`: `FOREIGN KEY (levy_hold_id, wallet_id) REFERENCES wallet_holds(id, wallet_id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `withdrawals_levy_hold_key`: `UNIQUE (levy_hold_id, wallet_id)`
- `withdrawals_levy_hold_pair`: `CHECK (levy_hold_id IS NULL OR levy_status IS NOT NULL)`
- `withdrawals_levy_kobo_check`: `CHECK (levy_kobo >= 0)`
- `withdrawals_levy_needs_failure`: `CHECK (levy_status IS NULL OR levy_kobo > 0 AND (status::text = ANY (ARRAY['failed'::character varying, 'reversed'::character varying]::text[])))`
- `withdrawals_levy_not_own_decision`: `CHECK (levy_decided_by_id IS NULL OR levy_decided_by_id <> user_id)`
- `withdrawals_levy_status_check`: `CHECK (levy_status IS NULL OR (levy_status::text = ANY (ARRAY['waiting'::character varying, 'returned'::character varying, 'kept'::character varying]::text[])))`
- `withdrawals_not_own_decision`: `CHECK (decided_by_id IS NULL OR decided_by_id <> user_id)`
- `withdrawals_number_key`: `UNIQUE (number)`
- `withdrawals_payout_id_fkey`: `FOREIGN KEY (payout_id) REFERENCES ledger_transactions(id) ON DELETE RESTRICT`
- `withdrawals_pkey`: `PRIMARY KEY (id)`
- `withdrawals_processing_issue_check`: `CHECK (processing_issue IS NULL OR (processing_issue::text = ANY (ARRAY['provider_account'::character varying, 'low_balance'::character varying]::text[])))`
- `withdrawals_reference_key`: `UNIQUE (reference)`
- `withdrawals_reservation_state`: `CHECK ((status::text = ANY (ARRAY['draft'::character varying, 'cancelled'::character varying]::text[])) OR hold_id IS NOT NULL AND confirmed_at IS NOT NULL)`
- `withdrawals_retry_of_id_fkey`: `FOREIGN KEY (retry_of_id) REFERENCES withdrawals(id) ON UPDATE RESTRICT ON DELETE RESTRICT`
- `withdrawals_retry_of_key`: `UNIQUE (retry_of_id)`
- `withdrawals_review_reasons_check`: `CHECK (review_reasons <@ ARRAY['over_limit'::text, 'unspent_topup'::text, 'account_held'::text, 'bank_funds'::text, 'risk_check'::text])`
- `withdrawals_session_id_fkey`: `FOREIGN KEY (session_id) REFERENCES auth_sessions(id) ON DELETE RESTRICT`
- `withdrawals_session_id_user_id_fkey`: `FOREIGN KEY (session_id, user_id) REFERENCES auth_sessions(id, user_id) ON DELETE RESTRICT`
- `withdrawals_status_check`: `CHECK (status::text = ANY (ARRAY['draft'::character varying, 'review'::character varying, 'id_requested'::character varying, 'queued'::character varying, 'processing'::character varying, 'pending'::character varying, 'success'::character varying, 'failed'::character varying, 'reversed'::character varying, 'rejected'::character varying, 'cancelled'::character varying]::text[]))`
- `withdrawals_total_kobo_check`: `CHECK (total_kobo >= 1 AND total_kobo <= '9007199254740991'::bigint)`
- `withdrawals_user_id_fkey`: `FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE RESTRICT`
- `withdrawals_user_id_request_key_key`: `UNIQUE (user_id, request_key)`
- `withdrawals_wallet_id_fkey`: `FOREIGN KEY (wallet_id) REFERENCES wallets(id) ON DELETE RESTRICT`
- `withdrawals_wallet_id_user_id_fkey`: `FOREIGN KEY (wallet_id, user_id) REFERENCES wallets(id, user_id) ON DELETE RESTRICT`

Indexes (including those backing primary/unique keys):

- `withdrawals_attempted_idx`: `CREATE INDEX withdrawals_attempted_idx ON public.withdrawals USING btree (attempted_at) WHERE (attempted_at IS NOT NULL)`
- `withdrawals_decided_by_idx`: `CREATE INDEX withdrawals_decided_by_idx ON public.withdrawals USING btree (decided_by_id)`
- `withdrawals_hold_id_key`: `CREATE UNIQUE INDEX withdrawals_hold_id_key ON public.withdrawals USING btree (hold_id)`
- `withdrawals_hold_id_wallet_id_key`: `CREATE UNIQUE INDEX withdrawals_hold_id_wallet_id_key ON public.withdrawals USING btree (hold_id, wallet_id)`
- `withdrawals_id_received_by_idx`: `CREATE INDEX withdrawals_id_received_by_idx ON public.withdrawals USING btree (id_received_by_id)`
- `withdrawals_id_requested_by_idx`: `CREATE INDEX withdrawals_id_requested_by_idx ON public.withdrawals USING btree (id_requested_by_id)`
- `withdrawals_levy_decided_by_idx`: `CREATE INDEX withdrawals_levy_decided_by_idx ON public.withdrawals USING btree (levy_decided_by_id)`
- `withdrawals_levy_hold_key`: `CREATE UNIQUE INDEX withdrawals_levy_hold_key ON public.withdrawals USING btree (levy_hold_id, wallet_id)`
- `withdrawals_levy_waiting_idx`: `CREATE INDEX withdrawals_levy_waiting_idx ON public.withdrawals USING btree (levy_status, id) WHERE ((levy_status)::text = 'waiting'::text)`
- `withdrawals_number_key`: `CREATE UNIQUE INDEX withdrawals_number_key ON public.withdrawals USING btree (number)`
- `withdrawals_pkey`: `CREATE UNIQUE INDEX withdrawals_pkey ON public.withdrawals USING btree (id)`
- `withdrawals_queue_idx`: `CREATE INDEX withdrawals_queue_idx ON public.withdrawals USING btree (status, confirmed_at, id) WHERE (confirmed_at IS NOT NULL)`
- `withdrawals_reference_key`: `CREATE UNIQUE INDEX withdrawals_reference_key ON public.withdrawals USING btree (reference)`
- `withdrawals_retry_of_key`: `CREATE UNIQUE INDEX withdrawals_retry_of_key ON public.withdrawals USING btree (retry_of_id)`
- `withdrawals_status_checked_at_id_idx`: `CREATE INDEX withdrawals_status_checked_at_id_idx ON public.withdrawals USING btree (status, checked_at, id)`
- `withdrawals_user_id_confirmed_at_status_id_idx`: `CREATE INDEX withdrawals_user_id_confirmed_at_status_id_idx ON public.withdrawals USING btree (user_id, confirmed_at, status, id)`
- `withdrawals_user_id_created_at_id_idx`: `CREATE INDEX withdrawals_user_id_created_at_id_idx ON public.withdrawals USING btree (user_id, created_at, id)`
- `withdrawals_user_id_request_key_key`: `CREATE UNIQUE INDEX withdrawals_user_id_request_key_key ON public.withdrawals USING btree (user_id, request_key)`

## Ledger triggers

All ledger accounts, journals and postings are immutable. Posting inserts must occur in the same PostgreSQL transaction as their journal (`writer_xid` records the full transaction ID). Deferred constraint triggers run at commit and reject empty or unbalanced journals. Ledger accounts bind each wallet’s available/held accounts uniquely; system accounts have no wallet. All accounts and journals are NGN-only. T05 adds deferred wallet row locking and rejects negative balances, unsafe total funds, held balances that differ from active reservations, foreign-wallet postings and journal metadata that differs from postings. Hold transitions cannot reduce reservations, change ownership or reopen settled holds; holds cannot be deleted. Legacy system-only journals may omit wallet metadata. Fee calculations and proxy bidding remain in the shared rules and later integrations.

## Funding intent guards

The payments_accepted_intent_immutable trigger freezes accepted funding ownership, references, currency, gross/fee/net amounts, method, card tier, policy, retry key and consent time. An issued encrypted checkout URL cannot be replaced and a credited payment cannot be downgraded. Legacy rows without funding metadata remain compatible. Funding refund requests are encrypted audit events with idempotent receipts; requesting a refund does not move or reserve money.

## Search outbox trigger

The lots_enqueue_search_change trigger calls enqueue_lot_search_change after every lot insert/update. It coalesces pending changes by lot UUID and assigns a new bigint version from search_index_revision_seq. The outbox row commits or rolls back with its lot change. The partial pending index covers rows whose version exceeds applied_version. Only a successfully completed Meilisearch task permits acknowledgement of the exact version read; a concurrent newer version remains pending. This projection never writes bids or ledger entries. Existing lots are backfilled by the additive migration without changing their status.

## Accepted bid history guards

bid_acceptances stores one immutable, namespace-scoped stream receipt per funded intent. Its unique namespace/stream ID and intent primary key prevent replay duplication. Each receipt owns one request bid and, when the previous leader counters, one counter bid; unique acceptance/role keys prevent duplicate projections. The bids_immutable and bid_acceptances_immutable triggers reject updates and deletes. The original positive amount and max-at-least-amount checks remain enforced. Full private leader/result snapshots belong to the receipt, not public DTOs. Persistence never writes ledger postings or determines settlement.

## Bid funding guards

Bid funding intents bind a buyer-owned session, wallet, lot, immutable request fingerprint and optional additive wallet hold. Composite foreign keys enforce session/wallet ownership; a hold may belong to one intent only. Amount checks enforce safe integer kobo. Funding contract fields cannot change after insertion, settled intent rows cannot reopen, and rows cannot be deleted. The runtime namespace pins the Redis process identity; a mismatch pauses acceptance and release pending reviewed reconciliation. Once a runtime exists, auth-session revocation and user eligibility/strike changes require a transaction-local bid fence marker set only after Redis revocation succeeds. Staff eligibility mutation APIs must use this boundary when added; direct unfenced SQL changes are rejected.

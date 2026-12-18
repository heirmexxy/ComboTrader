// SQLite data layer. Money is always stored as integer kobo (₦1 = 100 kobo).
// Queries use plain, portable SQL so the store can move to PostgreSQL later.
import { DatabaseSync, type StatementSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { config } from './config';

type Param = string | number | bigint | null | Uint8Array | boolean | undefined;

let db: DatabaseSync;
const stmts = new Map<string, StatementSync>();

function norm(p: Param[]) {
  return p.map((v) => (v === undefined ? null : typeof v === 'boolean' ? (v ? 1 : 0) : v)) as any[];
}
function stmt(sql: string) {
  let s = stmts.get(sql);
  if (!s) { s = db.prepare(sql); stmts.set(sql, s); }
  return s;
}

export const q = {
  get<T = any>(sql: string, ...p: Param[]): T | undefined { return stmt(sql).get(...norm(p)) as T | undefined; },
  all<T = any>(sql: string, ...p: Param[]): T[] { return stmt(sql).all(...norm(p)) as T[]; },
  run(sql: string, ...p: Param[]) {
    const r = stmt(sql).run(...norm(p));
    return { id: Number(r.lastInsertRowid), changes: Number(r.changes) };
  },
  val<T = any>(sql: string, ...p: Param[]): T | undefined {
    const row = stmt(sql).get(...norm(p)) as any;
    return row ? (Object.values(row)[0] as T) : undefined;
  },
  insert(table: string, data: Record<string, Param>) {
    const keys = Object.keys(data);
    return q.run(`INSERT INTO ${table} (${keys.join(',')}) VALUES (${keys.map(() => '?').join(',')})`, ...keys.map((k) => data[k]));
  },
  update(table: string, id: number, data: Record<string, Param>) {
    const keys = Object.keys(data);
    return q.run(`UPDATE ${table} SET ${keys.map((k) => `${k}=?`).join(',')} WHERE id=?`, ...keys.map((k) => data[k]), id);
  },
};

let depth = 0;
/** Runs fn atomically. Nested calls use savepoints. */
export function tx<T>(fn: () => T): T {
  const sp = `sp${depth}`;
  if (depth === 0) db.exec('BEGIN IMMEDIATE'); else db.exec(`SAVEPOINT ${sp}`);
  depth++;
  try {
    const r = fn();
    depth--;
    if (depth === 0) db.exec('COMMIT'); else db.exec(`RELEASE ${sp}`);
    return r;
  } catch (e) {
    depth--;
    if (depth === 0) db.exec('ROLLBACK'); else db.exec(`ROLLBACK TO ${sp}; RELEASE ${sp}`);
    throw e;
  }
}

export const now = () => new Date().toISOString();

const MIGRATIONS: string[] = [
`
CREATE TABLE users (
  id INTEGER PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  phone TEXT,
  password_hash TEXT,
  first_name TEXT NOT NULL,
  last_name TEXT NOT NULL,
  country TEXT NOT NULL DEFAULT 'NG',
  city TEXT,
  lang TEXT NOT NULL DEFAULT 'en',
  role TEXT NOT NULL DEFAULT 'champion',
  admin_roles TEXT NOT NULL DEFAULT '',
  email_verified_at TEXT,
  phone_verified_at TEXT,
  totp_secret TEXT,
  totp_enabled INTEGER NOT NULL DEFAULT 0,
  kyc_status TEXT NOT NULL DEFAULT 'none',
  kyc_method TEXT,
  kyc_note TEXT,
  id_doc_path TEXT,
  paystack_customer_code TEXT,
  referral_code TEXT NOT NULL UNIQUE,
  referred_by INTEGER REFERENCES users(id),
  feed_opt_in INTEGER NOT NULL DEFAULT 1,
  circle_pilot INTEGER NOT NULL DEFAULT 0,
  google_id TEXT UNIQUE,
  status TEXT NOT NULL DEFAULT 'active',
  notif_email INTEGER NOT NULL DEFAULT 1,
  notif_sms INTEGER NOT NULL DEFAULT 1,
  next_of_kin_name TEXT,
  next_of_kin_phone TEXT,
  onboarded INTEGER NOT NULL DEFAULT 0,
  notes TEXT,
  created_at TEXT NOT NULL,
  last_login_at TEXT,
  last_active_at TEXT
);
CREATE TABLE sessions (
  id INTEGER PRIMARY KEY,
  token_hash TEXT NOT NULL UNIQUE,
  user_id INTEGER NOT NULL REFERENCES users(id),
  twofa_ok INTEGER NOT NULL DEFAULT 1,
  ip TEXT, ua TEXT,
  created_at TEXT NOT NULL,
  last_seen TEXT NOT NULL,
  expires_at TEXT NOT NULL
);
CREATE INDEX sessions_user ON sessions(user_id);
CREATE TABLE tokens (
  id INTEGER PRIMARY KEY,
  user_id INTEGER REFERENCES users(id),
  kind TEXT NOT NULL,
  token_hash TEXT NOT NULL,
  data TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  expires_at TEXT NOT NULL,
  used_at TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX tokens_lookup ON tokens(kind, token_hash);
CREATE TABLE login_events (
  id INTEGER PRIMARY KEY, user_id INTEGER, email TEXT, ip TEXT, ua TEXT, success INTEGER, created_at TEXT NOT NULL
);
CREATE TABLE bank_accounts (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id),
  country TEXT NOT NULL DEFAULT 'NG',
  bank_code TEXT, bank_name TEXT,
  account_number TEXT NOT NULL,
  account_name TEXT,
  recipient_code TEXT,
  name_match INTEGER NOT NULL DEFAULT 0,
  active INTEGER NOT NULL DEFAULT 1,
  hold_until TEXT,
  details TEXT,
  created_at TEXT NOT NULL
);

-- Double-entry ledger: every journal's entries sum to zero.
CREATE TABLE ledger_accounts (
  id INTEGER PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,
  kind TEXT NOT NULL,
  user_id INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL
);
CREATE TABLE journals (
  id INTEGER PRIMARY KEY,
  kind TEXT NOT NULL,
  ref TEXT,
  memo TEXT,
  user_id INTEGER,
  created_by INTEGER,
  approved_by INTEGER,
  created_at TEXT NOT NULL
);
CREATE UNIQUE INDEX journals_kind_ref ON journals(kind, ref) WHERE ref IS NOT NULL;
CREATE TABLE entries (
  id INTEGER PRIMARY KEY,
  journal_id INTEGER NOT NULL REFERENCES journals(id),
  account_id INTEGER NOT NULL REFERENCES ledger_accounts(id),
  amount INTEGER NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX entries_account ON entries(account_id);

CREATE TABLE payments (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id),
  reference TEXT NOT NULL UNIQUE,
  amount INTEGER NOT NULL,
  fee INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'pending',
  channel TEXT, currency TEXT NOT NULL DEFAULT 'NGN',
  demo INTEGER NOT NULL DEFAULT 0,
  paid_at TEXT, raw TEXT,
  created_at TEXT NOT NULL
);
CREATE TABLE withdrawals (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id),
  bank_account_id INTEGER REFERENCES bank_accounts(id),
  amount INTEGER NOT NULL,
  route TEXT NOT NULL DEFAULT 'paystack',
  status TEXT NOT NULL DEFAULT 'requested',
  reference TEXT NOT NULL UNIQUE,
  transfer_code TEXT,
  approved_by INTEGER, approved_at TEXT,
  second_approver INTEGER,
  note TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE commodities (
  code TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  bag_kg INTEGER NOT NULL DEFAULT 100,
  active INTEGER NOT NULL DEFAULT 1,
  sort INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE lots (
  id INTEGER PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,
  commodity TEXT NOT NULL REFERENCES commodities(code),
  title TEXT NOT NULL,
  description TEXT,
  region TEXT,
  buyer_type TEXT NOT NULL,
  buyer_name TEXT,
  contract_ref TEXT,
  contract_path TEXT,
  tonnage REAL NOT NULL,
  farmers INTEGER NOT NULL DEFAULT 0,
  target_amount INTEGER NOT NULL,
  min_commit INTEGER NOT NULL,
  period_months INTEGER NOT NULL,
  rate_bps INTEGER NOT NULL,
  closes_at TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'draft',
  started_at TEXT,
  matures_at TEXT,
  circles_enabled INTEGER NOT NULL DEFAULT 0,
  created_by INTEGER,
  created_at TEXT NOT NULL
);
CREATE TABLE trades (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id),
  lot_id INTEGER NOT NULL REFERENCES lots(id),
  circle_id INTEGER,
  slots INTEGER,
  amount INTEGER NOT NULL,
  rate_bps INTEGER NOT NULL,
  period_months INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'active',
  start_at TEXT NOT NULL,
  matures_at TEXT NOT NULL,
  earnings INTEGER,
  paid_at TEXT,
  certificate_no TEXT NOT NULL UNIQUE,
  share_token TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX trades_user ON trades(user_id);
CREATE INDEX trades_lot ON trades(lot_id);
CREATE TABLE trail_events (
  id INTEGER PRIMARY KEY,
  lot_id INTEGER NOT NULL REFERENCES lots(id),
  stage TEXT NOT NULL,
  note TEXT,
  photo_path TEXT,
  happened_at TEXT NOT NULL,
  created_by INTEGER,
  created_at TEXT NOT NULL
);
CREATE TABLE circles (
  id INTEGER PRIMARY KEY,
  lot_id INTEGER NOT NULL REFERENCES lots(id),
  name TEXT NOT NULL,
  creator_id INTEGER REFERENCES users(id),
  is_private INTEGER NOT NULL DEFAULT 0,
  invite_code TEXT NOT NULL UNIQUE,
  slots INTEGER NOT NULL,
  slot_price INTEGER NOT NULL,
  max_slots_per_user INTEGER NOT NULL,
  deadline TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'filling',
  filled_at TEXT,
  nudged80 INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
CREATE TABLE circle_slots (
  id INTEGER PRIMARY KEY,
  circle_id INTEGER NOT NULL REFERENCES circles(id),
  user_id INTEGER NOT NULL REFERENCES users(id),
  slots INTEGER NOT NULL,
  amount INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'reserved',
  created_at TEXT NOT NULL
);
CREATE TABLE referral_rewards (
  id INTEGER PRIMARY KEY,
  referrer_id INTEGER NOT NULL REFERENCES users(id),
  referred_id INTEGER NOT NULL UNIQUE REFERENCES users(id),
  trade_id INTEGER,
  amount INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'credited',
  flagged TEXT,
  created_at TEXT NOT NULL
);
CREATE TABLE waitlist (
  id INTEGER PRIMARY KEY,
  user_id INTEGER, email TEXT, commodity TEXT NOT NULL,
  notified_at TEXT, created_at TEXT NOT NULL
);

CREATE TABLE price_sources (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  kind TEXT NOT NULL,
  url TEXT,
  config TEXT NOT NULL DEFAULT '{}',
  enabled INTEGER NOT NULL DEFAULT 1,
  last_run_at TEXT, last_status TEXT
);
CREATE TABLE prices (
  id INTEGER PRIMARY KEY,
  commodity TEXT NOT NULL REFERENCES commodities(code),
  price_per_kg INTEGER NOT NULL,
  market TEXT,
  source_id INTEGER REFERENCES price_sources(id),
  source_name TEXT,
  observed_on TEXT NOT NULL,
  change_pct REAL,
  status TEXT NOT NULL DEFAULT 'published',
  reviewed_by INTEGER,
  created_at TEXT NOT NULL
);
CREATE INDEX prices_commodity ON prices(commodity, observed_on);

CREATE TABLE activity (
  id INTEGER PRIMARY KEY,
  kind TEXT NOT NULL,
  user_id INTEGER,
  data TEXT NOT NULL DEFAULT '{}',
  hidden INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
CREATE TABLE notifications (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id),
  title TEXT NOT NULL, body TEXT, link TEXT,
  read_at TEXT, created_at TEXT NOT NULL
);
CREATE TABLE outbox (
  id INTEGER PRIMARY KEY,
  channel TEXT NOT NULL,
  recipient TEXT NOT NULL,
  subject TEXT, body TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'queued',
  error TEXT, attempts INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL, sent_at TEXT
);
CREATE TABLE nudges (
  user_id INTEGER NOT NULL, kind TEXT NOT NULL, ref TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  PRIMARY KEY (user_id, kind, ref)
);
CREATE TABLE push_subscriptions (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id),
  endpoint TEXT NOT NULL UNIQUE,
  p256dh TEXT NOT NULL, auth TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE posts (
  id INTEGER PRIMARY KEY,
  slug TEXT NOT NULL,
  lang TEXT NOT NULL DEFAULT 'en',
  title TEXT NOT NULL,
  excerpt TEXT,
  body TEXT NOT NULL,
  category TEXT NOT NULL,
  author TEXT NOT NULL,
  cover_path TEXT,
  status TEXT NOT NULL DEFAULT 'draft',
  publish_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (slug, lang)
);
CREATE TABLE faqs (
  id INTEGER PRIMARY KEY, lang TEXT NOT NULL DEFAULT 'en', q TEXT NOT NULL, a TEXT NOT NULL, sort INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE page_text (
  key TEXT NOT NULL, lang TEXT NOT NULL, value TEXT NOT NULL, PRIMARY KEY (key, lang)
);
CREATE TABLE subscribers (
  id INTEGER PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  lang TEXT NOT NULL DEFAULT 'en',
  user_id INTEGER,
  status TEXT NOT NULL DEFAULT 'pending',
  token TEXT NOT NULL,
  created_at TEXT NOT NULL,
  confirmed_at TEXT
);
CREATE TABLE newsletters (
  id INTEGER PRIMARY KEY,
  subject TEXT NOT NULL, body TEXT NOT NULL,
  segment TEXT NOT NULL DEFAULT 'all',
  lang TEXT,
  status TEXT NOT NULL DEFAULT 'draft',
  send_at TEXT, sent_count INTEGER NOT NULL DEFAULT 0,
  created_by INTEGER, created_at TEXT NOT NULL
);
CREATE TABLE tickets (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id),
  subject TEXT NOT NULL, body TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open',
  reply TEXT,
  created_at TEXT NOT NULL
);
CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE audit_log (
  id INTEGER PRIMARY KEY,
  actor_id INTEGER, action TEXT NOT NULL, target TEXT, detail TEXT, ip TEXT,
  created_at TEXT NOT NULL
);
CREATE TABLE job_runs (name TEXT PRIMARY KEY, last_run TEXT NOT NULL, last_status TEXT);
CREATE TABLE fx_rates (currency TEXT PRIMARY KEY, per_ngn REAL NOT NULL, updated_at TEXT NOT NULL);
CREATE TABLE contact_messages (
  id INTEGER PRIMARY KEY, name TEXT, email TEXT, message TEXT NOT NULL, created_at TEXT NOT NULL, handled INTEGER NOT NULL DEFAULT 0
);
`,
`
CREATE TABLE adjustments (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id),
  amount INTEGER NOT NULL,
  reason TEXT NOT NULL,
  created_by INTEGER NOT NULL,
  approved_by INTEGER,
  status TEXT NOT NULL DEFAULT 'pending',
  created_at TEXT NOT NULL
);
`,
`
ALTER TABLE trades ADD COLUMN original_matures_at TEXT;
ALTER TABLE trades ADD COLUMN delay_reason TEXT;
`,
`
-- Keep Growing (rollover), gifts, account closure, WhatsApp
ALTER TABLE users ADD COLUMN rollover_default TEXT NOT NULL DEFAULT 'off';
ALTER TABLE users ADD COLUMN closed_at TEXT;
ALTER TABLE users ADD COLUMN whatsapp_opt_in INTEGER NOT NULL DEFAULT 0;
ALTER TABLE trades ADD COLUMN rollover TEXT NOT NULL DEFAULT 'off';
ALTER TABLE trades ADD COLUMN rolled_to INTEGER;
ALTER TABLE trades ADD COLUMN gift_id INTEGER;
CREATE TABLE rollovers (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id),
  from_trade_id INTEGER NOT NULL UNIQUE REFERENCES trades(id),
  amount INTEGER NOT NULL,
  commodity TEXT,
  status TEXT NOT NULL DEFAULT 'pending',
  to_trade_id INTEGER,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL
);

-- Buyer receivables and Kitovu's cash position (Kitovu pays Champions on time from its balance sheet)
ALTER TABLE lots ADD COLUMN buyer_amount INTEGER;
ALTER TABLE lots ADD COLUMN buyer_due_at TEXT;
CREATE TABLE buyer_payments (
  id INTEGER PRIMARY KEY,
  lot_id INTEGER NOT NULL REFERENCES lots(id),
  amount INTEGER NOT NULL,
  received_at TEXT NOT NULL,
  note TEXT,
  created_by INTEGER,
  created_at TEXT NOT NULL
);
CREATE TABLE cash_positions (
  id INTEGER PRIMARY KEY,
  amount INTEGER NOT NULL,
  credit_line INTEGER NOT NULL DEFAULT 0,
  note TEXT,
  as_of TEXT NOT NULL,
  created_by INTEGER,
  created_at TEXT NOT NULL
);

-- Harvest Plan: monthly saving toward a Trade Lot
ALTER TABLE payments ADD COLUMN purpose TEXT NOT NULL DEFAULT 'wallet';
ALTER TABLE payments ADD COLUMN plan_id INTEGER;
CREATE TABLE plans (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id),
  name TEXT NOT NULL,
  target_amount INTEGER NOT NULL,
  monthly_amount INTEGER NOT NULL,
  day_of_month INTEGER NOT NULL,
  commodity TEXT,
  authorization_code TEXT,
  card_label TEXT,
  status TEXT NOT NULL DEFAULT 'setup',
  next_charge_at TEXT,
  failures INTEGER NOT NULL DEFAULT 0,
  trade_id INTEGER,
  created_at TEXT NOT NULL,
  completed_at TEXT
);
CREATE INDEX plans_user ON plans(user_id);

-- Gift a Harvest
CREATE TABLE gifts (
  id INTEGER PRIMARY KEY,
  giver_id INTEGER NOT NULL REFERENCES users(id),
  trade_id INTEGER NOT NULL REFERENCES trades(id),
  recipient_name TEXT NOT NULL,
  recipient_email TEXT,
  recipient_phone TEXT,
  message TEXT,
  token_hash TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL DEFAULT 'sent',
  recipient_id INTEGER REFERENCES users(id),
  claimed_at TEXT,
  created_at TEXT NOT NULL
);

-- AI agents: every run is logged; every action is a proposal until approved (or auto-run if low risk and allowed)
CREATE TABLE agent_runs (
  id INTEGER PRIMARY KEY,
  agent TEXT NOT NULL,
  trigger TEXT,
  input TEXT,
  output TEXT,
  model TEXT,
  tokens_in INTEGER NOT NULL DEFAULT 0,
  tokens_out INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'ok',
  created_at TEXT NOT NULL
);
CREATE TABLE agent_actions (
  id INTEGER PRIMARY KEY,
  run_id INTEGER,
  agent TEXT NOT NULL,
  kind TEXT NOT NULL,
  risk TEXT NOT NULL DEFAULT 'medium',
  title TEXT NOT NULL,
  summary TEXT,
  payload TEXT NOT NULL DEFAULT '{}',
  target_user_id INTEGER,
  status TEXT NOT NULL DEFAULT 'proposed',
  decided_by INTEGER,
  decided_at TEXT,
  result TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX agent_actions_status ON agent_actions(status);

-- WhatsApp conversations (inbound messages and our replies)
CREATE TABLE wa_messages (
  id INTEGER PRIMARY KEY,
  wa_id TEXT,
  phone TEXT NOT NULL,
  user_id INTEGER,
  direction TEXT NOT NULL,
  body TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE UNIQUE INDEX wa_messages_waid ON wa_messages(wa_id) WHERE wa_id IS NOT NULL;
`,
`
-- Champions choose how long they stay; the rate follows the period (Settings → rates). A lot lists the periods it offers.
ALTER TABLE lots ADD COLUMN periods TEXT NOT NULL DEFAULT '4,6,9,12';
UPDATE lots SET period_months = 12 WHERE status IN ('draft','open');
`,
`
-- What the agents have learned: answers, message templates, signal weights and advice, from AI output and human decisions.
CREATE TABLE agent_lessons (
  id INTEGER PRIMARY KEY,
  agent TEXT NOT NULL,
  kind TEXT NOT NULL,            -- answer | template | signal | advice | post | stage_words
  key TEXT NOT NULL,             -- question words, situation, signal type, segment…
  lang TEXT NOT NULL DEFAULT 'en',
  content TEXT NOT NULL,         -- JSON
  source TEXT NOT NULL,          -- ai | human | rules
  active INTEGER NOT NULL DEFAULT 1,
  uses INTEGER NOT NULL DEFAULT 0,
  wins INTEGER NOT NULL DEFAULT 0,
  losses INTEGER NOT NULL DEFAULT 0,
  last_used_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX agent_lessons_lookup ON agent_lessons(agent, kind, key, lang);
-- Outcome checks: did the person take the step after the message? Scored a week later.
CREATE TABLE lesson_outcomes (
  id INTEGER PRIMARY KEY,
  lesson_id INTEGER NOT NULL,
  user_id INTEGER, lead_id INTEGER, prospect_id INTEGER,
  situation TEXT NOT NULL,
  sent_at TEXT NOT NULL,
  scored_at TEXT, won INTEGER
);
-- People who may become Champions (waitlist, newsletter, contact form, WhatsApp, imports).
CREATE TABLE leads (
  id INTEGER PRIMARY KEY,
  email TEXT, phone TEXT, name TEXT,
  lang TEXT NOT NULL DEFAULT 'en',
  source TEXT NOT NULL,           -- waitlist | newsletter | contact | whatsapp | import | referral
  consent INTEGER NOT NULL DEFAULT 0, -- 1 = they asked to hear from us or agreed to be contacted
  status TEXT NOT NULL DEFAULT 'new', -- new | contacted | signed_up | unsubscribed | bounced
  touches INTEGER NOT NULL DEFAULT 0,
  last_touch_at TEXT,
  user_id INTEGER,
  note TEXT,
  token TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE UNIQUE INDEX leads_email ON leads(email) WHERE email IS NOT NULL;
CREATE UNIQUE INDEX leads_phone ON leads(phone) WHERE phone IS NOT NULL AND email IS NULL;
-- Organisations that could bring many Champions (cooperatives, staff societies, faith groups, diaspora associations…).
CREATE TABLE prospects (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  segment TEXT NOT NULL,
  location TEXT, website TEXT, contact_name TEXT, email TEXT, phone TEXT,
  why TEXT, source TEXT NOT NULL DEFAULT 'manual', -- manual | ai_research | import
  status TEXT NOT NULL DEFAULT 'new',  -- new | contacted | replied | meeting | won | lost | do_not_contact
  touches INTEGER NOT NULL DEFAULT 0, last_touch_at TEXT,
  token TEXT NOT NULL,
  note TEXT,
  created_at TEXT NOT NULL
);
CREATE UNIQUE INDEX prospects_name ON prospects(name, location);
UPDATE settings SET value = substr(value, 1, length(value) - 1) || ',prospector"' WHERE key='agents_enabled' AND value NOT LIKE '%prospector%';
`,
`
-- Marketing: consent, where people came from, tracked links, social posts, inbound social messages, email campaigns.
ALTER TABLE users ADD COLUMN marketing_opt_in INTEGER NOT NULL DEFAULT 1;
ALTER TABLE users ADD COLUMN acq_source TEXT;
ALTER TABLE users ADD COLUMN acq_campaign TEXT;
ALTER TABLE leads ADD COLUMN campaign TEXT;
ALTER TABLE leads ADD COLUMN interest TEXT;
ALTER TABLE newsletters ADD COLUMN subject_b TEXT;
ALTER TABLE newsletters ADD COLUMN ab_scored INTEGER NOT NULL DEFAULT 0;
ALTER TABLE lots ADD COLUMN opened_at TEXT;
UPDATE lots SET opened_at = created_at WHERE status IN ('open','filled','active','completed');
CREATE TABLE links (
  id INTEGER PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,
  url TEXT NOT NULL,
  channel TEXT NOT NULL,          -- facebook | instagram | linkedin | x | telegram | email | newsletter | manual
  campaign TEXT NOT NULL,
  lesson_id INTEGER,
  clicks INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
CREATE TABLE link_clicks (
  id INTEGER PRIMARY KEY,
  link_id INTEGER NOT NULL,
  user_id INTEGER, lead_id INTEGER,
  visitor TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX link_clicks_link ON link_clicks(link_id);
CREATE TABLE social_posts (
  id INTEGER PRIMARY KEY,
  kind TEXT NOT NULL,             -- lot | trail | prices | learn | milestone | custom
  ref TEXT,                       -- what it is about (lot code, trail event id…) so it is not repeated
  text TEXT NOT NULL,
  image_path TEXT,
  link_id INTEGER,
  channels TEXT NOT NULL,         -- channels to publish to
  status TEXT NOT NULL DEFAULT 'draft', -- draft | scheduled | published | partly | failed
  scheduled_at TEXT, published_at TEXT,
  results TEXT,                   -- JSON per channel: {id|error|manual}
  lesson_id INTEGER,
  text_short TEXT,
  scored INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
CREATE TABLE social_inbox (
  id INTEGER PRIMARY KEY,
  channel TEXT NOT NULL,          -- facebook | instagram | facebook_ads
  kind TEXT NOT NULL,             -- comment | message | lead_form
  external_id TEXT NOT NULL UNIQUE,
  author TEXT, text TEXT,
  reply TEXT, replied_at TEXT,
  lead_id INTEGER,
  created_at TEXT NOT NULL
);
CREATE TABLE campaign_sends (
  id INTEGER PRIMARY KEY,
  campaign TEXT NOT NULL,         -- welcome_1 | welcome_2 | welcome_3 | maturity | paid_out | winback | new_lot
  ref TEXT NOT NULL DEFAULT '',   -- trade or lot it was about
  user_id INTEGER NOT NULL,
  lesson_id INTEGER,
  sent_at TEXT NOT NULL,
  UNIQUE (campaign, ref, user_id)
);
UPDATE settings SET value = substr(value, 1, length(value) - 1) || ',social,email\"' WHERE key='agents_enabled' AND value NOT LIKE '%social%';
`,
`
-- Marketplace: Champions sell whole trades or units of them (each unit at least the unit size) to other Champions before term.
ALTER TABLE trades ADD COLUMN acquired_at TEXT;        -- when the current holder bought it on the marketplace
ALTER TABLE trades ADD COLUMN acquired_price INTEGER;  -- what the current holder paid for it
ALTER TABLE trades ADD COLUMN parent_trade_id INTEGER; -- the trade this one was split from
CREATE TABLE trade_listings (
  id INTEGER PRIMARY KEY,
  trade_id INTEGER NOT NULL REFERENCES trades(id),
  seller_id INTEGER NOT NULL REFERENCES users(id),
  unit_amount INTEGER NOT NULL,     -- principal per unit (kobo)
  units_total INTEGER NOT NULL,
  units_left INTEGER NOT NULL,
  discount_bps INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'listed', -- listed | sold | cancelled | expired
  close_reason TEXT,
  created_at TEXT NOT NULL,
  closed_at TEXT
);
CREATE INDEX trade_listings_status ON trade_listings(status);
CREATE TABLE trade_sales (
  id INTEGER PRIMARY KEY,
  listing_id INTEGER NOT NULL,
  trade_id INTEGER NOT NULL,        -- the seller's trade
  new_trade_id INTEGER NOT NULL,    -- the buyer's trade (same id when the whole trade changed hands)
  seller_id INTEGER NOT NULL, buyer_id INTEGER NOT NULL,
  units INTEGER NOT NULL,
  principal INTEGER NOT NULL, price INTEGER NOT NULL, fee INTEGER NOT NULL,
  created_at TEXT NOT NULL
);
`,
`
-- The authenticator app was replaced by codes sent by email.
UPDATE users SET totp_enabled=0, totp_secret=NULL;
`,
`
-- Website chat: the on-site assistant and chats/offline messages from Tawk.to.
CREATE TABLE chats (
  id INTEGER PRIMARY KEY,
  token TEXT NOT NULL UNIQUE,
  source TEXT NOT NULL,               -- assistant | tawk | tawk_ticket
  external_id TEXT,
  user_id INTEGER,
  name TEXT, email TEXT,
  lang TEXT NOT NULL DEFAULT 'en',
  page TEXT,
  status TEXT NOT NULL DEFAULT 'open', -- open | needs_person | with_person | answered | closed
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX chats_external ON chats(source, external_id) WHERE external_id IS NOT NULL;
CREATE TABLE chat_messages (
  id INTEGER PRIMARY KEY,
  chat_id INTEGER NOT NULL REFERENCES chats(id),
  sender TEXT NOT NULL,               -- visitor | assistant | person | system
  body TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX chat_messages_chat ON chat_messages(chat_id, id);
`,
`
-- Content library: contact lists and email sequences for opted-in contacts.
ALTER TABLE leads ADD COLUMN lists TEXT;          -- sequence,newsletter,blog
ALTER TABLE leads ADD COLUMN seq TEXT;            -- sequence in progress (nurture | diaspora | circle | network)
ALTER TABLE leads ADD COLUMN seq_step INTEGER NOT NULL DEFAULT 0;
ALTER TABLE leads ADD COLUMN seq_next_at TEXT;
CREATE INDEX leads_seq ON leads(seq, seq_next_at);
`,
`
-- Chief of Staff: tasks it assigns to agents (and their measured outcomes) and its daily briefs.
CREATE TABLE agent_tasks (
  id INTEGER PRIMARY KEY,
  assigned_to TEXT NOT NULL, kind TEXT NOT NULL, detail TEXT NOT NULL DEFAULT '{}', reason TEXT,
  status TEXT NOT NULL DEFAULT 'open', -- open | done | skipped | failed
  result TEXT, outcome TEXT, scored INTEGER NOT NULL DEFAULT 0,
  created_by TEXT NOT NULL, created_at TEXT NOT NULL, done_at TEXT
);
CREATE INDEX agent_tasks_kind ON agent_tasks(kind, created_at);
CREATE TABLE chief_briefs (
  id INTEGER PRIMARY KEY, period TEXT NOT NULL, headline TEXT NOT NULL, body TEXT NOT NULL,
  facts TEXT, mode TEXT NOT NULL, run_id INTEGER, created_at TEXT NOT NULL
);
UPDATE settings SET value = '"chief,' || substr(value, 2) WHERE key='agents_enabled' AND value NOT LIKE '%chief%';
`,
`
-- Chief of Staff decisions routed to the admin whose role owns them.
CREATE TABLE chief_recs (
  id INTEGER PRIMARY KEY, key TEXT NOT NULL, roles TEXT NOT NULL, priority INTEGER NOT NULL, text TEXT NOT NULL, link TEXT,
  status TEXT NOT NULL DEFAULT 'open', -- open | done | dismissed | resolved
  note TEXT, seen INTEGER NOT NULL DEFAULT 1, brief_id INTEGER, decided_by INTEGER, decided_at TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE INDEX chief_recs_key ON chief_recs(key, status);
`,
`
-- Marketing email is paced: each message gets a send slot.
ALTER TABLE outbox ADD COLUMN kind TEXT NOT NULL DEFAULT 'tx';
ALTER TABLE outbox ADD COLUMN send_after TEXT;
CREATE INDEX outbox_due ON outbox(status, send_after);
`,
`
-- Addresses that failed or bounced once: only a SHA-256 hash is kept, so they are never added or emailed again.
CREATE TABLE email_suppress (hash TEXT PRIMARY KEY, reason TEXT, created_at TEXT NOT NULL);
UPDATE outbox SET status='failed' WHERE kind='marketing' AND status='queued' AND attempts>0;
`,
`
-- Email pre-scan: contacts are checked (does the domain still take email?) before anything is sent.
ALTER TABLE leads ADD COLUMN email_check TEXT;      -- ok | public (webmail); NULL = not checked yet
ALTER TABLE leads ADD COLUMN email_checked_at TEXT;
ALTER TABLE leads ADD COLUMN email_tries INTEGER NOT NULL DEFAULT 0;
ALTER TABLE prospects ADD COLUMN email_check TEXT;
CREATE TABLE email_domains (domain TEXT PRIMARY KEY, verdict TEXT NOT NULL, checked_at TEXT NOT NULL);
`,
`
-- One key per mailbox (lower case, no +tag, Gmail without dots) so duplicates are found and merged.
ALTER TABLE leads ADD COLUMN email_key TEXT;
CREATE INDEX leads_email_key ON leads(email_key);
`,
`
-- Email health: the provider's id for each email and what happened to it (from the Resend/Brevo webhook).
ALTER TABLE outbox ADD COLUMN provider_id TEXT;
ALTER TABLE outbox ADD COLUMN campaign TEXT;
ALTER TABLE outbox ADD COLUMN rgroup TEXT;
ALTER TABLE outbox ADD COLUMN lesson_id INTEGER;
ALTER TABLE outbox ADD COLUMN delivered_at TEXT;
ALTER TABLE outbox ADD COLUMN delayed_at TEXT;
ALTER TABLE outbox ADD COLUMN opened_at TEXT;
ALTER TABLE outbox ADD COLUMN bounced_at TEXT;
CREATE INDEX outbox_provider ON outbox(provider_id);
`,
`
-- One row per contact import: what came in, what was added straight away, what Chidi checked and what he removed.
CREATE TABLE contact_imports (
  id INTEGER PRIMARY KEY, created_by INTEGER, source TEXT, file_rows INTEGER NOT NULL DEFAULT 0,
  imported INTEGER NOT NULL DEFAULT 0, already_contacts INTEGER NOT NULL DEFAULT 0, dup_in_file INTEGER NOT NULL DEFAULT 0,
  removed_before INTEGER NOT NULL DEFAULT 0, opted_out INTEGER NOT NULL DEFAULT 0, champions INTEGER NOT NULL DEFAULT 0,
  public_added INTEGER NOT NULL DEFAULT 0, to_check INTEGER NOT NULL DEFAULT 0,
  cleared INTEGER NOT NULL DEFAULT 0, removed_domain INTEGER NOT NULL DEFAULT 0, removed_no_answer INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'checking', created_at TEXT NOT NULL, finished_at TEXT
);
ALTER TABLE leads ADD COLUMN import_id INTEGER;
`,
`
-- What happened to each row of an import. Also removes contacts with no valid address (an early import bug).
CREATE TABLE contact_import_rows (id INTEGER PRIMARY KEY, import_id INTEGER NOT NULL, line INTEGER, email TEXT, outcome TEXT NOT NULL);
CREATE INDEX contact_import_rows_imp ON contact_import_rows(import_id, email);
DELETE FROM leads WHERE email IS NOT NULL AND (email='' OR email NOT LIKE '%_@_%._%');
DELETE FROM subscribers WHERE email='' OR email NOT LIKE '%_@_%._%';
`,
`
ALTER TABLE contact_imports ADD COLUMN removed_general INTEGER NOT NULL DEFAULT 0;
`,
`
-- Chat with Adaeze (Chief of Staff) and the standing instructions she passes on to agents.
CREATE TABLE chief_chat (id INTEGER PRIMARY KEY, admin_id INTEGER NOT NULL, role TEXT NOT NULL, text TEXT NOT NULL, actions TEXT, created_at TEXT NOT NULL);
CREATE INDEX chief_chat_admin ON chief_chat(admin_id, id);
CREATE TABLE agent_instructions (id INTEGER PRIMARY KEY, agent TEXT NOT NULL, text TEXT NOT NULL, created_by INTEGER, via TEXT, until TEXT, active INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL, ended_at TEXT);
CREATE INDEX agent_instructions_agent ON agent_instructions(agent, active);
`,
`
-- Fast lookups for paced marketing email (a big newsletter used to scan the whole outbox for every recipient).
CREATE INDEX IF NOT EXISTS outbox_kind_send ON outbox(kind, send_after);
CREATE INDEX IF NOT EXISTS outbox_kind_group_send ON outbox(kind, rgroup, send_after);
CREATE INDEX IF NOT EXISTS outbox_campaign ON outbox(campaign, status);
CREATE INDEX IF NOT EXISTS outbox_status_kind ON outbox(status, kind);
`,
`
UPDATE outbox SET send_after=NULL WHERE status='cancelled';
`,
`
-- Faster warm-up chosen by the founder (about 2 weeks for 10,000 emails); restart it today and plan the queue again.
UPDATE settings SET value = '"' || strftime('%Y-%m-%dT%H:%M:%fZ','now') || '"' WHERE key='email_warmup_start';
UPDATE settings SET value = '2000' WHERE key='sequence_daily_cap' AND CAST(value AS INTEGER) < 2000;
UPDATE settings SET value = '""' WHERE key='email_slowdown_until';
`,
`
-- Telegram bot conversations (the front door on Telegram) and linked Champion accounts.
CREATE TABLE tg_chats (chat_id TEXT PRIMARY KEY, user_id INTEGER, link_user_id INTEGER, name TEXT, username TEXT, lang TEXT, start_code TEXT, opted_out INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, last_at TEXT);
CREATE TABLE tg_messages (id INTEGER PRIMARY KEY, chat_id TEXT NOT NULL, tg_id TEXT, direction TEXT NOT NULL, body TEXT, created_at TEXT NOT NULL);
CREATE INDEX tg_messages_chat ON tg_messages(chat_id, tg_id);
ALTER TABLE users ADD COLUMN telegram_chat_id TEXT;
CREATE TABLE tg_ads (id INTEGER PRIMARY KEY, code TEXT, text TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'draft', created_by INTEGER, created_at TEXT NOT NULL);
`,
`
UPDATE settings SET value = substr(value, 1, length(value) - 1) || ',follow_us"' WHERE key='email_campaigns' AND value NOT LIKE '%follow_us%';
`,`
CREATE TABLE IF NOT EXISTS job_requests (id INTEGER PRIMARY KEY, name TEXT NOT NULL, requested_by INTEGER, requested_at TEXT NOT NULL, started_at TEXT, finished_at TEXT, result TEXT);
CREATE INDEX IF NOT EXISTS job_requests_open ON job_requests(started_at, id);
CREATE INDEX IF NOT EXISTS notifications_user ON notifications(user_id, id);
CREATE INDEX IF NOT EXISTS payments_user ON payments(user_id);
CREATE INDEX IF NOT EXISTS payments_status ON payments(status);
CREATE INDEX IF NOT EXISTS withdrawals_user ON withdrawals(user_id);
CREATE INDEX IF NOT EXISTS withdrawals_status ON withdrawals(status);
CREATE INDEX IF NOT EXISTS trail_events_lot ON trail_events(lot_id);
CREATE INDEX IF NOT EXISTS circle_slots_circle ON circle_slots(circle_id);
CREATE INDEX IF NOT EXISTS circle_slots_user ON circle_slots(user_id);
CREATE INDEX IF NOT EXISTS login_events_user ON login_events(user_id);
CREATE INDEX IF NOT EXISTS bank_accounts_user ON bank_accounts(user_id);
CREATE INDEX IF NOT EXISTS tickets_user ON tickets(user_id);
CREATE INDEX IF NOT EXISTS tickets_status ON tickets(status);
CREATE INDEX IF NOT EXISTS audit_log_action ON audit_log(action);
CREATE INDEX IF NOT EXISTS agent_runs_created ON agent_runs(created_at);
CREATE INDEX IF NOT EXISTS agent_runs_agent ON agent_runs(agent);
CREATE INDEX IF NOT EXISTS social_posts_status ON social_posts(status, scheduled_at);
CREATE INDEX IF NOT EXISTS social_posts_ref ON social_posts(ref);
CREATE INDEX IF NOT EXISTS subscribers_status ON subscribers(status);
CREATE INDEX IF NOT EXISTS waitlist_email ON waitlist(email);
CREATE INDEX IF NOT EXISTS entries_journal ON entries(journal_id);
CREATE INDEX IF NOT EXISTS referral_rewards_referrer ON referral_rewards(referrer_id);
CREATE INDEX IF NOT EXISTS agent_actions_kind ON agent_actions(kind);
CREATE INDEX IF NOT EXISTS link_clicks_created ON link_clicks(created_at);
CREATE INDEX IF NOT EXISTS newsletters_status ON newsletters(status, send_at);
CREATE INDEX IF NOT EXISTS tg_chats_last ON tg_chats(last_at);
`,
];

export function openDb(file = config.dbFile) {
  if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
  db = new DatabaseSync(file);
  stmts.clear();
  // journal_size_limit: after a big burst of writes (a newsletter, a re-plan) the write-ahead log shrinks back to 64 MB
  // instead of staying at its largest size and slowing reads.
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000; PRAGMA journal_size_limit = 67108864;');
  const v = Number((db.prepare('PRAGMA user_version').get() as any).user_version);
  for (let i = v; i < MIGRATIONS.length; i++) {
    db.exec('BEGIN');
    db.exec(MIGRATIONS[i]);
    db.exec(`PRAGMA user_version = ${i + 1}`);
    db.exec('COMMIT');
  }
  return db;
}

export function rawDb() { return db; }

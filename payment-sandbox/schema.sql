-- Sandbox only. No client documents, names, email addresses or card details.
CREATE TABLE IF NOT EXISTS payment_orders (
  id TEXT PRIMARY KEY,
  reference TEXT NOT NULL UNIQUE,
  secret_hash TEXT NOT NULL,
  plan TEXT NOT NULL CHECK(plan IN ('single','bundle')),
  expected_cents INTEGER NOT NULL,
  remaining INTEGER NOT NULL DEFAULT 0 CHECK(remaining >= 0),
  created_at INTEGER NOT NULL,
  paid_at INTEGER,
  expires_at INTEGER,
  capture_id TEXT UNIQUE
);
CREATE TABLE IF NOT EXISTS payment_redemptions (
  order_id TEXT NOT NULL REFERENCES payment_orders(id),
  request_id TEXT NOT NULL,
  redeemed_at INTEGER NOT NULL,
  PRIMARY KEY(order_id,request_id)
);
CREATE TRIGGER IF NOT EXISTS debit_one_export
AFTER INSERT ON payment_redemptions
BEGIN
  UPDATE payment_orders SET remaining=remaining-1 WHERE id=NEW.order_id;
END;

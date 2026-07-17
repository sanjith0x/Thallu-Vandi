-- Thalluvandi core schema (SQLite)
-- Money is stored as integer cents to avoid float drift.

PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  phone TEXT UNIQUE NOT NULL,
  email TEXT UNIQUE,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'customer' CHECK(role IN ('customer','vendor','admin')),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS vendors (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  business_name TEXT NOT NULL,
  emoji TEXT NOT NULL DEFAULT '🏪',
  status TEXT NOT NULL DEFAULT 'ONLINE' CHECK(status IN ('ONLINE','BUSY','CLOSED')),
  closing_time TEXT NOT NULL DEFAULT '21:00',
  khata_enabled INTEGER NOT NULL DEFAULT 0,
  khata_default_limit_cents INTEGER NOT NULL DEFAULT 50000,
  image_url TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_vendors_user ON vendors(user_id);

CREATE TABLE IF NOT EXISTS categories (
  id TEXT PRIMARY KEY,
  name TEXT UNIQUE NOT NULL
);

CREATE TABLE IF NOT EXISTS products (
  id TEXT PRIMARY KEY,
  vendor_id TEXT NOT NULL REFERENCES vendors(id) ON DELETE CASCADE,
  category_id TEXT REFERENCES categories(id) ON DELETE SET NULL,
  name TEXT NOT NULL,
  emoji TEXT NOT NULL DEFAULT '🛒',
  unit TEXT NOT NULL DEFAULT 'unit',
  price_cents INTEGER NOT NULL CHECK(price_cents >= 0),
  compare_at_price_cents INTEGER CHECK(compare_at_price_cents IS NULL OR compare_at_price_cents >= 0),
  khata_eligible INTEGER NOT NULL DEFAULT 0,
  rating REAL NOT NULL DEFAULT 5.0,
  image_url TEXT,
  description TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_products_vendor ON products(vendor_id);
CREATE INDEX IF NOT EXISTS idx_products_category ON products(category_id);

CREATE TABLE IF NOT EXISTS inventory (
  product_id TEXT PRIMARY KEY REFERENCES products(id) ON DELETE CASCADE,
  stock_qty INTEGER NOT NULL DEFAULT 0 CHECK(stock_qty >= 0),
  low_stock_threshold INTEGER NOT NULL DEFAULT 5,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS cart_items (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  product_id TEXT NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  quantity INTEGER NOT NULL CHECK(quantity > 0),
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE(user_id, product_id)
);

CREATE TABLE IF NOT EXISTS orders (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  vendor_id TEXT NOT NULL REFERENCES vendors(id),
  status TEXT NOT NULL DEFAULT 'PLACED' CHECK(status IN ('PLACED','ACCEPTED','PREPARING','DELIVERED','CANCELLED')),
  payment_method TEXT NOT NULL CHECK(payment_method IN ('COD','UPI','CARD','KHATA')),
  subtotal_cents INTEGER NOT NULL,
  delivery_fee_cents INTEGER NOT NULL DEFAULT 0,
  platform_fee_cents INTEGER NOT NULL DEFAULT 300,
  total_cents INTEGER NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_orders_user ON orders(user_id);
CREATE INDEX IF NOT EXISTS idx_orders_vendor ON orders(vendor_id);

CREATE TABLE IF NOT EXISTS order_items (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  product_id TEXT NOT NULL REFERENCES products(id),
  quantity INTEGER NOT NULL CHECK(quantity > 0),
  unit_price_cents INTEGER NOT NULL,
  sandhai_allocation_id TEXT REFERENCES sandhai_allocations(id)
);

CREATE TABLE IF NOT EXISTS khata_accounts (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  vendor_id TEXT NOT NULL REFERENCES vendors(id),
  credit_limit_cents INTEGER NOT NULL CHECK(credit_limit_cents >= 0),
  utilized_cents INTEGER NOT NULL DEFAULT 0 CHECK(utilized_cents >= 0),
  status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK(status IN ('ACTIVE','SUSPENDED')),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE(user_id, vendor_id)
);

CREATE TABLE IF NOT EXISTS khata_applications (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  vendor_id TEXT NOT NULL REFERENCES vendors(id),
  requested_limit_cents INTEGER NOT NULL CHECK(requested_limit_cents > 0),
  offered_limit_cents INTEGER,
  status TEXT NOT NULL DEFAULT 'PENDING' CHECK(status IN ('PENDING','APPROVED','CONDITIONAL','REJECTED','BLOCKED')),
  rejection_reason TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE(user_id, vendor_id)
);

CREATE TABLE IF NOT EXISTS khata_ledger (
  id TEXT PRIMARY KEY,
  khata_account_id TEXT NOT NULL REFERENCES khata_accounts(id),
  amount_cents INTEGER NOT NULL, -- positive = debit (purchase), negative = credit (repayment)
  type TEXT NOT NULL CHECK(type IN ('PURCHASE','REPAYMENT','ADJUSTMENT')),
  reference_id TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_khata_ledger_account ON khata_ledger(khata_account_id);

-- Sandhai is a weekly flash-sale window (e.g. every Wednesday 5-8pm), not an
-- always-on discount. weekday is 0=Sunday..6=Saturday; start_hour/end_hour are
-- 24h local-server-time bounds. is_active is a manual kill-switch on top of
-- the weekly schedule (both must hold for the sale to be live).
CREATE TABLE IF NOT EXISTS sandhai_events (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  weekday INTEGER NOT NULL DEFAULT 3 CHECK(weekday BETWEEN 0 AND 6),
  start_hour INTEGER NOT NULL DEFAULT 17 CHECK(start_hour BETWEEN 0 AND 23),
  end_hour INTEGER NOT NULL DEFAULT 20 CHECK(end_hour BETWEEN 1 AND 24),
  start_time TEXT NOT NULL,
  end_time TEXT NOT NULL,
  is_active INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS sandhai_allocations (
  id TEXT PRIMARY KEY,
  sandhai_event_id TEXT NOT NULL REFERENCES sandhai_events(id) ON DELETE CASCADE,
  product_id TEXT NOT NULL REFERENCES products(id),
  sandhai_price_cents INTEGER NOT NULL CHECK(sandhai_price_cents >= 0),
  allocated_qty INTEGER NOT NULL CHECK(allocated_qty > 0),
  sold_qty INTEGER NOT NULL DEFAULT 0 CHECK(sold_qty >= 0),
  reserved_qty INTEGER NOT NULL DEFAULT 0 CHECK(reserved_qty >= 0),
  CHECK(sold_qty + reserved_qty <= allocated_qty)
);

CREATE INDEX IF NOT EXISTS idx_sandhai_alloc_event ON sandhai_allocations(sandhai_event_id);
CREATE INDEX IF NOT EXISTS idx_sandhai_alloc_product ON sandhai_allocations(product_id);

-- Reviews on either a product or a vendor/shop.
CREATE TABLE IF NOT EXISTS reviews (
  id TEXT PRIMARY KEY,
  target_type TEXT NOT NULL CHECK(target_type IN ('PRODUCT','VENDOR')),
  target_id TEXT NOT NULL,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  rating INTEGER NOT NULL CHECK(rating BETWEEN 1 AND 5),
  comment TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_reviews_target ON reviews(target_type, target_id);

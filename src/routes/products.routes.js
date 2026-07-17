const express = require('express');
const { v4: uuid } = require('uuid');
const db = require('../db/connection');
const { requireAuth, requireRole, attachOwnedVendor } = require('../middleware/auth');

const router = express.Router();

const PRODUCT_SELECT = `
  SELECT
    p.id, p.name, p.emoji, p.unit, p.price_cents, p.compare_at_price_cents,
    p.khata_eligible, p.rating, p.category_id, p.image_url, p.description,
    c.name AS category_name,
    v.id AS vendor_id, v.business_name AS vendor_name, v.status AS vendor_status, v.emoji AS vendor_emoji,
    i.stock_qty
  FROM products p
  JOIN vendors v ON v.id = p.vendor_id
  LEFT JOIN categories c ON c.id = p.category_id
  LEFT JOIN inventory i ON i.product_id = p.id
`;

function serializeProduct(row) {
  return {
    id: row.id,
    name: row.name,
    emoji: row.emoji,
    unit: row.unit,
    priceCents: row.price_cents,
    compareAtPriceCents: row.compare_at_price_cents,
    khataEligible: !!row.khata_eligible,
    rating: row.rating,
    category: row.category_name,
    imageUrl: row.image_url,
    description: row.description,
    stock: row.stock_qty ?? 0,
    vendor: { id: row.vendor_id, name: row.vendor_name, status: row.vendor_status, emoji: row.vendor_emoji }
  };
}

function serializeReview(row) {
  return {
    id: row.id,
    rating: row.rating,
    comment: row.comment,
    createdAt: row.created_at,
    author: row.author_name
  };
}

// GET /api/products?category=Vegetables&q=tomato&vendorId=...
router.get('/', (req, res) => {
  const { category, q, vendorId } = req.query;
  const clauses = [];
  const params = {};

  if (category && category !== 'All') {
    clauses.push('c.name = @category');
    params.category = category;
  }
  if (q) {
    clauses.push('(p.name LIKE @q OR v.business_name LIKE @q OR c.name LIKE @q)');
    params.q = `%${q}%`;
  }
  if (vendorId) {
    clauses.push('v.id = @vendorId');
    params.vendorId = vendorId;
  }

  const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
  const rows = db.prepare(`${PRODUCT_SELECT} ${where} ORDER BY p.created_at DESC`).all(params);

  res.json({ status: 'success', resultsCount: rows.length, data: rows.map(serializeProduct) });
});

router.get('/:id', (req, res) => {
  const row = db.prepare(`${PRODUCT_SELECT} WHERE p.id = @id`).get({ id: req.params.id });
  if (!row) return res.status(404).json({ status: 'error', message: 'Product not found' });
  res.json({ status: 'success', data: serializeProduct(row) });
});

// GET /api/products/:id/reviews — public
router.get('/:id/reviews', (req, res) => {
  const rows = db.prepare(`
    SELECT r.id, r.rating, r.comment, r.created_at, u.name AS author_name
    FROM reviews r JOIN users u ON u.id = r.user_id
    WHERE r.target_type = 'PRODUCT' AND r.target_id = ?
    ORDER BY r.created_at DESC
  `).all(req.params.id);
  const avg = rows.length ? rows.reduce((s, r) => s + r.rating, 0) / rows.length : null;
  res.json({ status: 'success', data: rows.map(serializeReview), averageRating: avg, count: rows.length });
});

// POST /api/products/:id/reviews — any authenticated user
router.post('/:id/reviews', requireAuth, (req, res) => {
  const product = db.prepare('SELECT id FROM products WHERE id = ?').get(req.params.id);
  if (!product) return res.status(404).json({ status: 'error', message: 'Product not found' });

  const rating = Number(req.body?.rating);
  const comment = (req.body?.comment || '').toString().slice(0, 500);
  if (!Number.isInteger(rating) || rating < 1 || rating > 5) {
    return res.status(400).json({ status: 'error', message: 'rating must be an integer 1-5' });
  }

  const id = uuid();
  db.prepare(`INSERT INTO reviews (id, target_type, target_id, user_id, rating, comment) VALUES (?, 'PRODUCT', ?, ?, ?, ?)`)
    .run(id, req.params.id, req.user.id, rating, comment);

  // Keep the product's headline rating in sync with the new review average.
  const { avg } = db.prepare(`SELECT AVG(rating) AS avg FROM reviews WHERE target_type='PRODUCT' AND target_id = ?`).get(req.params.id);
  db.prepare('UPDATE products SET rating = ? WHERE id = ?').run(Math.round(avg * 10) / 10, req.params.id);

  res.status(201).json({ status: 'success', data: { id, rating, comment } });
});

// PATCH /api/products/:id/stock — vendor-only, must own the product. Body: { stockQty } or { delta }
router.patch('/:id/stock', requireAuth, requireRole('vendor'), attachOwnedVendor, (req, res) => {
  const product = db.prepare('SELECT id, vendor_id, name FROM products WHERE id = ?').get(req.params.id);
  if (!product) return res.status(404).json({ status: 'error', message: 'Product not found' });
  if (product.vendor_id !== req.vendor.id) {
    return res.status(403).json({ status: 'error', message: 'You do not own this product' });
  }

  const current = db.prepare('SELECT stock_qty FROM inventory WHERE product_id = ?').get(product.id);
  let nextQty;
  if (req.body?.stockQty !== undefined) {
    nextQty = Number(req.body.stockQty);
  } else if (req.body?.delta !== undefined) {
    nextQty = (current?.stock_qty ?? 0) + Number(req.body.delta);
  } else {
    return res.status(400).json({ status: 'error', message: 'Provide stockQty or delta' });
  }
  if (!Number.isFinite(nextQty) || nextQty < 0) {
    return res.status(400).json({ status: 'error', message: 'Resulting stock must be >= 0' });
  }
  nextQty = Math.floor(nextQty);

  db.prepare(`
    INSERT INTO inventory (product_id, stock_qty, low_stock_threshold, updated_at)
    VALUES (@productId, @stockQty, 5, CURRENT_TIMESTAMP)
    ON CONFLICT(product_id) DO UPDATE SET stock_qty = @stockQty, updated_at = CURRENT_TIMESTAMP
  `).run({ productId: product.id, stockQty: nextQty });

  const io = req.app.locals.io;
  if (io) io.emit('inventory:update', { productId: product.id, stockQty: nextQty });

  res.json({ status: 'success', data: { productId: product.id, name: product.name, stockQty: nextQty } });
});

module.exports = router;

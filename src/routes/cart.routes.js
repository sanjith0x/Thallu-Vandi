const express = require('express');
const { v4: uuid } = require('uuid');
const db = require('../db/connection');
const { requireAuth } = require('../middleware/auth');

const router = express.Router();
router.use(requireAuth);

function getCart(userId) {
  const rows = db.prepare(`
    SELECT ci.product_id, ci.quantity, p.name, p.emoji, p.unit, p.price_cents, p.khata_eligible,
           v.id AS vendor_id, v.business_name AS vendor_name, i.stock_qty
    FROM cart_items ci
    JOIN products p ON p.id = ci.product_id
    JOIN vendors v ON v.id = p.vendor_id
    LEFT JOIN inventory i ON i.product_id = p.id
    WHERE ci.user_id = ?
  `).all(userId);

  const items = rows.map(r => ({
    productId: r.product_id,
    name: r.name,
    emoji: r.emoji,
    unit: r.unit,
    priceCents: r.price_cents,
    khataEligible: !!r.khata_eligible,
    quantity: r.quantity,
    lineTotalCents: r.price_cents * r.quantity,
    vendor: { id: r.vendor_id, name: r.vendor_name },
    availableStock: r.stock_qty ?? 0
  }));

  const subtotalCents = items.reduce((sum, i) => sum + i.lineTotalCents, 0);
  const vendorIds = [...new Set(items.map(i => i.vendor.id))];

  return { items, subtotalCents, count: items.reduce((s, i) => s + i.quantity, 0), singleVendor: vendorIds.length <= 1 };
}

router.get('/', (req, res) => {
  res.json({ status: 'success', data: getCart(req.user.id) });
});

// body: { productId, delta }  (delta can be negative to decrement; item removed at qty <= 0)
router.post('/', (req, res) => {
  const { productId, delta } = req.body || {};
  const change = Number(delta);
  if (!productId || !Number.isInteger(change) || change === 0) {
    return res.status(400).json({ status: 'error', message: 'productId and a non-zero integer delta are required' });
  }

  const product = db.prepare('SELECT id FROM products WHERE id = ?').get(productId);
  if (!product) return res.status(404).json({ status: 'error', message: 'Product not found' });

  const existing = db.prepare('SELECT * FROM cart_items WHERE user_id = ? AND product_id = ?').get(req.user.id, productId);
  const nextQty = (existing?.quantity || 0) + change;

  if (nextQty <= 0) {
    db.prepare('DELETE FROM cart_items WHERE user_id = ? AND product_id = ?').run(req.user.id, productId);
  } else if (existing) {
    db.prepare('UPDATE cart_items SET quantity = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?').run(nextQty, existing.id);
  } else {
    db.prepare('INSERT INTO cart_items (id, user_id, product_id, quantity) VALUES (?, ?, ?, ?)')
      .run(uuid(), req.user.id, productId, nextQty);
  }

  res.json({ status: 'success', data: getCart(req.user.id) });
});

router.delete('/:productId', (req, res) => {
  db.prepare('DELETE FROM cart_items WHERE user_id = ? AND product_id = ?').run(req.user.id, req.params.productId);
  res.json({ status: 'success', data: getCart(req.user.id) });
});

router.delete('/', (req, res) => {
  db.prepare('DELETE FROM cart_items WHERE user_id = ?').run(req.user.id);
  res.json({ status: 'success', data: getCart(req.user.id) });
});

module.exports = router;

const express = require('express');
const { v4: uuid } = require('uuid');
const db = require('../db/connection');
const { requireAuth } = require('../middleware/auth');

const router = express.Router();

router.get('/', (req, res) => {
  const rows = db.prepare(`
    SELECT v.id, v.business_name, v.emoji, v.status, v.closing_time, v.khata_enabled, v.image_url,
           COUNT(p.id) AS product_count
    FROM vendors v
    LEFT JOIN products p ON p.vendor_id = v.id
    GROUP BY v.id
    ORDER BY v.business_name ASC
  `).all();

  res.json({
    status: 'success',
    data: rows.map(r => ({
      id: r.id,
      businessName: r.business_name,
      emoji: r.emoji,
      status: r.status,
      closingTime: r.closing_time,
      khataEnabled: !!r.khata_enabled,
      imageUrl: r.image_url,
      productCount: r.product_count
    }))
  });
});

router.get('/:id', (req, res) => {
  const vendor = db.prepare('SELECT * FROM vendors WHERE id = ?').get(req.params.id);
  if (!vendor) return res.status(404).json({ status: 'error', message: 'Vendor not found' });

  const products = db.prepare(`
    SELECT p.id, p.name, p.emoji, p.unit, p.price_cents, p.compare_at_price_cents, p.image_url, i.stock_qty
    FROM products p LEFT JOIN inventory i ON i.product_id = p.id
    WHERE p.vendor_id = ?
  `).all(vendor.id);

  const { avg, cnt } = db.prepare(`SELECT AVG(rating) AS avg, COUNT(*) AS cnt FROM reviews WHERE target_type='VENDOR' AND target_id = ?`).get(vendor.id);

  res.json({
    status: 'success',
    data: {
      id: vendor.id,
      businessName: vendor.business_name,
      emoji: vendor.emoji,
      status: vendor.status,
      closingTime: vendor.closing_time,
      khataEnabled: !!vendor.khata_enabled,
      imageUrl: vendor.image_url,
      averageRating: avg,
      reviewCount: cnt,
      products: products.map(p => ({
        id: p.id, name: p.name, emoji: p.emoji, unit: p.unit,
        priceCents: p.price_cents, compareAtPriceCents: p.compare_at_price_cents,
        imageUrl: p.image_url,
        stock: p.stock_qty ?? 0
      }))
    }
  });
});

// GET /api/vendors/:id/reviews — public
router.get('/:id/reviews', (req, res) => {
  const rows = db.prepare(`
    SELECT r.id, r.rating, r.comment, r.created_at, u.name AS author_name
    FROM reviews r JOIN users u ON u.id = r.user_id
    WHERE r.target_type = 'VENDOR' AND r.target_id = ?
    ORDER BY r.created_at DESC
  `).all(req.params.id);
  res.json({
    status: 'success',
    data: rows.map(r => ({ id: r.id, rating: r.rating, comment: r.comment, createdAt: r.created_at, author: r.author_name })),
    count: rows.length
  });
});

// POST /api/vendors/:id/reviews — any authenticated user
router.post('/:id/reviews', requireAuth, (req, res) => {
  const vendor = db.prepare('SELECT id FROM vendors WHERE id = ?').get(req.params.id);
  if (!vendor) return res.status(404).json({ status: 'error', message: 'Vendor not found' });

  const rating = Number(req.body?.rating);
  const comment = (req.body?.comment || '').toString().slice(0, 500);
  if (!Number.isInteger(rating) || rating < 1 || rating > 5) {
    return res.status(400).json({ status: 'error', message: 'rating must be an integer 1-5' });
  }

  const id = uuid();
  db.prepare(`INSERT INTO reviews (id, target_type, target_id, user_id, rating, comment) VALUES (?, 'VENDOR', ?, ?, ?, ?)`)
    .run(id, req.params.id, req.user.id, rating, comment);

  res.status(201).json({ status: 'success', data: { id, rating, comment } });
});

module.exports = router;

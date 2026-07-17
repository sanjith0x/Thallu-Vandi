const express = require('express');
const { v4: uuid } = require('uuid');
const db = require('../db/connection');
const { requireAuth, requireRole, attachOwnedVendor } = require('../middleware/auth');
const sandhai = require('../services/sandhaiReservations');

const router = express.Router();
router.use(requireAuth);

const PLATFORM_FEE_CENTS = 300;
const FREE_DELIVERY_THRESHOLD_CENTS = 20000; // ₹200

/**
 * POST /api/orders
 * body: { paymentMethod: 'COD'|'UPI'|'CARD'|'KHATA', sandhaiReservationIds?: string[] }
 *
 * Checks out everything currently in the caller's cart. All cart items must belong
 * to a single vendor (mirrors the "Khata is per shop" rule from the product spec).
 * Runs as a single DB transaction: validates stock, deducts inventory, debits Khata
 * if used, confirms any referenced Sandhai reservations, and clears the cart.
 */
router.post('/', (req, res) => {
  const { paymentMethod, sandhaiReservationIds = [] } = req.body || {};
  const validMethods = ['COD', 'UPI', 'CARD', 'KHATA'];
  if (!validMethods.includes(paymentMethod)) {
    return res.status(400).json({ status: 'error', message: `paymentMethod must be one of ${validMethods.join(', ')}` });
  }

  const cartItems = db.prepare(`
    SELECT ci.product_id, ci.quantity, p.price_cents, p.khata_eligible, p.vendor_id
    FROM cart_items ci JOIN products p ON p.id = ci.product_id
    WHERE ci.user_id = ?
  `).all(req.user.id);

  if (cartItems.length === 0) {
    return res.status(400).json({ status: 'error', message: 'Your cart is empty' });
  }

  const vendorIds = [...new Set(cartItems.map(i => i.vendor_id))];
  if (vendorIds.length > 1) {
    return res.status(400).json({ status: 'error', message: 'Checkout one vendor at a time — split items from different shops into separate orders' });
  }
  const vendorId = vendorIds[0];

  const io = req.app.locals.io;
  let confirmedReservations = [];

  const txn = db.transaction(() => {
    // 1. Validate & lock stock for every line (better-sqlite3 transactions are serialized, so this is safe)
    for (const item of cartItems) {
      const inv = db.prepare('SELECT stock_qty FROM inventory WHERE product_id = ?').get(item.product_id);
      if (!inv || inv.stock_qty < item.quantity) {
        const err = new Error(`Insufficient stock for one of the items in your cart`);
        err.statusCode = 409;
        throw err;
      }
    }

    // 2. Deduct inventory
    for (const item of cartItems) {
      db.prepare('UPDATE inventory SET stock_qty = stock_qty - ?, updated_at = CURRENT_TIMESTAMP WHERE product_id = ?')
        .run(item.quantity, item.product_id);
    }

    // 3. Compute totals
    const subtotalCents = cartItems.reduce((sum, i) => sum + i.price_cents * i.quantity, 0);
    const deliveryFeeCents = subtotalCents >= FREE_DELIVERY_THRESHOLD_CENTS ? 0 : 1500;
    const totalCents = subtotalCents + deliveryFeeCents + PLATFORM_FEE_CENTS;

    // 4. Khata payment path — atomic limit check + debit
    if (paymentMethod === 'KHATA') {
      const notEligible = cartItems.some(i => !i.khata_eligible);
      if (notEligible) {
        const err = new Error('One or more items in this order are not Khata-eligible');
        err.statusCode = 400;
        throw err;
      }

      const account = db.prepare('SELECT * FROM khata_accounts WHERE user_id = ? AND vendor_id = ?').get(req.user.id, vendorId);
      if (!account || account.status !== 'ACTIVE') {
        const err = new Error('You do not have an active Khata account with this vendor');
        err.statusCode = 403;
        throw err;
      }
      const remaining = account.credit_limit_cents - account.utilized_cents;
      if (totalCents > remaining) {
        const err = new Error(`Only ₹${(remaining / 100).toFixed(2)} of Khata credit remains with this shop`);
        err.statusCode = 409;
        throw err;
      }

      db.prepare('UPDATE khata_accounts SET utilized_cents = utilized_cents + ? WHERE id = ?').run(totalCents, account.id);
      db.prepare(`
        INSERT INTO khata_ledger (id, khata_account_id, amount_cents, type, reference_id)
        VALUES (?, ?, ?, 'PURCHASE', ?)
      `).run(uuid(), account.id, totalCents, null); // reference_id filled in after order insert below
    }

    // 5. Create order + order items
    const orderId = uuid();
    db.prepare(`
      INSERT INTO orders (id, user_id, vendor_id, status, payment_method, subtotal_cents, delivery_fee_cents, platform_fee_cents, total_cents)
      VALUES (?, ?, ?, 'PLACED', ?, ?, ?, ?, ?)
    `).run(orderId, req.user.id, vendorId, paymentMethod, subtotalCents, deliveryFeeCents, PLATFORM_FEE_CENTS, totalCents);

    if (paymentMethod === 'KHATA') {
      db.prepare('UPDATE khata_ledger SET reference_id = ? WHERE khata_account_id = (SELECT id FROM khata_accounts WHERE user_id = ? AND vendor_id = ?) AND reference_id IS NULL')
        .run(orderId, req.user.id, vendorId);
    }

    for (const item of cartItems) {
      db.prepare(`
        INSERT INTO order_items (id, order_id, product_id, quantity, unit_price_cents)
        VALUES (?, ?, ?, ?, ?)
      `).run(uuid(), orderId, item.product_id, item.quantity, item.price_cents);
    }

    // 6. Confirm any Sandhai reservations referenced by this checkout (moves reserved -> sold)
    for (const reservationId of sandhaiReservationIds) {
      const confirmed = sandhai.confirm(reservationId, req.user.id);
      confirmedReservations.push(confirmed);
    }

    // 7. Clear the cart
    db.prepare('DELETE FROM cart_items WHERE user_id = ?').run(req.user.id);

    return { orderId, subtotalCents, deliveryFeeCents, totalCents };
  });

  let result;
  try {
    result = txn();
  } catch (err) {
    return res.status(err.statusCode || 500).json({ status: 'error', message: err.message });
  }

  // Broadcast after the transaction commits successfully
  if (io) {
    for (const item of cartItems) {
      const inv = db.prepare('SELECT stock_qty FROM inventory WHERE product_id = ?').get(item.product_id);
      io.emit('inventory:update', { productId: item.product_id, stockQty: inv.stock_qty });
    }
    io.to(`vendor:${vendorId}`).emit('order:created', { orderId: result.orderId, vendorId, totalCents: result.totalCents });
    for (const r of confirmedReservations) {
      io.emit('sandhai:update', { allocationId: r.allocationId });
    }
  }

  res.status(201).json({
    status: 'success',
    data: { orderId: result.orderId, status: 'PLACED', totalCents: result.totalCents, paymentMethod }
  });
});

function serializeOrder(order, items) {
  return {
    id: order.id,
    status: order.status,
    paymentMethod: order.payment_method,
    subtotalCents: order.subtotal_cents,
    deliveryFeeCents: order.delivery_fee_cents,
    platformFeeCents: order.platform_fee_cents,
    totalCents: order.total_cents,
    createdAt: order.created_at,
    vendorId: order.vendor_id,
    items: items.map(i => ({
      productId: i.product_id, name: i.name, emoji: i.emoji,
      quantity: i.quantity, unitPriceCents: i.unit_price_cents
    }))
  };
}

router.get('/', (req, res) => {
  const orders = db.prepare('SELECT * FROM orders WHERE user_id = ? ORDER BY created_at DESC').all(req.user.id);
  const data = orders.map(order => {
    const items = db.prepare(`
      SELECT oi.*, p.name, p.emoji FROM order_items oi JOIN products p ON p.id = oi.product_id WHERE oi.order_id = ?
    `).all(order.id);
    return serializeOrder(order, items);
  });
  res.json({ status: 'success', data });
});

router.get('/:id', (req, res) => {
  const order = db.prepare('SELECT * FROM orders WHERE id = ?').get(req.params.id);
  if (!order) return res.status(404).json({ status: 'error', message: 'Order not found' });

  const vendor = db.prepare('SELECT user_id FROM vendors WHERE id = ?').get(order.vendor_id);
  const isOwner = order.user_id === req.user.id;
  const isVendorOwner = vendor && vendor.user_id === req.user.id;
  if (!isOwner && !isVendorOwner && req.user.role !== 'admin') {
    return res.status(403).json({ status: 'error', message: 'Not authorized to view this order' });
  }

  const items = db.prepare(`
    SELECT oi.*, p.name, p.emoji FROM order_items oi JOIN products p ON p.id = oi.product_id WHERE oi.order_id = ?
  `).all(order.id);

  res.json({ status: 'success', data: serializeOrder(order, items) });
});

// Vendor inbox
router.get('/vendor/incoming', requireRole('vendor'), attachOwnedVendor, (req, res) => {
  const orders = db.prepare('SELECT * FROM orders WHERE vendor_id = ? ORDER BY created_at DESC').all(req.vendor.id);
  const data = orders.map(order => {
    const items = db.prepare(`
      SELECT oi.*, p.name, p.emoji FROM order_items oi JOIN products p ON p.id = oi.product_id WHERE oi.order_id = ?
    `).all(order.id);
    return serializeOrder(order, items);
  });
  res.json({ status: 'success', data });
});

// Vendor updates order status
router.patch('/:id/status', requireRole('vendor'), attachOwnedVendor, (req, res) => {
  const { status } = req.body || {};
  const validStatuses = ['ACCEPTED', 'PREPARING', 'DELIVERED', 'CANCELLED'];
  if (!validStatuses.includes(status)) {
    return res.status(400).json({ status: 'error', message: `status must be one of ${validStatuses.join(', ')}` });
  }

  const order = db.prepare('SELECT * FROM orders WHERE id = ? AND vendor_id = ?').get(req.params.id, req.vendor.id);
  if (!order) return res.status(404).json({ status: 'error', message: 'Order not found for this vendor' });

  db.prepare('UPDATE orders SET status = ? WHERE id = ?').run(status, order.id);

  const io = req.app.locals.io;
  if (io) io.emit('order:status', { orderId: order.id, status });

  res.json({ status: 'success', data: { orderId: order.id, status } });
});

module.exports = router;

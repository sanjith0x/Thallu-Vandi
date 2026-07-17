const express = require('express');
const { v4: uuid } = require('uuid');
const db = require('../db/connection');
const { requireAuth, requireRole, attachOwnedVendor } = require('../middleware/auth');

const router = express.Router();
router.use(requireAuth);

// POST /api/khata/apply { vendorId, requestedLimitCents }
router.post('/apply', (req, res) => {
  const { vendorId, requestedLimitCents } = req.body || {};
  const limit = Number(requestedLimitCents);

  if (!vendorId || !Number.isInteger(limit) || limit <= 0) {
    return res.status(400).json({ status: 'error', message: 'vendorId and a positive requestedLimitCents are required' });
  }

  const vendor = db.prepare('SELECT * FROM vendors WHERE id = ?').get(vendorId);
  if (!vendor) return res.status(404).json({ status: 'error', message: 'Vendor not found' });
  if (!vendor.khata_enabled) {
    return res.status(400).json({ status: 'error', message: 'This vendor does not offer Khata credit' });
  }

  const alreadyAccount = db.prepare('SELECT id FROM khata_accounts WHERE user_id = ? AND vendor_id = ?').get(req.user.id, vendorId);
  if (alreadyAccount) {
    return res.status(409).json({ status: 'error', message: 'You already have an active Khata account with this vendor' });
  }

  const existingApp = db.prepare('SELECT * FROM khata_applications WHERE user_id = ? AND vendor_id = ?').get(req.user.id, vendorId);
  if (existingApp && existingApp.status === 'PENDING') {
    return res.status(409).json({ status: 'error', message: 'You already have a pending application with this vendor' });
  }
  if (existingApp && existingApp.status === 'BLOCKED') {
    return res.status(403).json({ status: 'error', message: 'This vendor is not accepting Khata requests from you' });
  }

  const id = existingApp ? existingApp.id : uuid();
  if (existingApp) {
    db.prepare(`
      UPDATE khata_applications SET requested_limit_cents = ?, status = 'PENDING', offered_limit_cents = NULL,
        rejection_reason = NULL, updated_at = CURRENT_TIMESTAMP WHERE id = ?
    `).run(limit, id);
  } else {
    db.prepare(`
      INSERT INTO khata_applications (id, user_id, vendor_id, requested_limit_cents, status)
      VALUES (?, ?, ?, ?, 'PENDING')
    `).run(id, req.user.id, vendorId, limit);
  }

  res.status(201).json({ status: 'success', data: { applicationId: id, status: 'PENDING' } });
});

// GET /api/khata — the caller's own accounts + applications, across all vendors
router.get('/', (req, res) => {
  const accounts = db.prepare(`
    SELECT ka.id, ka.credit_limit_cents, ka.utilized_cents, ka.status, v.id AS vendor_id, v.business_name AS vendor_name
    FROM khata_accounts ka JOIN vendors v ON v.id = ka.vendor_id
    WHERE ka.user_id = ?
  `).all(req.user.id);

  const applications = db.prepare(`
    SELECT app.id, app.requested_limit_cents, app.offered_limit_cents, app.status, app.rejection_reason,
           v.id AS vendor_id, v.business_name AS vendor_name
    FROM khata_applications app JOIN vendors v ON v.id = app.vendor_id
    WHERE app.user_id = ? AND app.status != 'APPROVED'
  `).all(req.user.id);

  res.json({
    status: 'success',
    data: {
      accounts: accounts.map(a => ({
        id: a.id, vendor: { id: a.vendor_id, name: a.vendor_name },
        creditLimitCents: a.credit_limit_cents, utilizedCents: a.utilized_cents,
        remainingCents: a.credit_limit_cents - a.utilized_cents, status: a.status
      })),
      applications: applications.map(a => ({
        id: a.id, vendor: { id: a.vendor_id, name: a.vendor_name },
        requestedLimitCents: a.requested_limit_cents, offeredLimitCents: a.offered_limit_cents,
        status: a.status, rejectionReason: a.rejection_reason
      }))
    }
  });
});

// --- Vendor-side management ---

router.get('/vendor/applications', requireRole('vendor'), attachOwnedVendor, (req, res) => {
  const apps = db.prepare(`
    SELECT app.*, u.name AS customer_name, u.phone AS customer_phone
    FROM khata_applications app JOIN users u ON u.id = app.user_id
    WHERE app.vendor_id = ?
    ORDER BY app.created_at DESC
  `).all(req.vendor.id);

  res.json({
    status: 'success',
    data: apps.map(a => ({
      id: a.id,
      customer: { id: a.user_id, name: a.customer_name, phone: a.customer_phone },
      requestedLimitCents: a.requested_limit_cents,
      offeredLimitCents: a.offered_limit_cents,
      status: a.status,
      rejectionReason: a.rejection_reason
    }))
  });
});

// POST /api/khata/vendor/applications/:id/decision
// body: { action: 'APPROVE'|'CONDITIONAL'|'REJECT'|'BLOCK', offeredLimitCents?, reason? }
router.post('/vendor/applications/:id/decision', requireRole('vendor'), attachOwnedVendor, (req, res) => {
  const { action, offeredLimitCents, reason } = req.body || {};
  const validActions = ['APPROVE', 'CONDITIONAL', 'REJECT', 'BLOCK'];
  if (!validActions.includes(action)) {
    return res.status(400).json({ status: 'error', message: `action must be one of ${validActions.join(', ')}` });
  }

  const app = db.prepare('SELECT * FROM khata_applications WHERE id = ? AND vendor_id = ?').get(req.params.id, req.vendor.id);
  if (!app) return res.status(404).json({ status: 'error', message: 'Application not found' });

  const txn = db.transaction(() => {
    if (action === 'APPROVE' || action === 'CONDITIONAL') {
      const limit = action === 'CONDITIONAL'
        ? Number(offeredLimitCents)
        : app.requested_limit_cents;

      if (!Number.isInteger(limit) || limit <= 0) {
        throw Object.assign(new Error('offeredLimitCents must be a positive integer for a conditional approval'), { statusCode: 400 });
      }

      db.prepare(`
        UPDATE khata_applications SET status = 'APPROVED', offered_limit_cents = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?
      `).run(limit, app.id);

      const existingAccount = db.prepare('SELECT id FROM khata_accounts WHERE user_id = ? AND vendor_id = ?').get(app.user_id, app.vendor_id);
      if (existingAccount) {
        db.prepare('UPDATE khata_accounts SET credit_limit_cents = ?, status = ? WHERE id = ?')
          .run(limit, 'ACTIVE', existingAccount.id);
      } else {
        db.prepare(`
          INSERT INTO khata_accounts (id, user_id, vendor_id, credit_limit_cents, utilized_cents, status)
          VALUES (?, ?, ?, ?, 0, 'ACTIVE')
        `).run(uuid(), app.user_id, app.vendor_id, limit);
      }
    } else if (action === 'REJECT') {
      db.prepare(`
        UPDATE khata_applications SET status = 'REJECTED', rejection_reason = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?
      `).run(reason || 'Not specified', app.id);
    } else if (action === 'BLOCK') {
      db.prepare(`
        UPDATE khata_applications SET status = 'BLOCKED', rejection_reason = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?
      `).run(reason || 'Blocked by vendor', app.id);
    }
  });

  try {
    txn();
  } catch (err) {
    return res.status(err.statusCode || 500).json({ status: 'error', message: err.message });
  }

  res.json({ status: 'success', data: { applicationId: app.id, action } });
});

module.exports = router;

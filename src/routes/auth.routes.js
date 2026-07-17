const express = require('express');
const bcrypt = require('bcryptjs');
const { v4: uuid } = require('crypto');
const db = require('../db/connection');
const { signToken } = require('../utils/jwt');
const { requireAuth } = require('../middleware/auth');

const router = express.Router();

router.post('/register', (req, res) => {
  const { name, phone, password, email, role } = req.body || {};

  if (!name || !phone || !password) {
    return res.status(400).json({ status: 'error', message: 'name, phone and password are required' });
  }
  if (password.length < 6) {
    return res.status(400).json({ status: 'error', message: 'password must be at least 6 characters' });
  }
  const safeRole = ['customer', 'vendor'].includes(role) ? role : 'customer';

  const existing = db.prepare('SELECT id FROM users WHERE phone = ?').get(phone);
  if (existing) {
    return res.status(409).json({ status: 'error', message: 'An account with this phone number already exists' });
  }

  const id = uuid();
  const password_hash = bcrypt.hashSync(password, 10);

  db.prepare(`
    INSERT INTO users (id, name, phone, email, password_hash, role)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run(id, name, phone, email || null, password_hash, safeRole);

  const token = signToken({ sub: id, role: safeRole });
  res.status(201).json({
    status: 'success',
    accessToken: token,
    user: { id, name, phone, email: email || null, role: safeRole }
  });
});

router.post('/login', (req, res) => {
  const { phone, password } = req.body || {};
  if (!phone || !password) {
    return res.status(400).json({ status: 'error', message: 'phone and password are required' });
  }

  const user = db.prepare('SELECT * FROM users WHERE phone = ?').get(phone);
  if (!user || !bcrypt.compareSync(password, user.password_hash)) {
    return res.status(401).json({ status: 'error', message: 'Invalid phone number or password' });
  }

  const token = signToken({ sub: user.id, role: user.role });
  res.json({
    status: 'success',
    accessToken: token,
    user: { id: user.id, name: user.name, phone: user.phone, email: user.email, role: user.role }
  });
});

router.get('/me', requireAuth, (req, res) => {
  res.json({ status: 'success', data: req.user });
});

module.exports = router;

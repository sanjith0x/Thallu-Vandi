const { verifyToken } = require('../utils/jwt');
const db = require('../db/connection');

function requireAuth(req, res, next) {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : null;

  if (!token) {
    return res.status(401).json({ status: 'error', message: 'Missing bearer token' });
  }

  try {
    const decoded = verifyToken(token);
    const user = db.prepare('SELECT id, name, phone, email, role FROM users WHERE id = ?').get(decoded.sub);
    if (!user) {
      return res.status(401).json({ status: 'error', message: 'User no longer exists' });
    }
    req.user = user;
    next();
  } catch (err) {
    return res.status(401).json({ status: 'error', message: 'Invalid or expired token' });
  }
}

function requireRole(...roles) {
  return (req, res, next) => {
    if (!req.user || !roles.includes(req.user.role)) {
      return res.status(403).json({ status: 'error', message: `Requires role: ${roles.join(' or ')}` });
    }
    next();
  };
}

/** Resolves the vendor row owned by the authenticated vendor user. Attaches req.vendor. */
function attachOwnedVendor(req, res, next) {
  const vendor = db.prepare('SELECT * FROM vendors WHERE user_id = ?').get(req.user.id);
  if (!vendor) {
    return res.status(404).json({ status: 'error', message: 'No vendor store is linked to this account' });
  }
  req.vendor = vendor;
  next();
}

module.exports = { requireAuth, requireRole, attachOwnedVendor };

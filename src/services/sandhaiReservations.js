const { v4: uuid } = require('uuid');
const db = require('../db/connection');

const RESERVATION_TTL_MS = 5 * 60 * 1000; // 5 minutes, matches the Sandhai cart hold window

// reservationId -> { allocationId, userId, quantity, expiresAt, timer }
const reservations = new Map();

class ReservationError extends Error {
  constructor(message, statusCode = 409) {
    super(message);
    this.statusCode = statusCode;
  }
}

/** Atomically reserves Sandhai stock. Throws ReservationError if not enough stock is available. */
function reserve(allocationId, userId, quantity, io) {
  if (!Number.isInteger(quantity) || quantity <= 0) {
    throw new ReservationError('quantity must be a positive integer', 400);
  }

  const txn = db.transaction(() => {
    const allocation = db.prepare('SELECT * FROM sandhai_allocations WHERE id = ?').get(allocationId);
    if (!allocation) throw new ReservationError('Sandhai allocation not found', 404);

    const available = allocation.allocated_qty - allocation.sold_qty - allocation.reserved_qty;
    if (available < quantity) {
      throw new ReservationError(`Only ${available} left in this Sandhai deal`, 409);
    }

    db.prepare('UPDATE sandhai_allocations SET reserved_qty = reserved_qty + ? WHERE id = ?')
      .run(quantity, allocationId);

    return allocation;
  });

  const allocation = txn();

  const reservationId = uuid();
  const expiresAt = Date.now() + RESERVATION_TTL_MS;

  const timer = setTimeout(() => {
    release(reservationId, io);
  }, RESERVATION_TTL_MS);
  timer.unref?.();

  reservations.set(reservationId, { allocationId, userId, quantity, expiresAt, timer });

  broadcastAllocationUpdate(allocationId, io);

  return { reservationId, expiresAt, productId: allocation.product_id, sandhaiPriceCents: allocation.sandhai_price_cents };
}

/** Releases a reservation back into available stock (expiry, cancellation, or manual release). */
function release(reservationId, io) {
  const res = reservations.get(reservationId);
  if (!res) return false;

  clearTimeout(res.timer);
  reservations.delete(reservationId);

  db.prepare('UPDATE sandhai_allocations SET reserved_qty = MAX(0, reserved_qty - ?) WHERE id = ?')
    .run(res.quantity, res.allocationId);

  broadcastAllocationUpdate(res.allocationId, io);
  return true;
}

/** Confirms a reservation at checkout time: moves reserved_qty -> sold_qty. Returns the allocation snapshot. */
function confirm(reservationId, userId) {
  const res = reservations.get(reservationId);
  if (!res) throw new ReservationError('Reservation not found or has expired', 410);
  if (res.userId !== userId) throw new ReservationError('This reservation belongs to a different user', 403);

  clearTimeout(res.timer);
  reservations.delete(reservationId);

  db.prepare(`
    UPDATE sandhai_allocations
    SET reserved_qty = MAX(0, reserved_qty - ?), sold_qty = sold_qty + ?
    WHERE id = ?
  `).run(res.quantity, res.quantity, res.allocationId);

  return res; // { allocationId, userId, quantity }
}

function get(reservationId) {
  return reservations.get(reservationId) || null;
}

function broadcastAllocationUpdate(allocationId, io) {
  if (!io) return;
  const allocation = db.prepare('SELECT * FROM sandhai_allocations WHERE id = ?').get(allocationId);
  if (!allocation) return;
  const pctClaimed = Math.round(((allocation.sold_qty + allocation.reserved_qty) / allocation.allocated_qty) * 100);
  io.emit('sandhai:update', {
    allocationId,
    productId: allocation.product_id,
    allocatedQty: allocation.allocated_qty,
    soldQty: allocation.sold_qty,
    reservedQty: allocation.reserved_qty,
    pctClaimed
  });
}

module.exports = { reserve, release, confirm, get, ReservationError, RESERVATION_TTL_MS };

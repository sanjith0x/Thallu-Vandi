const express = require('express');
const db = require('../db/connection');
const { requireAuth } = require('../middleware/auth');
const sandhai = require('../services/sandhaiReservations');

const router = express.Router();

// Sandhai only fires inside its weekly recurring window (e.g. every Wednesday
// 5-8pm). Outside that window the deal is not live, and we hand back the
// next occurrence so the frontend can show a countdown-to-next-Sandhai.
function nextOccurrence(weekday, startHour, now = new Date()) {
  const next = new Date(now);
  next.setSeconds(0, 0);
  let daysAhead = (weekday - now.getDay() + 7) % 7;
  if (daysAhead === 0 && now.getHours() >= startHour) daysAhead = 7;
  next.setDate(now.getDate() + daysAhead);
  next.setHours(startHour, 0, 0, 0);
  return next.toISOString();
}

function isWithinWeeklyWindow(ev, now = new Date()) {
  return now.getDay() === ev.weekday && now.getHours() >= ev.start_hour && now.getHours() < ev.end_hour;
}

router.get('/live', (req, res) => {
  const allEvents = db.prepare(`SELECT * FROM sandhai_events WHERE is_active = 1`).all();
  const now = new Date();
  const events = allEvents.filter(ev => isWithinWeeklyWindow(ev, now));

  if (events.length === 0) {
    const upcoming = allEvents.map(ev => ({
      title: ev.title,
      weekday: ev.weekday,
      startHour: ev.start_hour,
      endHour: ev.end_hour,
      nextStart: nextOccurrence(ev.weekday, ev.start_hour, now)
    }));
    return res.json({ status: 'success', data: [], live: false, upcoming });
  }

  const data = events.map(ev => {
    const allocations = db.prepare(`
      SELECT sa.*, p.name AS product_name, p.emoji, p.unit, p.price_cents AS original_price_cents
      FROM sandhai_allocations sa JOIN products p ON p.id = sa.product_id
      WHERE sa.sandhai_event_id = ?
    `).all(ev.id);

    const todayEnd = new Date(now);
    todayEnd.setHours(ev.end_hour, 0, 0, 0);

    return {
      eventId: ev.id,
      title: ev.title,
      endTime: todayEnd.toISOString(),
      items: allocations.map(a => ({
        allocationId: a.id,
        productId: a.product_id,
        name: a.product_name,
        emoji: a.emoji,
        unit: a.unit,
        originalPriceCents: a.original_price_cents,
        sandhaiPriceCents: a.sandhai_price_cents,
        allocatedQty: a.allocated_qty,
        soldQty: a.sold_qty,
        reservedQty: a.reserved_qty,
        availableQty: a.allocated_qty - a.sold_qty - a.reserved_qty,
        pctClaimed: Math.round(((a.sold_qty + a.reserved_qty) / a.allocated_qty) * 100)
      }))
    };
  });

  res.json({ status: 'success', data, live: true });
});

// POST /api/sandhai/:allocationId/hold  { quantity }
router.post('/:allocationId/hold', requireAuth, (req, res) => {
  const quantity = Number(req.body?.quantity);
  try {
    const io = req.app.locals.io;
    const result = sandhai.reserve(req.params.allocationId, req.user.id, quantity, io);
    res.json({ status: 'success', data: result });
  } catch (err) {
    res.status(err.statusCode || 500).json({ status: 'error', message: err.message });
  }
});

// POST /api/sandhai/reservations/:reservationId/release
router.post('/reservations/:reservationId/release', requireAuth, (req, res) => {
  const io = req.app.locals.io;
  const released = sandhai.release(req.params.reservationId, io);
  res.json({ status: 'success', data: { released } });
});

module.exports = router;

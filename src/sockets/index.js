const { Server } = require('socket.io');

function initSocket(httpServer, corsOrigin) {
  const io = new Server(httpServer, {
    cors: { origin: corsOrigin || '*' }
  });

  io.on('connection', (socket) => {
    // A vendor dashboard joins its own room to receive order/inventory pushes scoped to its store
    socket.on('join:vendor', (vendorId) => {
      if (vendorId) socket.join(`vendor:${vendorId}`);
    });

    socket.on('leave:vendor', (vendorId) => {
      if (vendorId) socket.leave(`vendor:${vendorId}`);
    });

    socket.on('disconnect', () => {
      // no-op — rooms are cleaned up automatically
    });
  });

  // Server clock tick so every connected client can render synced Sandhai countdowns
  setInterval(() => {
    io.emit('clock:tick', { now: new Date().toISOString() });
  }, 5000);

  return io;
}

module.exports = { initSocket };

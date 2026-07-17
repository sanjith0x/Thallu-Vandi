require('dotenv').config();
const path = require('path');
const http = require('http');
const express = require('express');
const cors = require('cors');
const morgan = require('morgan');

const { initSocket } = require('./sockets');
const { notFound, errorHandler } = require('./middleware/errorHandler');

const authRoutes = require('./routes/auth.routes');
const productsRoutes = require('./routes/products.routes');
const vendorsRoutes = require('./routes/vendors.routes');
const cartRoutes = require('./routes/cart.routes');
const ordersRoutes = require('./routes/orders.routes');
const khataRoutes = require('./routes/khata.routes');
const sandhaiRoutes = require('./routes/sandhai.routes');

// Touch the DB module so schema is applied before the server starts accepting traffic
require('./db/connection');

const app = express();
const PORT = process.env.PORT || 4000;
const CORS_ORIGIN = process.env.CORS_ORIGIN || '*';

app.use(cors({ origin: CORS_ORIGIN, credentials: true }));
app.use(express.json());
app.use(morgan('dev'));

app.get('/api/health', (req, res) => {
  res.json({ status: 'success', message: 'Thalluvandi API is running', time: new Date().toISOString() });
});

app.use('/api/auth', authRoutes);
app.use('/api/products', productsRoutes);
app.use('/api/vendors', vendorsRoutes);
app.use('/api/cart', cartRoutes);
app.use('/api/orders', ordersRoutes);
app.use('/api/khata', khataRoutes);
app.use('/api/sandhai', sandhaiRoutes);

// Serve the frontend (static build) from the same origin/port as the API,
// so this is a single deployable full-stack app.
const PUBLIC_DIR = path.join(__dirname, '..', 'public');
app.use(express.static(PUBLIC_DIR));
app.get(/^(?!\/api).*/, (req, res, next) => {
  res.sendFile(path.join(PUBLIC_DIR, 'index.html'), (err) => {
    if (err) next();
  });
});

app.use(notFound);
app.use(errorHandler);

const httpServer = http.createServer(app);
const io = initSocket(httpServer, CORS_ORIGIN);
app.locals.io = io; // routes reach this via req.app.locals.io

httpServer.listen(PORT, () => {
  console.log(`Thalluvandi API listening on http://localhost:${PORT}`);
  console.log(`WebSocket gateway ready on the same port (Socket.IO)`);
});

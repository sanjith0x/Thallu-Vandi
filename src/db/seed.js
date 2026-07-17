require('dotenv').config();
const { v4: uuid } = require('uuid');
const bcrypt = require('bcryptjs');
const db = require('./connection');

const reset = process.argv.includes('--reset');

function main() {
  const existing = db.prepare('SELECT COUNT(*) AS n FROM products').get().n;
  if (existing > 0 && !reset) {
    console.log(`Database already has ${existing} products. Run "npm run seed:reset" to wipe and reseed.`);
    process.exit(0);
  }

  if (reset) {
    console.log('Resetting existing data...');
    const tables = [
      'khata_ledger', 'khata_applications', 'khata_accounts',
      'order_items', 'orders', 'cart_items',
      'sandhai_allocations', 'sandhai_events',
      'inventory', 'products', 'categories', 'vendors', 'users'
    ];
    const txn = db.transaction(() => {
      for (const t of tables) db.prepare(`DELETE FROM ${t}`).run();
    });
    txn();
  }

  const passwordHash = bcrypt.hashSync('password123', 10);

  const insertUser = db.prepare(`
    INSERT INTO users (id, name, phone, email, password_hash, role)
    VALUES (@id, @name, @phone, @email, @password_hash, @role)
  `);

  const customer = { id: uuid(), name: 'Karthik Raman', phone: '+919876543210', email: 'karthik@example.com', password_hash: passwordHash, role: 'customer' };
  insertUser.run(customer);

  const categories = ['Vegetables', 'Dairy', 'Bakery', 'Tea & Snacks', 'Pharmacy', 'Hardware'];
  const insertCategory = db.prepare('INSERT INTO categories (id, name) VALUES (?, ?)');
  const categoryIds = {};
  for (const name of categories) {
    const id = uuid();
    insertCategory.run(id, name);
    categoryIds[name] = id;
  }

  const insertVendor = db.prepare(`
    INSERT INTO vendors (id, user_id, business_name, emoji, status, closing_time, khata_enabled, khata_default_limit_cents, image_url)
    VALUES (@id, @user_id, @business_name, @emoji, @status, @closing_time, @khata_enabled, @khata_default_limit_cents, @image_url)
  `);

  const vendorDefs = [
    { business_name: 'Muthu Vegetables & Fruits', emoji: '🥕', closing_time: '21:00', khata_enabled: 1, image_url: 'https://images.unsplash.com/photo-1488459716781-31db52582fe9?w=800&q=80&auto=format&fit=crop' },
    { business_name: 'Sri Sai Dairy', emoji: '🥛', closing_time: '20:30', khata_enabled: 1, image_url: 'https://images.unsplash.com/photo-1550583724-b2692b85b150?w=800&q=80&auto=format&fit=crop' },
    { business_name: 'Ravi Tea Stall', emoji: '🍵', closing_time: '22:00', khata_enabled: 1, image_url: 'https://images.unsplash.com/photo-1597318181409-cf64d0b5d8ee?w=800&q=80&auto=format&fit=crop' },
    { business_name: 'Amma Bakery', emoji: '🍞', closing_time: '20:00', khata_enabled: 0, image_url: 'https://images.unsplash.com/photo-1509440159596-0249088772ff?w=800&q=80&auto=format&fit=crop' },
    { business_name: 'Sundar Pharmacy', emoji: '💊', closing_time: '23:00', khata_enabled: 0, image_url: 'https://images.unsplash.com/photo-1576602976047-174e57a47881?w=800&q=80&auto=format&fit=crop' },
    { business_name: 'Anand Hardware', emoji: '🔩', closing_time: '19:30', khata_enabled: 0, image_url: 'https://images.unsplash.com/photo-1504148455328-c376907d081c?w=800&q=80&auto=format&fit=crop' }
  ];

  const vendors = {};
  for (const v of vendorDefs) {
    const vendorUser = {
      id: uuid(),
      name: `${v.business_name} Owner`,
      phone: `+91${Math.floor(7000000000 + Math.random() * 999999999)}`,
      email: null,
      password_hash: passwordHash,
      role: 'vendor'
    };
    insertUser.run(vendorUser);

    const id = uuid();
    insertVendor.run({
      id,
      user_id: vendorUser.id,
      business_name: v.business_name,
      emoji: v.emoji,
      status: 'ONLINE',
      closing_time: v.closing_time,
      khata_enabled: v.khata_enabled,
      khata_default_limit_cents: 50000,
      image_url: v.image_url
    });
    vendors[v.business_name] = id;
  }

  const insertProduct = db.prepare(`
    INSERT INTO products (id, vendor_id, category_id, name, emoji, unit, price_cents, compare_at_price_cents, khata_eligible, rating, image_url, description)
    VALUES (@id, @vendor_id, @category_id, @name, @emoji, @unit, @price_cents, @compare_at_price_cents, @khata_eligible, @rating, @image_url, @description)
  `);
  const insertInventory = db.prepare(`
    INSERT INTO inventory (product_id, stock_qty, low_stock_threshold) VALUES (?, ?, ?)
  `);

  const productDefs = [
    { vendor: 'Muthu Vegetables & Fruits', category: 'Vegetables', name: 'Heritage Vine Tomatoes', emoji: '🍅', unit: '500g', price: 35, compareAt: 45, khata: true, rating: 4.8, stock: 62, image_url: 'https://images.unsplash.com/photo-1546470427-e5ac89cd0b31?w=800&q=80&auto=format&fit=crop', description: 'Sun-ripened vine tomatoes picked this morning from nearby farms — juicy, tangy, and perfect for sambar, chutney, or salads.' },
    { vendor: 'Muthu Vegetables & Fruits', category: 'Vegetables', name: 'Fresh Local Spinach', emoji: '🥬', unit: 'bunch', price: 18, compareAt: null, khata: true, rating: 4.6, stock: 90, image_url: 'https://images.unsplash.com/photo-1576045057995-568f588f82fb?w=800&q=80&auto=format&fit=crop', description: 'Tender, dark-green spinach leaves, hand-picked daily. Great for poriyal, dal, or a quick stir fry.' },
    { vendor: 'Sri Sai Dairy', category: 'Dairy', name: 'Farm Fresh Milk', emoji: '🥛', unit: '500ml', price: 32, compareAt: null, khata: true, rating: 4.9, stock: 40, image_url: 'https://images.unsplash.com/photo-1550583724-b2692b85b150?w=800&q=80&auto=format&fit=crop', description: 'Whole cow\'s milk delivered fresh every morning, no additives, no shortcuts — just how your grandmother remembers it.' },
    { vendor: 'Sri Sai Dairy', category: 'Dairy', name: 'Homemade Ghee', emoji: '🧈', unit: '250g', price: 220, compareAt: 260, khata: true, rating: 4.7, stock: 14, image_url: 'https://images.unsplash.com/photo-1631206753348-db44968fd440?w=800&q=80&auto=format&fit=crop', description: 'Slow-simmered, small-batch ghee made the traditional way — rich aroma, golden colour, zero preservatives.' },
    { vendor: 'Amma Bakery', category: 'Bakery', name: 'Whole Wheat Bread', emoji: '🍞', unit: 'loaf', price: 42, compareAt: null, khata: false, rating: 4.5, stock: 22, image_url: 'https://images.unsplash.com/photo-1509440159596-0249088772ff?w=800&q=80&auto=format&fit=crop', description: 'Soft, fibre-rich whole wheat loaf baked fresh every morning — no maida, no preservatives.' },
    { vendor: 'Amma Bakery', category: 'Bakery', name: 'Eggless Cupcakes', emoji: '🧁', unit: 'box of 4', price: 90, compareAt: 120, khata: false, rating: 4.9, stock: 8, image_url: 'https://images.unsplash.com/photo-1519869325930-281384150729?w=800&q=80&auto=format&fit=crop', description: 'Soft, eggless vanilla cupcakes topped with a light buttercream swirl — a neighbourhood favourite.' },
    { vendor: 'Ravi Tea Stall', category: 'Tea & Snacks', name: 'Nilgiri Loose Tea', emoji: '🍵', unit: '100g', price: 60, compareAt: null, khata: true, rating: 4.8, stock: 50, image_url: 'https://images.unsplash.com/photo-1597318181409-cf64d0b5d8ee?w=800&q=80&auto=format&fit=crop', description: 'Strong, aromatic Nilgiri loose-leaf tea, sourced straight from the hills — brews the perfect cutting chai.' },
    { vendor: 'Ravi Tea Stall', category: 'Tea & Snacks', name: 'Murukku (Fresh Batch)', emoji: '🍪', unit: '250g', price: 50, compareAt: 65, khata: true, rating: 4.7, stock: 19, image_url: 'https://images.unsplash.com/photo-1621939514649-280e2ee25f60?w=800&q=80&auto=format&fit=crop', description: 'Crispy, hand-twisted murukku fried fresh in small batches — the perfect evening tea-time snack.' },
    { vendor: 'Sundar Pharmacy', category: 'Pharmacy', name: 'Paracetamol Strip', emoji: '💊', unit: '10 tabs', price: 18, compareAt: null, khata: false, rating: 4.9, stock: 120, image_url: 'https://images.unsplash.com/photo-1584308666744-24d5c474f2ae?w=800&q=80&auto=format&fit=crop', description: 'Standard 500mg paracetamol strip for fever and mild pain relief. Always check dosage with your pharmacist.' },
    { vendor: 'Sundar Pharmacy', category: 'Pharmacy', name: 'First Aid Kit — Basic', emoji: '🩹', unit: 'kit', price: 180, compareAt: 220, khata: false, rating: 4.6, stock: 11, image_url: 'https://images.unsplash.com/photo-1603398938378-e54eab446dde?w=800&q=80&auto=format&fit=crop', description: 'Compact home first-aid kit with bandages, antiseptic, gauze, and basic essentials for everyday emergencies.' },
    { vendor: 'Anand Hardware', category: 'Hardware', name: 'Assorted Screws Pack', emoji: '🔩', unit: 'pack', price: 60, compareAt: null, khata: false, rating: 4.4, stock: 33, image_url: 'https://images.unsplash.com/photo-1609205807107-e8ec2120f9de?w=800&q=80&auto=format&fit=crop', description: 'Mixed pack of common screw sizes for household repairs and small carpentry jobs.' },
    { vendor: 'Anand Hardware', category: 'Hardware', name: '6-in-1 Screwdriver Set', emoji: '🪛', unit: 'set', price: 150, compareAt: 190, khata: false, rating: 4.5, stock: 6, image_url: 'https://images.unsplash.com/photo-1567361672830-f7aa558a5bcc?w=800&q=80&auto=format&fit=crop', description: 'Durable 6-in-1 screwdriver with interchangeable heads — a compact must-have for every home toolbox.' }
  ];

  const productIds = {};
  for (const p of productDefs) {
    const id = uuid();
    insertProduct.run({
      id,
      vendor_id: vendors[p.vendor],
      category_id: categoryIds[p.category],
      name: p.name,
      emoji: p.emoji,
      unit: p.unit,
      price_cents: p.price * 100,
      compare_at_price_cents: p.compareAt ? p.compareAt * 100 : null,
      khata_eligible: p.khata ? 1 : 0,
      rating: p.rating,
      image_url: p.image_url,
      description: p.description
    });
    insertInventory.run(id, p.stock, 5);
    productIds[p.name] = id;
  }

  // Weekly Sandhai flash-sale on the tomatoes and murukku. Scheduled for
  // *today's* weekday, starting from the current hour, so the demo shows it
  // live right after seeding — but it will only recur on this same weekday
  // and hour-window every week from now on (see sandhai.routes.js).
  const now = new Date();
  const eventId = uuid();
  db.prepare(`
    INSERT INTO sandhai_events (id, title, weekday, start_hour, end_hour, start_time, end_time, is_active)
    VALUES (?, ?, ?, ?, ?, ?, ?, 1)
  `).run(
    eventId,
    'Weekly Sandhai — Evening Veggie Rush',
    now.getDay(),
    now.getHours(),
    Math.min(now.getHours() + 3, 24),
    now.toISOString(),
    new Date(Date.now() + 3 * 60 * 60 * 1000).toISOString()
  );

  const insertAllocation = db.prepare(`
    INSERT INTO sandhai_allocations (id, sandhai_event_id, product_id, sandhai_price_cents, allocated_qty, sold_qty, reserved_qty)
    VALUES (?, ?, ?, ?, ?, 0, 0)
  `);
  insertAllocation.run(uuid(), eventId, productIds['Heritage Vine Tomatoes'], 28 * 100, 100);
  insertAllocation.run(uuid(), eventId, productIds['Murukku (Fresh Batch)'], 38 * 100, 50);

  // Pre-approve a Khata account for the demo customer at Muthu Vegetables
  const khataAccountId = uuid();
  db.prepare(`
    INSERT INTO khata_accounts (id, user_id, vendor_id, credit_limit_cents, utilized_cents, status)
    VALUES (?, ?, ?, ?, 0, 'ACTIVE')
  `).run(khataAccountId, customer.id, vendors['Muthu Vegetables & Fruits'], 50000);

  // A few sample reviews so product/vendor detail pages aren't empty on first run.
  const insertReview = db.prepare(`
    INSERT INTO reviews (id, target_type, target_id, user_id, rating, comment)
    VALUES (?, 'PRODUCT', ?, ?, ?, ?)
  `);
  const insertVendorReview = db.prepare(`
    INSERT INTO reviews (id, target_type, target_id, user_id, rating, comment)
    VALUES (?, 'VENDOR', ?, ?, ?, ?)
  `);
  const sampleProductReviews = [
    { product: 'Heritage Vine Tomatoes', rating: 5, comment: 'Super fresh, lasted the whole week without going soft.' },
    { product: 'Heritage Vine Tomatoes', rating: 4, comment: 'Good quality, slightly pricier than the street cart but worth it.' },
    { product: 'Farm Fresh Milk', rating: 5, comment: 'Tastes exactly like village milk. My kids love it.' },
    { product: 'Nilgiri Loose Tea', rating: 5, comment: 'Strong aroma, makes excellent cutting chai.' },
    { product: 'Murukku (Fresh Batch)', rating: 4, comment: 'Crispy and not too oily. Finished the pack in two days!' }
  ];
  for (const r of sampleProductReviews) {
    insertReview.run(uuid(), productIds[r.product], customer.id, r.rating, r.comment);
  }
  const sampleVendorReviews = [
    { vendor: 'Muthu Vegetables & Fruits', rating: 5, comment: 'Always fresh stock and fair prices. My go-to vegetable vendor.' },
    { vendor: 'Sri Sai Dairy', rating: 5, comment: 'Reliable daily delivery, never missed a morning.' },
    { vendor: 'Ravi Tea Stall', rating: 4, comment: 'Best tea in the neighbourhood, snacks are great too.' }
  ];
  for (const r of sampleVendorReviews) {
    insertVendorReview.run(uuid(), vendors[r.vendor], customer.id, r.rating, r.comment);
  }

  console.log('Seed complete.');
  console.log(`Demo customer login -> phone: ${customer.phone}  password: password123`);
}

main();

// Builds the small SYNTHETIC example database used in the README (tubes, orders, scrap events, operators; every name and number is made up).
// usage: node examples/make-shop-db.mjs ./shop.db        (needs Node 22.5+: it uses the built-in node:sqlite)
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
const file = process.argv[2]; if (!file) { console.error('usage: node examples/make-shop-db.mjs <new database file>'); process.exit(2); }
if (fs.existsSync(file)) { console.error(`${file} exists already; give a new file name`); process.exit(2); }
const db = new DatabaseSync(file);
db.exec(`CREATE TABLE tubes (id INTEGER PRIMARY KEY, material TEXT, od_in REAL, wall_in REAL);
CREATE TABLE orders (id INTEGER PRIMARY KEY, tube_id INTEGER, region TEXT, qty INTEGER, ordered_at TEXT);
CREATE TABLE scrap_events (id INTEGER PRIMARY KEY, order_id INTEGER, reason TEXT, qty INTEGER, unit_cost_usd REAL, scrapped_at TEXT);
CREATE TABLE operators (id INTEGER PRIMARY KEY, name TEXT, api_token TEXT);`);
const ins = (t, rows) => { const st = db.prepare(`INSERT INTO ${t} VALUES (${rows[0].map(() => '?').join(',')})`); for (const r of rows) st.run(...r); };
ins('tubes', [[1, '4130', 2.5, 0.12], [2, '304', 1.5, 0.065], [3, '6061', 3, 0.125], [4, '4130', 4.5, 0.25]]);
ins('orders', [[1, 1, 'west', 40, '2026-01-05'], [2, 2, 'east', 25, '2026-01-20'], [3, 3, 'west', 60, '2026-02-02'], [4, 4, 'north', 12, '2026-02-18'], [5, 1, 'east', 30, '2026-03-03'], [6, 2, 'west', 18, '2026-03-21']]);
ins('scrap_events', [[1, 1, 'dross', 3, 11.5, '2026-01-06'], [2, 1, 'bad_bend', 2, 11.5, '2026-01-08'], [3, 2, 'dross', 4, 7.25, '2026-01-22'], [4, 3, 'material_defect', 5, 9, '2026-02-05'], [5, 4, 'bad_bend', 1, 22, '2026-02-20'], [6, 5, 'dross', 6, 11.5, '2026-03-04'], [7, 6, 'drop_off', 2, 7.25, '2026-03-22'], [8, 3, 'dross', 3, 9, '2026-03-30']]);
ins('operators', [[1, 'A. Operator', 'made-up-token-1'], [2, 'B. Operator', 'made-up-token-2']]);
db.close(); console.log(`wrote ${file}`);

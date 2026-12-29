-- The spreadsheet as it arrived: one row per order line, with every fact about the customer and
-- the product typed again on each row. The next migrations take it apart, one normal form at a time.

CREATE SCHEMA staging;

CREATE TABLE staging.flat_sales (
	-- Whose spreadsheet this is. The only column the original file didn't have.
	org_id text NOT NULL,
	-- The row's place in the spreadsheet.
	line_no integer NOT NULL,
	order_no integer NOT NULL,
	order_date date NOT NULL,
	customer_name text NOT NULL,
	customer_email text NOT NULL,
	customer_city text NOT NULL,
	-- Text, even the price and quantity, because some cells hold a list: 'Sugar 1kg; Salt 800g'.
	product_name text NOT NULL,
	product_category text NOT NULL,
	unit_price text NOT NULL,
	quantity text NOT NULL,
	PRIMARY KEY (org_id, line_no)
);

-- Made-up sales for a demo company. pick() turns a text into a number from 1 to n, always the same
-- one for the same text, so every database gets identical rows. random() would not do that.
-- pg_temp means the function disappears when this connection closes.
CREATE FUNCTION pg_temp.pick(seed text, n integer) RETURNS integer
LANGUAGE sql IMMUTABLE
RETURN ('x' || substr(md5(seed), 1, 7))::bit(28)::integer % n + 1;

WITH
customers (id, name, email, city) AS (
	VALUES
		(1, 'Ali Traders', 'orders@alitraders.example', 'Lahore'),
		(2, 'Karachi Fresh Mart', 'buying@karachifresh.example', 'Karachi'),
		(3, 'Madina General Store', 'shop@madinageneral.example', 'Faisalabad'),
		(4, 'Bismillah Superstore', 'orders@bismillahsuper.example', 'Lahore'),
		(5, 'Capital Grocers', 'purchasing@capitalgrocers.example', 'Islamabad'),
		(6, 'O''Brien Stores', 'accounts@obrienstores.example', 'Karachi'),
		(7, 'Khyber Wholesale', 'sales@khyberwholesale.example', 'Peshawar'),
		(8, 'Multan Kiryana House', 'info@multankiryana.example', 'Multan'),
		(9, 'Rawal Mini Mart', 'orders@rawalmini.example', 'Rawalpindi'),
		(10, 'Quetta Provisions', 'desk@quettaprovisions.example', 'Quetta'),
		(11, 'Gulberg Corner Shop', 'hello@gulbergcorner.example', 'Lahore'),
		(12, 'Sialkot Family Store', 'orders@sialkotfamily.example', 'Sialkot')
),
products (id, name, category, price, price_from_july) AS (
	VALUES
		(1, 'Basmati Rice 5kg', 'Grains', 1850.00, 1990.00),
		(2, 'Wheat Flour 10kg', 'Grains', 1400.00, 1520.00),
		(3, 'Sugar 1kg', 'Pantry', 160.00, 160.00),
		(4, 'Cooking Oil 5L', 'Pantry', 2650.00, 2790.00),
		(5, 'Iodized Salt 800g', 'Pantry', 60.00, 60.00),
		(6, 'Black Tea 900g', 'Drinks', 1720.00, 1720.00),
		(7, 'Green Tea 100 Bags', 'Drinks', 540.00, 540.00),
		(8, 'Mango Juice 1L', 'Drinks', 280.00, 300.00),
		(9, 'Red Chilli Powder 400g', 'Spices', 480.00, 480.00),
		(10, 'Turmeric Powder 400g', 'Spices', 390.00, 390.00),
		(11, 'Dish Soap 1L', 'Household', 450.00, 450.00),
		(12, 'Laundry Detergent 2kg', 'Household', 980.00, 1040.00),
		(13, 'Red Lentils 1kg', 'Grains', 340.00, 340.00),
		(14, 'UHT Milk 1L Pack of 12', 'Dairy', 3600.00, 3600.00),
		(15, 'Saffron 1g', 'Spices', 950.00, 950.00)
),
-- 240 orders spread over 2026. Taking the lower of two picks makes some customers buy more often.
orders AS (
	SELECT
		n,
		DATE '2026-01-02' + (n - 1) * 360 / 239 AS order_date,
		CASE
			WHEN n % 60 = 30 THEN 12 -- otherwise customer 12 is never picked
			ELSE least(pg_temp.pick('customer a' || n, 12), pg_temp.pick('customer b' || n, 12))
		END AS customer_id,
		CASE
			WHEN n = 97 THEN 1 -- the only order for saffron
			WHEN n % 40 = 0 THEN 3 -- typed into a single row, below
			ELSE pg_temp.pick('lines' || n, 3)
		END AS line_count
	FROM generate_series(1, 240) AS n
),
-- One row per product bought. Steps of 5 through 14 products never repeat one within an order.
lines AS (
	SELECT
		o.n,
		line,
		o.order_date,
		o.customer_id,
		CASE
			WHEN o.n = 97 THEN 15
			ELSE (pg_temp.pick('product' || o.n, 14) + line * 5) % 14 + 1
		END AS product_id,
		CASE WHEN o.n = 97 THEN 2 ELSE pg_temp.pick('quantity' || o.n || '/' || line, 12) END AS quantity
	FROM orders AS o
	CROSS JOIN LATERAL generate_series(1, o.line_count) AS line
),
priced AS (
	SELECT
		l.*,
		p.name,
		p.category,
		CASE WHEN l.order_date < DATE '2026-07-01' THEN p.price ELSE p.price_from_july END AS price
	FROM lines AS l
	JOIN products AS p ON p.id = l.product_id
),
-- Most orders have one row per product. In six, someone typed the whole order into one row.
cells AS (
	SELECT n, line, order_date, customer_id, name, category, price::text AS price, quantity::text AS quantity
	FROM priced
	WHERE n % 40 <> 0
	UNION ALL
	SELECT
		n, 1, order_date, customer_id,
		string_agg(name, '; ' ORDER BY line),
		string_agg(category, '; ' ORDER BY line),
		string_agg(price::text, '; ' ORDER BY line),
		string_agg(quantity::text, '; ' ORDER BY line)
	FROM priced
	WHERE n % 40 = 0
	GROUP BY n, order_date, customer_id
)
INSERT INTO staging.flat_sales
SELECT
	'org_demo',
	row_number() OVER (ORDER BY c.n, c.line),
	1000 + c.n,
	c.order_date,
	u.name,
	u.email,
	-- Ali Traders moved from Lahore to Karachi in August.
	CASE WHEN u.id = 1 AND c.order_date >= DATE '2026-08-01' THEN 'Karachi' ELSE u.city END,
	c.name,
	c.category,
	c.price,
	c.quantity
FROM cells AS c
JOIN customers AS u ON u.id = c.customer_id;

-- In October someone copied an old row for Ali Traders and didn't notice the old city in it.
UPDATE staging.flat_sales
SET customer_city = 'Lahore'
WHERE org_id = 'org_demo'
	AND order_no = (
		SELECT min(order_no)
		FROM staging.flat_sales
		WHERE org_id = 'org_demo'
			AND customer_email = 'orders@alitraders.example'
			AND order_date >= DATE '2026-10-01'
	);

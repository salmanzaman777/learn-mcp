-- Second normal form (2NF): every other column depends on the whole key, not on part of it.
--
-- The key of staging.sales_1nf is (org_id, order_no, product_name). What breaks the rule:
--   order_date, customer_name, customer_email, customer_city   depend on the order alone
--   product_category                                           depends on the product alone
-- quantity needs the whole key. So does unit_price: the same product sold for different prices
-- on different orders, so the product alone can't tell you what was paid.
--
-- The fix: a table for the order's facts, one for the product's, and what is left for the line.

CREATE TABLE staging.orders_2nf (
	org_id text NOT NULL,
	order_no integer NOT NULL,
	order_date date NOT NULL,
	customer_name text NOT NULL,
	customer_email text NOT NULL,
	customer_city text NOT NULL,
	PRIMARY KEY (org_id, order_no)
);

-- If two lines of an order disagreed about the customer or date, DISTINCT would keep both and the
-- primary key would stop the migration.
INSERT INTO staging.orders_2nf
SELECT DISTINCT org_id, order_no, order_date, customer_name, customer_email, customer_city
FROM staging.sales_1nf;

CREATE TABLE staging.products_2nf (
	org_id text NOT NULL,
	product_name text NOT NULL,
	product_category text NOT NULL,
	-- A new fact, not the one on the order line: what the product costs now.
	unit_price numeric(12, 2) NOT NULL,
	PRIMARY KEY (org_id, product_name)
);

-- DISTINCT ON keeps the first row for each product, here its latest sale. The spreadsheet has no
-- price list, so the latest price paid is the best answer to "what does it cost now?".
INSERT INTO staging.products_2nf
SELECT DISTINCT ON (org_id, product_name) org_id, product_name, product_category, unit_price
FROM staging.sales_1nf
ORDER BY org_id, product_name, order_date DESC, order_no DESC;

CREATE TABLE staging.order_items_2nf (
	org_id text NOT NULL,
	order_no integer NOT NULL,
	product_name text NOT NULL,
	quantity integer NOT NULL,
	unit_price numeric(12, 2) NOT NULL,
	PRIMARY KEY (org_id, order_no, product_name)
);

INSERT INTO staging.order_items_2nf
SELECT org_id, order_no, product_name, quantity, unit_price
FROM staging.sales_1nf;

DROP TABLE staging.sales_1nf;

-- First normal form (1NF): every cell holds one value, and there are no repeating groups.
--
-- What breaks it in staging.flat_sales: product_name, product_category, unit_price and quantity.
-- In six rows each of them holds a list, such as 'Sugar 1kg; Iodized Salt 800g'.
--
-- The fix: one row per product. With one number per cell, price and quantity can be numbers at last.

CREATE TABLE staging.sales_1nf (
	org_id text NOT NULL,
	order_no integer NOT NULL,
	product_name text NOT NULL,
	order_date date NOT NULL,
	customer_name text NOT NULL,
	customer_email text NOT NULL,
	customer_city text NOT NULL,
	product_category text NOT NULL,
	unit_price numeric(12, 2) NOT NULL,
	quantity integer NOT NULL,
	-- What a row is about: one product on one order of one company.
	PRIMARY KEY (org_id, order_no, product_name)
);

-- unnest() reads the four lists side by side: first name with first price, second with second.
-- A list that is too short would give a NULL, which NOT NULL above refuses, so nothing is lost quietly.
INSERT INTO staging.sales_1nf
SELECT
	f.org_id, f.order_no, cell.product_name, f.order_date,
	f.customer_name, f.customer_email, f.customer_city,
	cell.product_category, cell.unit_price::numeric, cell.quantity::integer
FROM staging.flat_sales AS f
CROSS JOIN LATERAL unnest(
	string_to_array(f.product_name, '; '),
	string_to_array(f.product_category, '; '),
	string_to_array(f.unit_price, '; '),
	string_to_array(f.quantity, '; ')
) AS cell (product_name, product_category, unit_price, quantity);

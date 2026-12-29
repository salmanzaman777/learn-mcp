<!-- Fill in after the deploy. This URL must be the first line. -->
Live server: (not deployed yet)

# Step 05 notes: Relational Databases and Normal Forms with Neon

Route: FDE Hackathon
Hours: in class 0 · at home ___ · total ___

Claude Code wrote the migrations, seed script and tests, and drafted the walkthrough and diagram below. <!-- Say what you checked, changed and did yourself. -->

## What I built and how to run it

<!-- In your own words. -->

- `npm run db:migrate:dev` applies the migrations to the dev branch, and `npm run db:migrate:step-05` to the `step-05` branch.
- `npm run db:seed:step-05 -- <company ID>` copies the demo company's sales into my company.
- `npm test` runs every test against a real Postgres that the test run starts and deletes.

## From one flat table to 3NF

`staging.flat_sales` is the spreadsheet as it arrived: 467 rows for 240 orders. Each step below fixes one kind of mistake and loses no sale.

| After | Tables (rows) |
|-|-|
| The spreadsheet | `flat_sales` (467) |
| 1NF | `sales_1nf` (479) |
| 2NF | `orders_2nf` (240), `products_2nf` (15), `order_items_2nf` (479) |
| 3NF | `customers` (12), `categories` (6), `products` (15), `orders` (240), `order_items` (479) |

The in-between tables are dropped once the next form has their data. `staging.flat_sales` stays, for `compare_designs`.

### First normal form (`0002_first_normal_form.sql`)

**Rule:** every cell holds one value, and there are no repeating groups.

**What breaks it:** `product_name`, `product_category`, `unit_price` and `quantity`. In six rows each holds a list. Order 1040 is one row:

| product_name | product_category | unit_price | quantity |
|-|-|-|-|
| Red Chilli Powder 400g; UHT Milk 1L Pack of 12; Iodized Salt 800g | Spices; Dairy; Pantry | 480.00; 3600.00; 60.00 | 4; 1; 12 |

**Fix:** one row per product, so order 1040 becomes three rows. The six rows become 18, which is why 467 rows became 479. Price and quantity were text because of the lists, and are now numbers. The key is `(org_id, order_no, product_name)`.

### Second normal form (`0003_second_normal_form.sql`)

**Rule:** every other column depends on the whole key, not on part of it.

**What breaks it**, with the key `(org_id, order_no, product_name)`:

| Column | Depends on |
|-|-|
| `order_date`, `customer_name`, `customer_email`, `customer_city` | the order alone |
| `product_category` | the product alone |
| `quantity`, `unit_price` | the whole key, so they stay |

`unit_price` stays because Basmati Rice 5kg sold for 1,850 before July and 1,990 after. The product alone doesn't tell you what was paid.

**Fix:** one table for orders, one for products, and what is left is the order line. This ends the insert anomaly (a product can exist before anyone buys it) and the delete anomaly (deleting order 1097 no longer loses Saffron 1g).

### Third normal form (`0004_third_normal_form.sql`)

**Rule:** no column depends on another column that isn't the key.

**What breaks it:** `customer_name` and `customer_city` on `orders_2nf`. They depend on `customer_email`, which isn't the key. Ali Traders' city was still written on 38 orders: 22 said Lahore and 16 said Karachi.

**Fix:** a `customers` table, with only `customer_id` on the order. This ends the update anomaly: a customer who moves is one changed row, where the spreadsheet needed 71.

`categories` is a design choice more than a 3NF fix. A bare category name on a product doesn't break the rule, but its own table means a typo can't invent a new category.

### The copy kept on purpose: `order_items.unit_price`

`products.unit_price` is what the product costs now. `order_items.unit_price` is what the customer paid. They start equal and are still two different facts, because only one of them may change later.

Working out 2026's revenue from today's prices gives 3,610,030. The customers actually paid 3,556,250. Without the copy, every price rise would rewrite the past.

## The final design

```mermaid
erDiagram
    customers ||--o{ orders : places
    categories ||--o{ products : groups
    orders ||--o{ order_items : contains
    products ||--o{ order_items : "is sold on"

    customers {
        text org_id PK, UK
        integer customer_id PK
        text name
        text email UK "unique per company"
        text city
    }
    categories {
        text org_id PK, UK
        integer category_id PK
        text name UK "unique per company"
    }
    products {
        text org_id PK, FK, UK
        integer product_id PK
        text name UK "unique per company"
        integer category_id FK
        numeric unit_price "price now"
    }
    orders {
        text org_id PK, FK
        integer order_id PK
        integer customer_id FK
        date order_date
    }
    order_items {
        text org_id PK, FK
        integer order_id PK, FK
        integer product_id PK, FK
        integer quantity "more than 0"
        numeric unit_price "price when sold"
    }
```

An order has many products and a product is on many orders. `order_items` is the table that links them.

### The company is in every key

Every primary, foreign and unique key starts with `org_id`. A link is a pair, such as `(org_id, order_id)`, so an order line can only point at an order of its own company. The database refuses anything else with error 23503, whatever code sends it. Two companies can still both have an order 1001, or a customer with the same email.

This keeps links inside one company. It doesn't stop a query that forgets to filter by company from reading everyone's rows: until step 6 adds row-level security, each tool's fixed SQL must do that.

Book: [19.4](https://agentfactory.panaversity.org/building-ai-workers/business-data-and-retrieval/designing-the-ap-tables/) shows the company in every key, and [19.7](https://agentfactory.panaversity.org/building-ai-workers/business-data-and-retrieval/three-ways-to-keep-data-apart/) compares shared tables with a database per company.

### Rules the database enforces

| Rule | Stops |
|-|-|
| `NOT NULL` on every column | An order with no date |
| `CHECK (quantity > 0)` | A line that sells nothing |
| `CHECK (unit_price >= 0 AND unit_price <> 'NaN')` | A negative price, or one that isn't a number |
| `CHECK` on names, cities and emails | Blank text, and one email saved as two customers because of capitals |
| `UNIQUE (org_id, email)`, `UNIQUE (org_id, name)` | The same customer, product or category twice |
| `PRIMARY KEY (org_id, order_id, product_id)` | The same product twice on one order |
| Foreign keys | Deleting a customer who has orders |

## My decisions

<!-- Check these three, change what you disagree with, and add your own. -->

- **Ali Traders is in Karachi**, the city on their latest order. The cost: the design no longer knows they were in Lahore, so sales by city now count all their orders under Karachi. 292,190 of their 521,570 was sold on rows that said Lahore. If Stockroom needs sales by the city at the time, the order should keep its own copy of the city, as the order line does with the price.
- **A product's current price is its latest sale price**, because the spreadsheet has no price list.
- **The spreadsheet's order number is the `order_id`.** New orders start at 1241.

## Practice

Practice:

## Reflection

- What I learned:
- What was hard, and how I got past it:
- What I will learn next on my own:

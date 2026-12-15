CREATE TABLE IF NOT EXISTS users (
    id BIGSERIAL PRIMARY KEY,
    name TEXT NOT NULL UNIQUE
);

CREATE TABLE IF NOT EXISTS products (
    id BIGSERIAL PRIMARY KEY,
    name TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    price NUMERIC(12, 2) NOT NULL CHECK (price > 0),
    stock INTEGER NOT NULL CHECK (stock >= 0),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE products ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();
ALTER TABLE products ADD COLUMN IF NOT EXISTS description TEXT NOT NULL DEFAULT '';

CREATE TABLE IF NOT EXISTS product_name_locks (
    normalized_name TEXT PRIMARY KEY
);

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM products
        GROUP BY LOWER(BTRIM(name))
        HAVING COUNT(*) > 1
    ) THEN
        EXECUTE 'CREATE UNIQUE INDEX IF NOT EXISTS products_name_ci_unique_idx ON products (LOWER(BTRIM(name)))';
    END IF;
END;
$$;

CREATE TABLE IF NOT EXISTS orders (
    id BIGSERIAL PRIMARY KEY,
    user_id BIGINT NOT NULL REFERENCES users(id),
    status TEXT NOT NULL DEFAULT 'COMPLETED' CHECK (status IN ('COMPLETED', 'CANCELLED')),
    cancelled_at TIMESTAMPTZ,
    idempotency_key TEXT,
    request_hash TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT orders_idempotency_pair_check
        CHECK ((idempotency_key IS NULL) = (request_hash IS NULL)),
    CONSTRAINT orders_cancellation_timestamp_check
        CHECK (
            (status = 'COMPLETED' AND cancelled_at IS NULL)
            OR (status = 'CANCELLED' AND cancelled_at IS NOT NULL)
        )
);

ALTER TABLE orders ADD COLUMN IF NOT EXISTS cancelled_at TIMESTAMPTZ;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS idempotency_key TEXT;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS request_hash TEXT;
UPDATE orders SET cancelled_at = created_at
WHERE status = 'CANCELLED' AND cancelled_at IS NULL;

CREATE UNIQUE INDEX IF NOT EXISTS orders_idempotency_key_unique_idx
    ON orders(idempotency_key);

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'orders_idempotency_pair_check'
          AND conrelid = 'orders'::regclass
    ) THEN
        ALTER TABLE orders ADD CONSTRAINT orders_idempotency_pair_check
            CHECK ((idempotency_key IS NULL) = (request_hash IS NULL));
    END IF;
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'orders_cancellation_timestamp_check'
          AND conrelid = 'orders'::regclass
    ) THEN
        ALTER TABLE orders ADD CONSTRAINT orders_cancellation_timestamp_check
            CHECK (
                (status = 'COMPLETED' AND cancelled_at IS NULL)
                OR (status = 'CANCELLED' AND cancelled_at IS NOT NULL)
            );
    END IF;
END;
$$;

CREATE TABLE IF NOT EXISTS order_items (
    order_id BIGINT NOT NULL REFERENCES orders(id),
    product_id BIGINT NOT NULL REFERENCES products(id),
    quantity INTEGER NOT NULL CHECK (quantity > 0),
    unit_price NUMERIC(12, 2) NOT NULL CHECK (unit_price > 0),
    PRIMARY KEY (order_id, product_id)
);

CREATE OR REPLACE FUNCTION enforce_order_has_items() RETURNS TRIGGER AS $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM order_items WHERE order_id = NEW.id) THEN
        RAISE EXCEPTION 'order % must contain at least one item', NEW.id
            USING ERRCODE = '23514';
    END IF;
    RETURN NULL;
END;
$$ LANGUAGE plpgsql;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_trigger
        WHERE tgname = 'orders_require_items'
          AND tgrelid = 'orders'::regclass
          AND NOT tgisinternal
    ) THEN
        CREATE CONSTRAINT TRIGGER orders_require_items
        AFTER INSERT OR UPDATE OF status ON orders
        DEFERRABLE INITIALLY DEFERRED
        FOR EACH ROW EXECUTE FUNCTION enforce_order_has_items();
    END IF;
END;
$$;

INSERT INTO users (name) VALUES ('Avery Chen'), ('Jordan Rivera')
ON CONFLICT (name) DO NOTHING;

INSERT INTO products (name, description, price, stock)
SELECT seed.name, seed.description, seed.price, seed.stock
FROM (VALUES
    ('Studio mug', 'A handmade ceramic mug with a comfortable handle, ideal for coffee or tea.', 18.00, 24),
    ('Linen tote', 'A lightweight reusable linen bag for everyday errands and essentials.', 32.00, 18),
    ('Desk planter', 'A compact planter that brings a touch of greenery to your desk or shelf.', 26.50, 12),
    ('Weekly planner', 'A simple weekly planner to organize tasks, notes, and priorities.', 14.00, 35)
) AS seed(name, description, price, stock)
WHERE NOT EXISTS (
    SELECT 1 FROM products
    WHERE LOWER(BTRIM(products.name)) = LOWER(BTRIM(seed.name))
)
ON CONFLICT DO NOTHING;

UPDATE products AS product
SET description = seed.description
FROM (VALUES
    ('Studio mug', 'A handmade ceramic mug with a comfortable handle, ideal for coffee or tea.'),
    ('Linen tote', 'A lightweight reusable linen bag for everyday errands and essentials.'),
    ('Desk planter', 'A compact planter that brings a touch of greenery to your desk or shelf.'),
    ('Weekly planner', 'A simple weekly planner to organize tasks, notes, and priorities.')
) AS seed(name, description)
WHERE product.name = seed.name AND product.description = '';

INSERT INTO product_name_locks (normalized_name)
SELECT DISTINCT LOWER(BTRIM(name))
FROM products
ON CONFLICT DO NOTHING;

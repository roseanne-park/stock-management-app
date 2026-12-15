# Stockroom

A simple order and inventory management app. The backend is Go's `net/http` with PostgreSQL; the frontend is React + TypeScript with Jest tests.

## Run with Docker Compose

Requirements: Docker with the Compose plugin.

```sh
docker compose up --build
```

Open the frontend at [http://localhost:5173](http://localhost:5173). The API is at [http://localhost:8080](http://localhost:8080), with health status at `/health`.

The database automatically creates its schema and seeds two users and four products on first startup. Seeded users: Avery Chen and Jordan Rivera. To stop the app, press `Ctrl+C`; use `docker compose down -v` only when you also want to remove persisted database data.

## Code organization

The React screen composes reusable components for the header, product catalog, order cart, order history, and product/feedback dialogs. Shared UI types and formatting/idempotency helpers live in `frontend/src/types.ts` and `frontend/src/utils`.

The Go HTTP handler delegates user, product, and order operations to composed services in `backend/internal/api/services.go`. Services own the database operations and transaction boundaries; handlers validate and translate HTTP requests and responses. This uses Go composition and interfaces rather than class inheritance.

## Run locally

Requirements: Go 1.23+, Node.js 22+, npm, and PostgreSQL 16+.

1. Create a PostgreSQL database and user (or use the Compose database).
2. Start the API:

   ```sh
   cd backend
   DATABASE_URL='postgres://stockroom:stockroom@localhost:5432/stockroom?sslmode=disable' go run ./cmd/server
   ```

   The API applies the embedded schema and seeds initial data at startup.
3. In a separate terminal, install frontend dependencies and start Vite:

   ```sh
   cd frontend
   npm install
   npm run dev
   ```

   Visit [http://localhost:5173](http://localhost:5173). Set `VITE_API_URL` if the API is not at `http://localhost:8080`.

## Tests

Run frontend unit/component tests with Jest:

```sh
cd frontend
npm test
```

Run backend unit tests (PostgreSQL integration tests skip unless `TEST_DATABASE_URL` is set):

```sh
cd backend
go test ./...
```

Run the PostgreSQL integration tests, including multi-item rollback, idempotent retry, concurrent orders/cancellations, and restocking:

```sh
docker compose up -d db
docker compose --profile test run --rm backend-tests
```

## API examples

All request and response bodies use JSON. Errors have a stable shape, for example:

```json
{
  "success": false,
  "error": {
    "code": "INSUFFICIENT_STOCK",
    "message": "Insufficient stock for product Studio mug",
    "details": { "product_id": 1, "requested": 5, "available": 2 }
  }
}
```

```sh
# List users and products
curl http://localhost:8080/users
curl http://localhost:8080/products

# Add a product
curl -X POST http://localhost:8080/products \
  -H 'Content-Type: application/json' \
  -d '{"name":"Desk lamp","description":"An adjustable lamp for a focused, comfortable workspace.","price":42.50,"stock":10}'

# Update product details and stock
curl -X PUT http://localhost:8080/products/1 \
  -H 'Content-Type: application/json' \
  -d '{"name":"Studio mug","description":"A handmade ceramic mug with a comfortable handle, ideal for coffee or tea.","price":18,"stock":24}'

# Create an order (deducts stock transactionally; retain the key when retrying)
curl -X POST http://localhost:8080/orders \
  -H 'Content-Type: application/json' \
  -H 'Idempotency-Key: demo-order-001' \
  -d '{"user_id":1,"items":[{"product_id":1,"quantity":2},{"product_id":2,"quantity":1}]}'

# Add stock without overwriting the current quantity
curl -X POST http://localhost:8080/products/1/restock \
  -H 'Content-Type: application/json' \
  -d '{"quantity":5}'

# Read order history and a single order
curl http://localhost:8080/orders
curl http://localhost:8080/orders/1

# Cancel (restores stock once; repeat calls are safe)
curl -X POST http://localhost:8080/orders/1/cancel
```

### Routes

| Method | Path | Purpose |
| --- | --- | --- |
| GET | `/health` | Health check |
| GET | `/users` | List seeded users |
| GET | `/products` | List products, descriptions, and current stock |
| POST | `/products` | Create product |
| GET | `/products/{id}` | Product detail |
| PUT | `/products/{id}` | Update product name, description, price, and stock |
| POST | `/products/{id}/restock` | Add a positive stock quantity |
| GET | `/orders` | List orders with items and totals |
| POST | `/orders` | Create order and reserve stock |
| GET | `/orders/{id}` | Order detail |
| POST | `/orders/{id}/cancel` | Cancel order and restore stock idempotently |

## Data integrity

Order creation uses one PostgreSQL transaction and locks all requested products with `SELECT ... FOR UPDATE` in ascending ID order before checking or changing stock. Any insufficient item rolls back the complete transaction. Duplicate product lines are combined, and prices are read from PostgreSQL and snapshotted in order items. An optional `Idempotency-Key` prevents duplicate orders on client retries; reusing a key with a different payload returns a conflict. Cancellation locks the order row, restores each item, records `cancelled_at`, and marks the order cancelled in the same transaction, so concurrent repeated cancellations cannot restore stock twice. A deferred database constraint also rejects orders without items.

Product names are unique case-insensitively after trimming whitespace. The API serializes product-name changes in PostgreSQL, so concurrent create requests cannot insert the same name. Existing duplicate product rows are not deleted or merged automatically; new duplicate creates are rejected.
# stock-management-app

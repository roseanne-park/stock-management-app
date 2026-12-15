package api

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"errors"
	"fmt"
	"net/http"
	"sort"
	"strings"

	"github.com/lib/pq"
)

type UserService struct {
	db *sql.DB
}

func NewUserService(db *sql.DB) *UserService {
	return &UserService{db: db}
}

func (s *UserService) List(ctx context.Context) ([]User, error) {
	rows, err := s.db.QueryContext(ctx, "SELECT id, name FROM users ORDER BY name")
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	users := []User{}
	for rows.Next() {
		var user User
		if err := rows.Scan(&user.ID, &user.Name); err != nil {
			return nil, err
		}
		users = append(users, user)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	return users, nil
}

type ProductService struct {
	db *sql.DB
}

func NewProductService(db *sql.DB) *ProductService {
	return &ProductService{db: db}
}

func (s *ProductService) List(ctx context.Context) ([]Product, error) {
	rows, err := s.db.QueryContext(ctx, "SELECT id, name, description, price, stock FROM products ORDER BY name")
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	products := []Product{}
	for rows.Next() {
		var product Product
		if err := rows.Scan(&product.ID, &product.Name, &product.Description, &product.Price, &product.Stock); err != nil {
			return nil, err
		}
		products = append(products, product)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	return products, nil
}

func (s *ProductService) Get(ctx context.Context, id int64) (Product, error) {
	var product Product
	err := s.db.QueryRowContext(ctx,
		"SELECT id, name, description, price, stock FROM products WHERE id = $1", id,
	).Scan(&product.ID, &product.Name, &product.Description, &product.Price, &product.Stock)
	return product, err
}

func (s *ProductService) Create(ctx context.Context, input Product) (Product, error) {
	input.Description = strings.TrimSpace(input.Description)
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return Product{}, err
	}
	defer tx.Rollback()

	if err := lockProductName(ctx, tx, input.Name); err != nil {
		return Product{}, err
	}
	var exists bool
	if err := tx.QueryRowContext(ctx,
		"SELECT EXISTS(SELECT 1 FROM products WHERE LOWER(BTRIM(name)) = LOWER(BTRIM($1)))",
		input.Name,
	).Scan(&exists); err != nil {
		return Product{}, err
	}
	if exists {
		return Product{}, serviceFailure(http.StatusConflict, "PRODUCT_NAME_EXISTS", "a product with this name already exists", nil)
	}

	err = tx.QueryRowContext(ctx,
		"INSERT INTO products (name, description, price, stock) VALUES ($1, $2, $3, $4) RETURNING id, name, description, price, stock",
		strings.TrimSpace(input.Name), input.Description, input.Price, input.Stock,
	).Scan(&input.ID, &input.Name, &input.Description, &input.Price, &input.Stock)
	if err != nil {
		if isDuplicateProductName(err) {
			return Product{}, serviceFailure(http.StatusConflict, "PRODUCT_NAME_EXISTS", "a product with this name already exists", nil)
		}
		return Product{}, err
	}
	if err := tx.Commit(); err != nil {
		if isDuplicateProductName(err) {
			return Product{}, serviceFailure(http.StatusConflict, "PRODUCT_NAME_EXISTS", "a product with this name already exists", nil)
		}
		return Product{}, err
	}
	return input, nil
}

func (s *ProductService) Update(ctx context.Context, id int64, input Product) (Product, error) {
	input.Description = strings.TrimSpace(input.Description)
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return Product{}, err
	}
	defer tx.Rollback()

	if err := lockProductName(ctx, tx, input.Name); err != nil {
		return Product{}, err
	}
	var duplicate bool
	if err := tx.QueryRowContext(ctx,
		"SELECT EXISTS(SELECT 1 FROM products WHERE LOWER(BTRIM(name)) = LOWER(BTRIM($1)) AND id <> $2)",
		input.Name, id,
	).Scan(&duplicate); err != nil {
		return Product{}, err
	}
	if duplicate {
		return Product{}, serviceFailure(http.StatusConflict, "PRODUCT_NAME_EXISTS", "a product with this name already exists", nil)
	}

	err = tx.QueryRowContext(ctx,
		"UPDATE products SET name = $1, description = $2, price = $3, stock = $4, updated_at = NOW() WHERE id = $5 RETURNING id, name, description, price, stock",
		strings.TrimSpace(input.Name), input.Description, input.Price, input.Stock, id,
	).Scan(&input.ID, &input.Name, &input.Description, &input.Price, &input.Stock)
	if errors.Is(err, sql.ErrNoRows) {
		return Product{}, serviceFailure(http.StatusNotFound, "NOT_FOUND", "product not found", nil)
	}
	if err != nil {
		if isDuplicateProductName(err) {
			return Product{}, serviceFailure(http.StatusConflict, "PRODUCT_NAME_EXISTS", "a product with this name already exists", nil)
		}
		return Product{}, err
	}
	if err := tx.Commit(); err != nil {
		if isDuplicateProductName(err) {
			return Product{}, serviceFailure(http.StatusConflict, "PRODUCT_NAME_EXISTS", "a product with this name already exists", nil)
		}
		return Product{}, err
	}
	return input, nil
}

func (s *ProductService) Restock(ctx context.Context, id int64, quantity int) (Product, error) {
	var product Product
	err := s.db.QueryRowContext(ctx,
		`UPDATE products
		SET stock = stock + $1, updated_at = NOW()
		WHERE id = $2 AND stock <= 2147483647 - $1
		RETURNING id, name, description, price, stock`, quantity, id,
	).Scan(&product.ID, &product.Name, &product.Description, &product.Price, &product.Stock)
	if errors.Is(err, sql.ErrNoRows) {
		var exists bool
		if checkErr := s.db.QueryRowContext(ctx, "SELECT EXISTS(SELECT 1 FROM products WHERE id = $1)", id).Scan(&exists); checkErr != nil {
			return Product{}, checkErr
		}
		if exists {
			return Product{}, serviceFailure(http.StatusConflict, "CONFLICT", "restock would exceed the maximum stock", nil)
		}
		return Product{}, serviceFailure(http.StatusNotFound, "NOT_FOUND", "product not found", nil)
	}
	return product, err
}

type OrderService struct {
	db *sql.DB
}

func NewOrderService(db *sql.DB) *OrderService {
	return &OrderService{db: db}
}

func (s *OrderService) List(ctx context.Context) ([]Order, error) {
	rows, err := s.db.QueryContext(ctx, "SELECT id FROM orders ORDER BY created_at DESC, id DESC")
	if err != nil {
		return nil, err
	}
	ids := []int64{}
	for rows.Next() {
		var id int64
		if err := rows.Scan(&id); err != nil {
			rows.Close()
			return nil, err
		}
		ids = append(ids, id)
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		return nil, err
	}
	if err := rows.Close(); err != nil {
		return nil, err
	}

	orders := make([]Order, 0, len(ids))
	for _, id := range ids {
		order, err := s.Get(ctx, id)
		if err != nil {
			return nil, serviceFailure(http.StatusInternalServerError, "INTERNAL_ERROR", "unable to read order details", nil)
		}
		orders = append(orders, order)
	}
	return orders, nil
}

func (s *OrderService) Get(ctx context.Context, id int64) (Order, error) {
	var order Order
	err := s.db.QueryRowContext(ctx,
		`SELECT o.id, o.user_id, u.name, o.status, o.created_at, o.cancelled_at,
			COALESCE(SUM(oi.quantity), 0), COALESCE(SUM(oi.quantity * oi.unit_price), 0)
		FROM orders o
		JOIN users u ON u.id = o.user_id
		LEFT JOIN order_items oi ON oi.order_id = o.id
		WHERE o.id = $1
		GROUP BY o.id, u.name`, id,
	).Scan(&order.ID, &order.UserID, &order.UserName, &order.Status, &order.CreatedAt, &order.CancelledAt, &order.TotalItems, &order.TotalAmount)
	if err != nil {
		return Order{}, err
	}
	order.Items = []OrderItem{}
	rows, err := s.db.QueryContext(ctx,
		`SELECT oi.product_id, p.name, oi.quantity, oi.unit_price
		FROM order_items oi JOIN products p ON p.id = oi.product_id
		WHERE oi.order_id = $1 ORDER BY p.name`, id,
	)
	if err != nil {
		return Order{}, err
	}
	defer rows.Close()
	for rows.Next() {
		var item OrderItem
		if err := rows.Scan(&item.ProductID, &item.ProductName, &item.Quantity, &item.UnitPrice); err != nil {
			return Order{}, err
		}
		order.Items = append(order.Items, item)
	}
	if err := rows.Err(); err != nil {
		return Order{}, err
	}
	return order, nil
}

func (s *OrderService) Create(ctx context.Context, input CreateOrderInput, idempotencyKey string) (Order, int, error) {
	if input.UserID <= 0 {
		return Order{}, 0, serviceFailure(http.StatusBadRequest, "BAD_REQUEST", "user_id must be a positive integer", nil)
	}
	quantities, err := aggregateItems(input.Items)
	if err != nil {
		return Order{}, 0, serviceFailure(http.StatusBadRequest, "BAD_REQUEST", err.Error(), nil)
	}
	productIDs := make([]int64, 0, len(quantities))
	for productID := range quantities {
		productIDs = append(productIDs, productID)
	}
	sort.Slice(productIDs, func(i, j int) bool { return productIDs[i] < productIDs[j] })

	idempotencyKey = strings.TrimSpace(idempotencyKey)
	if len(idempotencyKey) > 128 {
		return Order{}, 0, serviceFailure(http.StatusBadRequest, "BAD_REQUEST", "Idempotency-Key must be 128 characters or fewer", nil)
	}
	requestHash := orderRequestHash(input.UserID, productIDs, quantities)

	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return Order{}, 0, err
	}
	defer tx.Rollback()

	var userExists bool
	if err := tx.QueryRowContext(ctx, "SELECT EXISTS(SELECT 1 FROM users WHERE id = $1)", input.UserID).Scan(&userExists); err != nil {
		return Order{}, 0, err
	}
	if !userExists {
		return Order{}, 0, serviceFailure(http.StatusBadRequest, "BAD_REQUEST", "user not found", nil)
	}

	var orderID int64
	if idempotencyKey == "" {
		err = tx.QueryRowContext(ctx,
			"INSERT INTO orders (user_id) VALUES ($1) RETURNING id",
			input.UserID,
		).Scan(&orderID)
	} else {
		err = tx.QueryRowContext(ctx,
			`INSERT INTO orders (user_id, idempotency_key, request_hash)
			VALUES ($1, $2, $3)
			ON CONFLICT (idempotency_key) DO NOTHING
			RETURNING id`,
			input.UserID, idempotencyKey, requestHash,
		).Scan(&orderID)
		if errors.Is(err, sql.ErrNoRows) {
			var existingHash string
			if queryErr := tx.QueryRowContext(ctx,
				"SELECT id, request_hash FROM orders WHERE idempotency_key = $1",
				idempotencyKey,
			).Scan(&orderID, &existingHash); queryErr != nil {
				return Order{}, 0, serviceFailure(http.StatusInternalServerError, "INTERNAL_ERROR", "unable to load idempotent order", nil)
			}
			if existingHash != requestHash {
				return Order{}, 0, serviceFailure(http.StatusConflict, "IDEMPOTENCY_KEY_REUSED",
					"Idempotency-Key was already used for a different order", nil)
			}
			if err := tx.Commit(); err != nil {
				return Order{}, 0, serviceFailure(http.StatusInternalServerError, "INTERNAL_ERROR", "unable to finish idempotent order request", nil)
			}
			order, err := s.Get(ctx, orderID)
			if err != nil {
				return Order{}, 0, serviceFailure(http.StatusInternalServerError, "INTERNAL_ERROR", "unable to load existing order", nil)
			}
			return order, http.StatusOK, err
		}
	}
	if err != nil {
		return Order{}, 0, err
	}

	rows, err := tx.QueryContext(ctx,
		"SELECT id, name, description, price, stock FROM products WHERE id = ANY($1) ORDER BY id FOR UPDATE",
		pq.Array(productIDs),
	)
	if err != nil {
		return Order{}, 0, err
	}
	lockedProducts := make(map[int64]Product, len(productIDs))
	for rows.Next() {
		var product Product
		if err := rows.Scan(&product.ID, &product.Name, &product.Description, &product.Price, &product.Stock); err != nil {
			rows.Close()
			return Order{}, 0, err
		}
		lockedProducts[product.ID] = product
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		return Order{}, 0, err
	}
	if err := rows.Close(); err != nil {
		return Order{}, 0, err
	}

	for _, productID := range productIDs {
		product, exists := lockedProducts[productID]
		if !exists {
			return Order{}, 0, serviceFailure(http.StatusBadRequest, "BAD_REQUEST", fmt.Sprintf("product %d not found", productID), nil)
		}
		quantity := quantities[productID]
		if product.Stock < quantity {
			return Order{}, 0, serviceFailure(http.StatusConflict, "INSUFFICIENT_STOCK",
				fmt.Sprintf("Insufficient stock for product %s", product.Name),
				map[string]any{
					"product_id": productID,
					"requested":  quantity,
					"available":  product.Stock,
				})
		}
	}

	for _, productID := range productIDs {
		quantity := quantities[productID]
		var updatedID int64
		if err := tx.QueryRowContext(ctx,
			"UPDATE products SET stock = stock - $1, updated_at = NOW() WHERE id = $2 AND stock >= $1 RETURNING id",
			quantity, productID,
		).Scan(&updatedID); err != nil {
			return Order{}, 0, err
		}
		if _, err := tx.ExecContext(ctx,
			"INSERT INTO order_items (order_id, product_id, quantity, unit_price) SELECT $1, id, $3, price FROM products WHERE id = $2",
			orderID, productID, quantity,
		); err != nil {
			return Order{}, 0, err
		}
	}
	if err := tx.Commit(); err != nil {
		return Order{}, 0, err
	}
	order, err := s.Get(ctx, orderID)
	if err != nil {
		return Order{}, 0, serviceFailure(http.StatusInternalServerError, "INTERNAL_ERROR", "order was created but could not be loaded", nil)
	}
	return order, http.StatusCreated, err
}

func (s *OrderService) Cancel(ctx context.Context, id int64) (Order, error) {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return Order{}, err
	}
	defer tx.Rollback()

	var status string
	if err := tx.QueryRowContext(ctx, "SELECT status FROM orders WHERE id = $1 FOR UPDATE", id).Scan(&status); errors.Is(err, sql.ErrNoRows) {
		return Order{}, serviceFailure(http.StatusNotFound, "NOT_FOUND", "order not found", nil)
	} else if err != nil {
		return Order{}, err
	}
	if status == "CANCELLED" {
		if err := tx.Commit(); err != nil {
			return Order{}, serviceFailure(http.StatusInternalServerError, "INTERNAL_ERROR", "unable to finish cancellation", nil)
		}
		order, err := s.Get(ctx, id)
		if err != nil {
			return Order{}, serviceFailure(http.StatusInternalServerError, "INTERNAL_ERROR", "unable to load order", nil)
		}
		return order, nil
	}
	if status != "COMPLETED" {
		return Order{}, serviceFailure(http.StatusConflict, "INVALID_ORDER_STATUS", "order cannot be cancelled in its current state", nil)
	}

	rows, err := tx.QueryContext(ctx, "SELECT product_id, quantity FROM order_items WHERE order_id = $1 ORDER BY product_id", id)
	if err != nil {
		return Order{}, err
	}
	type reservedItem struct {
		productID int64
		quantity  int
	}
	items := []reservedItem{}
	for rows.Next() {
		var item reservedItem
		if err := rows.Scan(&item.productID, &item.quantity); err != nil {
			rows.Close()
			return Order{}, err
		}
		items = append(items, item)
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		return Order{}, err
	}
	if err := rows.Close(); err != nil {
		return Order{}, err
	}

	for _, item := range items {
		if _, err := tx.ExecContext(ctx, "UPDATE products SET stock = stock + $1, updated_at = NOW() WHERE id = $2", item.quantity, item.productID); err != nil {
			return Order{}, err
		}
	}
	result, err := tx.ExecContext(ctx,
		"UPDATE orders SET status = 'CANCELLED', cancelled_at = NOW() WHERE id = $1 AND status = 'COMPLETED'",
		id,
	)
	if err != nil {
		return Order{}, err
	}
	updated, err := result.RowsAffected()
	if err != nil {
		return Order{}, err
	}
	if updated != 1 {
		return Order{}, serviceFailure(http.StatusConflict, "INVALID_ORDER_STATUS", "order status changed before cancellation completed", nil)
	}
	if err := tx.Commit(); err != nil {
		return Order{}, err
	}
	order, err := s.Get(ctx, id)
	if err != nil {
		return Order{}, serviceFailure(http.StatusInternalServerError, "INTERNAL_ERROR", "order was cancelled but could not be loaded", nil)
	}
	return order, nil
}

type serviceError struct {
	status  int
	code    string
	message string
	details map[string]any
}

func (e *serviceError) Error() string {
	return e.message
}

func serviceFailure(status int, code, message string, details map[string]any) *serviceError {
	return &serviceError{status: status, code: code, message: message, details: details}
}

func orderRequestHash(userID int64, productIDs []int64, quantities map[int64]int) string {
	hash := sha256.New()
	fmt.Fprintf(hash, "user:%d;", userID)
	sortedIDs := append([]int64(nil), productIDs...)
	sort.Slice(sortedIDs, func(i, j int) bool { return sortedIDs[i] < sortedIDs[j] })
	for _, productID := range sortedIDs {
		fmt.Fprintf(hash, "product:%d:quantity:%d;", productID, quantities[productID])
	}
	return hex.EncodeToString(hash.Sum(nil))
}

func isDuplicateProductName(err error) bool {
	var postgresError *pq.Error
	return errors.As(err, &postgresError) &&
		postgresError.Code == "23505" &&
		postgresError.Constraint == "products_name_ci_unique_idx"
}

func lockProductName(ctx context.Context, tx *sql.Tx, name string) error {
	var normalizedName string
	if err := tx.QueryRowContext(ctx, "SELECT LOWER(BTRIM($1))", name).Scan(&normalizedName); err != nil {
		return err
	}
	if _, err := tx.ExecContext(ctx,
		"INSERT INTO product_name_locks (normalized_name) VALUES ($1) ON CONFLICT DO NOTHING",
		normalizedName,
	); err != nil {
		return err
	}
	return tx.QueryRowContext(ctx,
		"SELECT normalized_name FROM product_name_locks WHERE normalized_name = $1 FOR UPDATE",
		normalizedName,
	).Scan(&normalizedName)
}

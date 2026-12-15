package api

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"sort"
	"strconv"
	"strings"

	"github.com/lib/pq"
)

type Handler struct {
	db *sql.DB
}

func NewHandler(db *sql.DB) http.Handler {
	handler := &Handler{db: db}
	mux := http.NewServeMux()
	mux.HandleFunc("GET /health", handler.health)
	mux.HandleFunc("GET /users", handler.listUsers)
	mux.HandleFunc("GET /products", handler.listProducts)
	mux.HandleFunc("POST /products", handler.createProduct)
	mux.HandleFunc("GET /products/{id}", handler.getProduct)
	mux.HandleFunc("PUT /products/{id}", handler.updateProduct)
	mux.HandleFunc("POST /products/{id}/restock", handler.restockProduct)
	mux.HandleFunc("GET /orders", handler.listOrders)
	mux.HandleFunc("POST /orders", handler.createOrder)
	mux.HandleFunc("GET /orders/{id}", handler.getOrder)
	mux.HandleFunc("POST /orders/{id}/cancel", handler.cancelOrder)
	return cors(mux)
}

func cors(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Access-Control-Allow-Origin", "*")
		w.Header().Set("Access-Control-Allow-Methods", "GET, POST, PUT, OPTIONS")
		w.Header().Set("Access-Control-Allow-Headers", "Content-Type, Idempotency-Key")
		if r.Method == http.MethodOptions {
			w.WriteHeader(http.StatusNoContent)
			return
		}
		next.ServeHTTP(w, r)
	})
}

func (h *Handler) health(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, map[string]string{"status": "ok"})
}

func (h *Handler) listUsers(w http.ResponseWriter, r *http.Request) {
	rows, err := h.db.QueryContext(r.Context(), "SELECT id, name FROM users ORDER BY name")
	if err != nil {
		writeError(w, http.StatusInternalServerError, "unable to list users")
		return
	}
	defer rows.Close()
	users := []User{}
	for rows.Next() {
		var user User
		if err := rows.Scan(&user.ID, &user.Name); err != nil {
			writeError(w, http.StatusInternalServerError, "unable to read users")
			return
		}
		users = append(users, user)
	}
	if err := rows.Err(); err != nil {
		writeError(w, http.StatusInternalServerError, "unable to read users")
		return
	}
	writeJSON(w, http.StatusOK, users)
}

func (h *Handler) listProducts(w http.ResponseWriter, r *http.Request) {
	rows, err := h.db.QueryContext(r.Context(), "SELECT id, name, description, price, stock FROM products ORDER BY name")
	if err != nil {
		writeError(w, http.StatusInternalServerError, "unable to list products")
		return
	}
	defer rows.Close()
	products := []Product{}
	for rows.Next() {
		var product Product
		if err := rows.Scan(&product.ID, &product.Name, &product.Description, &product.Price, &product.Stock); err != nil {
			writeError(w, http.StatusInternalServerError, "unable to read products")
			return
		}
		products = append(products, product)
	}
	if err := rows.Err(); err != nil {
		writeError(w, http.StatusInternalServerError, "unable to read products")
		return
	}
	writeJSON(w, http.StatusOK, products)
}

func (h *Handler) createProduct(w http.ResponseWriter, r *http.Request) {
	var input Product
	if !decodeJSON(w, r, &input) {
		return
	}
	if err := validateProduct(input); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	input.Description = strings.TrimSpace(input.Description)
	tx, err := h.db.BeginTx(r.Context(), nil)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "unable to start product transaction")
		return
	}
	defer tx.Rollback()
	if err := lockProductName(r.Context(), tx, input.Name); err != nil {
		writeError(w, http.StatusInternalServerError, "unable to validate product name")
		return
	}
	var exists bool
	if err := tx.QueryRowContext(r.Context(),
		"SELECT EXISTS(SELECT 1 FROM products WHERE LOWER(BTRIM(name)) = LOWER(BTRIM($1)))",
		input.Name,
	).Scan(&exists); err != nil {
		writeError(w, http.StatusInternalServerError, "unable to validate product name")
		return
	}
	if exists {
		writeAPIError(w, http.StatusConflict, "PRODUCT_NAME_EXISTS", "a product with this name already exists", nil)
		return
	}
	err = tx.QueryRowContext(r.Context(),
		"INSERT INTO products (name, description, price, stock) VALUES ($1, $2, $3, $4) RETURNING id, name, description, price, stock",
		strings.TrimSpace(input.Name), input.Description, input.Price, input.Stock,
	).Scan(&input.ID, &input.Name, &input.Description, &input.Price, &input.Stock)
	if err != nil {
		if isDuplicateProductName(err) {
			writeAPIError(w, http.StatusConflict, "PRODUCT_NAME_EXISTS", "a product with this name already exists", nil)
			return
		}
		writeError(w, http.StatusInternalServerError, "unable to create product")
		return
	}
	if err := tx.Commit(); err != nil {
		if isDuplicateProductName(err) {
			writeAPIError(w, http.StatusConflict, "PRODUCT_NAME_EXISTS", "a product with this name already exists", nil)
			return
		}
		writeError(w, http.StatusInternalServerError, "unable to create product")
		return
	}
	writeJSON(w, http.StatusCreated, input)
}

func (h *Handler) getProduct(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r)
	if !ok {
		return
	}
	var product Product
	err := h.db.QueryRowContext(r.Context(),
		"SELECT id, name, description, price, stock FROM products WHERE id = $1", id,
	).Scan(&product.ID, &product.Name, &product.Description, &product.Price, &product.Stock)
	if errors.Is(err, sql.ErrNoRows) {
		writeError(w, http.StatusNotFound, "product not found")
		return
	}
	if err != nil {
		writeError(w, http.StatusInternalServerError, "unable to get product")
		return
	}
	writeJSON(w, http.StatusOK, product)
}

func (h *Handler) updateProduct(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r)
	if !ok {
		return
	}
	var input Product
	if !decodeJSON(w, r, &input) {
		return
	}
	if err := validateProduct(input); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	input.Description = strings.TrimSpace(input.Description)
	tx, err := h.db.BeginTx(r.Context(), nil)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "unable to start product transaction")
		return
	}
	defer tx.Rollback()
	if err := lockProductName(r.Context(), tx, input.Name); err != nil {
		writeError(w, http.StatusInternalServerError, "unable to validate product name")
		return
	}
	var duplicate bool
	if err := tx.QueryRowContext(r.Context(),
		"SELECT EXISTS(SELECT 1 FROM products WHERE LOWER(BTRIM(name)) = LOWER(BTRIM($1)) AND id <> $2)",
		input.Name, id,
	).Scan(&duplicate); err != nil {
		writeError(w, http.StatusInternalServerError, "unable to validate product name")
		return
	}
	if duplicate {
		writeAPIError(w, http.StatusConflict, "PRODUCT_NAME_EXISTS", "a product with this name already exists", nil)
		return
	}
	err = tx.QueryRowContext(r.Context(),
		"UPDATE products SET name = $1, description = $2, price = $3, stock = $4, updated_at = NOW() WHERE id = $5 RETURNING id, name, description, price, stock",
		strings.TrimSpace(input.Name), input.Description, input.Price, input.Stock, id,
	).Scan(&input.ID, &input.Name, &input.Description, &input.Price, &input.Stock)
	if errors.Is(err, sql.ErrNoRows) {
		writeError(w, http.StatusNotFound, "product not found")
		return
	}
	if err != nil {
		if isDuplicateProductName(err) {
			writeAPIError(w, http.StatusConflict, "PRODUCT_NAME_EXISTS", "a product with this name already exists", nil)
			return
		}
		writeError(w, http.StatusInternalServerError, "unable to update product")
		return
	}
	if err := tx.Commit(); err != nil {
		if isDuplicateProductName(err) {
			writeAPIError(w, http.StatusConflict, "PRODUCT_NAME_EXISTS", "a product with this name already exists", nil)
			return
		}
		writeError(w, http.StatusInternalServerError, "unable to update product")
		return
	}
	writeJSON(w, http.StatusOK, input)
}

func (h *Handler) restockProduct(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r)
	if !ok {
		return
	}
	var input struct {
		Quantity int `json:"quantity"`
	}
	if !decodeJSON(w, r, &input) {
		return
	}
	if input.Quantity <= 0 || input.Quantity > 2147483647 {
		writeError(w, http.StatusBadRequest, "quantity must be a positive whole number")
		return
	}

	var product Product
	err := h.db.QueryRowContext(r.Context(),
		`UPDATE products
		SET stock = stock + $1, updated_at = NOW()
		WHERE id = $2 AND stock <= 2147483647 - $1
		RETURNING id, name, description, price, stock`, input.Quantity, id,
	).Scan(&product.ID, &product.Name, &product.Description, &product.Price, &product.Stock)
	if errors.Is(err, sql.ErrNoRows) {
		var exists bool
		if checkErr := h.db.QueryRowContext(r.Context(), "SELECT EXISTS(SELECT 1 FROM products WHERE id = $1)", id).Scan(&exists); checkErr != nil {
			writeError(w, http.StatusInternalServerError, "unable to validate product")
			return
		}
		if exists {
			writeError(w, http.StatusConflict, "restock would exceed the maximum stock")
		} else {
			writeError(w, http.StatusNotFound, "product not found")
		}
		return
	}
	if err != nil {
		writeError(w, http.StatusInternalServerError, "unable to restock product")
		return
	}
	writeJSON(w, http.StatusOK, product)
}

func (h *Handler) listOrders(w http.ResponseWriter, r *http.Request) {
	rows, err := h.db.QueryContext(r.Context(), "SELECT id FROM orders ORDER BY created_at DESC, id DESC")
	if err != nil {
		writeError(w, http.StatusInternalServerError, "unable to list orders")
		return
	}
	ids := []int64{}
	for rows.Next() {
		var id int64
		if err := rows.Scan(&id); err != nil {
			rows.Close()
			writeError(w, http.StatusInternalServerError, "unable to read orders")
			return
		}
		ids = append(ids, id)
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		writeError(w, http.StatusInternalServerError, "unable to read orders")
		return
	}
	rows.Close()

	orders := make([]Order, 0, len(ids))
	for _, id := range ids {
		order, err := h.loadOrder(r, id)
		if err != nil {
			writeError(w, http.StatusInternalServerError, "unable to read order details")
			return
		}
		orders = append(orders, order)
	}
	writeJSON(w, http.StatusOK, orders)
}

func (h *Handler) getOrder(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r)
	if !ok {
		return
	}
	order, err := h.loadOrder(r, id)
	if errors.Is(err, sql.ErrNoRows) {
		writeError(w, http.StatusNotFound, "order not found")
		return
	}
	if err != nil {
		writeError(w, http.StatusInternalServerError, "unable to get order")
		return
	}
	writeJSON(w, http.StatusOK, order)
}

func (h *Handler) createOrder(w http.ResponseWriter, r *http.Request) {
	var input CreateOrderInput
	if !decodeJSON(w, r, &input) {
		return
	}
	if input.UserID <= 0 {
		writeError(w, http.StatusBadRequest, "user_id must be a positive integer")
		return
	}
	quantities, err := aggregateItems(input.Items)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	productIDs := make([]int64, 0, len(quantities))
	for productID := range quantities {
		productIDs = append(productIDs, productID)
	}
	sort.Slice(productIDs, func(i, j int) bool { return productIDs[i] < productIDs[j] })

	idempotencyKey := strings.TrimSpace(r.Header.Get("Idempotency-Key"))
	if len(idempotencyKey) > 128 {
		writeError(w, http.StatusBadRequest, "Idempotency-Key must be 128 characters or fewer")
		return
	}
	requestHash := orderRequestHash(input.UserID, productIDs, quantities)

	tx, err := h.db.BeginTx(r.Context(), nil)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "unable to start order transaction")
		return
	}
	defer tx.Rollback()

	var userExists bool
	if err := tx.QueryRowContext(r.Context(), "SELECT EXISTS(SELECT 1 FROM users WHERE id = $1)", input.UserID).Scan(&userExists); err != nil {
		writeError(w, http.StatusInternalServerError, "unable to validate user")
		return
	}
	if !userExists {
		writeError(w, http.StatusBadRequest, "user not found")
		return
	}

	var orderID int64
	if idempotencyKey == "" {
		err = tx.QueryRowContext(r.Context(),
			"INSERT INTO orders (user_id) VALUES ($1) RETURNING id",
			input.UserID,
		).Scan(&orderID)
	} else {
		err = tx.QueryRowContext(r.Context(),
			`INSERT INTO orders (user_id, idempotency_key, request_hash)
			VALUES ($1, $2, $3)
			ON CONFLICT (idempotency_key) DO NOTHING
			RETURNING id`,
			input.UserID, idempotencyKey, requestHash,
		).Scan(&orderID)
		if errors.Is(err, sql.ErrNoRows) {
			var existingHash string
			if queryErr := tx.QueryRowContext(r.Context(),
				"SELECT id, request_hash FROM orders WHERE idempotency_key = $1",
				idempotencyKey,
			).Scan(&orderID, &existingHash); queryErr != nil {
				writeError(w, http.StatusInternalServerError, "unable to load idempotent order")
				return
			}
			if existingHash != requestHash {
				writeAPIError(w, http.StatusConflict, "IDEMPOTENCY_KEY_REUSED",
					"Idempotency-Key was already used for a different order", nil)
				return
			}
			if err := tx.Commit(); err != nil {
				writeError(w, http.StatusInternalServerError, "unable to finish idempotent order request")
				return
			}
			order, loadErr := h.loadOrder(r, orderID)
			if loadErr != nil {
				writeError(w, http.StatusInternalServerError, "unable to load existing order")
				return
			}
			writeJSON(w, http.StatusOK, order)
			return
		}
	}
	if err != nil {
		writeError(w, http.StatusInternalServerError, "unable to create order")
		return
	}

	rows, err := tx.QueryContext(r.Context(),
		"SELECT id, name, description, price, stock FROM products WHERE id = ANY($1) ORDER BY id FOR UPDATE",
		pq.Array(productIDs),
	)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "unable to lock product stock")
		return
	}
	lockedProducts := make(map[int64]Product, len(productIDs))
	for rows.Next() {
		var product Product
		if err := rows.Scan(&product.ID, &product.Name, &product.Description, &product.Price, &product.Stock); err != nil {
			rows.Close()
			writeError(w, http.StatusInternalServerError, "unable to read locked product stock")
			return
		}
		lockedProducts[product.ID] = product
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		writeError(w, http.StatusInternalServerError, "unable to read locked product stock")
		return
	}
	rows.Close()
	for _, productID := range productIDs {
		product, exists := lockedProducts[productID]
		if !exists {
			writeError(w, http.StatusBadRequest, fmt.Sprintf("product %d not found", productID))
			return
		}
		quantity := quantities[productID]
		if product.Stock < quantity {
			writeAPIError(w, http.StatusConflict, "INSUFFICIENT_STOCK",
				fmt.Sprintf("Insufficient stock for product %s", product.Name),
				map[string]any{
					"product_id": productID,
					"requested":  quantity,
					"available":  product.Stock,
				})
			return
		}
	}

	for _, productID := range productIDs {
		quantity := quantities[productID]
		var updatedID int64
		err := tx.QueryRowContext(r.Context(),
			"UPDATE products SET stock = stock - $1, updated_at = NOW() WHERE id = $2 AND stock >= $1 RETURNING id",
			quantity, productID,
		).Scan(&updatedID)
		if err != nil {
			writeError(w, http.StatusInternalServerError, "unable to reserve product stock")
			return
		}
		_, err = tx.ExecContext(r.Context(),
			"INSERT INTO order_items (order_id, product_id, quantity, unit_price) SELECT $1, id, $3, price FROM products WHERE id = $2",
			orderID, productID, quantity,
		)
		if err != nil {
			writeError(w, http.StatusInternalServerError, "unable to save order items")
			return
		}
	}
	if err := tx.Commit(); err != nil {
		writeError(w, http.StatusInternalServerError, "unable to commit order")
		return
	}
	order, err := h.loadOrder(r, orderID)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "order was created but could not be loaded")
		return
	}
	writeJSON(w, http.StatusCreated, order)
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

func (h *Handler) cancelOrder(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r)
	if !ok {
		return
	}
	tx, err := h.db.BeginTx(r.Context(), nil)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "unable to start cancellation transaction")
		return
	}
	defer tx.Rollback()

	var status string
	if err := tx.QueryRowContext(r.Context(), "SELECT status FROM orders WHERE id = $1 FOR UPDATE", id).Scan(&status); errors.Is(err, sql.ErrNoRows) {
		writeError(w, http.StatusNotFound, "order not found")
		return
	} else if err != nil {
		writeError(w, http.StatusInternalServerError, "unable to load order")
		return
	}
	if status == "CANCELLED" {
		if err := tx.Commit(); err != nil {
			writeError(w, http.StatusInternalServerError, "unable to finish cancellation")
			return
		}
		order, err := h.loadOrder(r, id)
		if err != nil {
			writeError(w, http.StatusInternalServerError, "unable to load order")
			return
		}
		writeJSON(w, http.StatusOK, order)
		return
	}
	if status != "COMPLETED" {
		writeAPIError(w, http.StatusConflict, "INVALID_ORDER_STATUS", "order cannot be cancelled in its current state", nil)
		return
	}

	rows, err := tx.QueryContext(r.Context(), "SELECT product_id, quantity FROM order_items WHERE order_id = $1 ORDER BY product_id", id)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "unable to load order items")
		return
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
			writeError(w, http.StatusInternalServerError, "unable to read order items")
			return
		}
		items = append(items, item)
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		writeError(w, http.StatusInternalServerError, "unable to read order items")
		return
	}
	rows.Close()

	for _, item := range items {
		if _, err := tx.ExecContext(r.Context(), "UPDATE products SET stock = stock + $1, updated_at = NOW() WHERE id = $2", item.quantity, item.productID); err != nil {
			writeError(w, http.StatusInternalServerError, "unable to restore product stock")
			return
		}
	}
	result, err := tx.ExecContext(r.Context(),
		"UPDATE orders SET status = 'CANCELLED', cancelled_at = NOW() WHERE id = $1 AND status = 'COMPLETED'",
		id,
	)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "unable to cancel order")
		return
	}
	updated, err := result.RowsAffected()
	if err != nil {
		writeError(w, http.StatusInternalServerError, "unable to confirm order cancellation")
		return
	}
	if updated != 1 {
		writeAPIError(w, http.StatusConflict, "INVALID_ORDER_STATUS", "order status changed before cancellation completed", nil)
		return
	}
	if err := tx.Commit(); err != nil {
		writeError(w, http.StatusInternalServerError, "unable to commit cancellation")
		return
	}
	order, err := h.loadOrder(r, id)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "order was cancelled but could not be loaded")
		return
	}
	writeJSON(w, http.StatusOK, order)
}

func (h *Handler) loadOrder(r *http.Request, id int64) (Order, error) {
	var order Order
	err := h.db.QueryRowContext(r.Context(),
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
	rows, err := h.db.QueryContext(r.Context(),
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

func validateProduct(product Product) error {
	if strings.TrimSpace(product.Name) == "" {
		return errors.New("name is required")
	}
	if len([]rune(product.Description)) > 500 {
		return errors.New("description must be 500 characters or fewer")
	}
	if product.Price <= 0 {
		return errors.New("price must be greater than zero")
	}
	if product.Stock < 0 {
		return errors.New("stock cannot be negative")
	}
	return nil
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

func pathID(w http.ResponseWriter, r *http.Request) (int64, bool) {
	id, err := strconv.ParseInt(r.PathValue("id"), 10, 64)
	if err != nil || id <= 0 {
		writeError(w, http.StatusBadRequest, "id must be a positive integer")
		return 0, false
	}
	return id, true
}

func decodeJSON(w http.ResponseWriter, r *http.Request, target any) bool {
	r.Body = http.MaxBytesReader(w, r.Body, 1<<20)
	decoder := json.NewDecoder(r.Body)
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(target); err != nil {
		writeError(w, http.StatusBadRequest, "invalid JSON request body")
		return false
	}
	if err := decoder.Decode(&struct{}{}); err != io.EOF {
		writeError(w, http.StatusBadRequest, "request body must contain a single JSON value")
		return false
	}
	return true
}

func writeJSON(w http.ResponseWriter, status int, value any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(value)
}

func writeError(w http.ResponseWriter, status int, message string) {
	code := "INTERNAL_ERROR"
	switch status {
	case http.StatusBadRequest:
		code = "BAD_REQUEST"
	case http.StatusNotFound:
		code = "NOT_FOUND"
	case http.StatusConflict:
		code = "CONFLICT"
	}
	writeAPIError(w, status, code, message, nil)
}

func writeAPIError(w http.ResponseWriter, status int, code, message string, details map[string]any) {
	writeJSON(w, status, APIErrorResponse{
		Success: false,
		Error: APIError{
			Code:    code,
			Message: message,
			Details: details,
		},
	})
}

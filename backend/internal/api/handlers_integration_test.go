package api

import (
	"bytes"
	"database/sql"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/lib/pq"
	"stockroom/backend/internal/database"
)

func TestPostgresOrderTransactionsAndConcurrency(t *testing.T) {
	dsn := os.Getenv("TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("set TEST_DATABASE_URL to run PostgreSQL integration tests")
	}

	db, err := sql.Open("postgres", dsn)
	if err != nil {
		t.Fatalf("open test database: %v", err)
	}
	defer db.Close()
	db.SetMaxOpenConns(10)
	if err := db.Ping(); err != nil {
		t.Fatalf("connect to test database: %v", err)
	}
	if err := database.Migrate(db); err != nil {
		t.Fatalf("migrate test database: %v", err)
	}

	suffix := time.Now().UnixNano()
	var userID int64
	if err := db.QueryRow("INSERT INTO users (name) VALUES ($1) RETURNING id", fmt.Sprintf("integration-%d", suffix)).Scan(&userID); err != nil {
		t.Fatalf("create test user: %v", err)
	}
	productIDs := []int64{}
	createProduct := func(name string, stock int) int64 {
		t.Helper()
		var id int64
		err := db.QueryRow(
			"INSERT INTO products (name, price, stock) VALUES ($1, 10, $2) RETURNING id",
			fmt.Sprintf("%s-%d", name, suffix), stock,
		).Scan(&id)
		if err != nil {
			t.Fatalf("create test product: %v", err)
		}
		productIDs = append(productIDs, id)
		return id
	}
	defer func() {
		_, _ = db.Exec("DELETE FROM order_items WHERE order_id IN (SELECT id FROM orders WHERE user_id = $1)", userID)
		_, _ = db.Exec("DELETE FROM orders WHERE user_id = $1", userID)
		_, _ = db.Exec("DELETE FROM products WHERE id = ANY($1)", pq.Array(productIDs))
		_, _ = db.Exec("DELETE FROM users WHERE id = $1", userID)
	}()

	handler := NewHandler(db)
	perform := func(method, path, key string, payload any) *httptest.ResponseRecorder {
		t.Helper()
		body, err := json.Marshal(payload)
		if err != nil {
			t.Fatalf("encode request: %v", err)
		}
		request := httptest.NewRequest(method, path, bytes.NewReader(body))
		request.Header.Set("Content-Type", "application/json")
		if key != "" {
			request.Header.Set("Idempotency-Key", key)
		}
		response := httptest.NewRecorder()
		handler.ServeHTTP(response, request)
		return response
	}
	readStock := func(productID int64) int {
		t.Helper()
		var stock int
		if err := db.QueryRow("SELECT stock FROM products WHERE id = $1", productID).Scan(&stock); err != nil {
			t.Fatalf("read product stock: %v", err)
		}
		return stock
	}
	createRequest := func(items ...OrderItemInput) CreateOrderInput {
		return CreateOrderInput{UserID: userID, Items: items}
	}

	t.Run("insufficient multi-product order rolls back all stock", func(t *testing.T) {
		first := createProduct("rollback-first", 9)
		second := createProduct("rollback-second", 1)
		response := perform(http.MethodPost, "/orders", "", createRequest(
			OrderItemInput{ProductID: first, Quantity: 2},
			OrderItemInput{ProductID: second, Quantity: 2},
		))
		if response.Code != http.StatusConflict {
			t.Fatalf("expected 409, got %d: %s", response.Code, response.Body)
		}
		var failure APIErrorResponse
		if err := json.Unmarshal(response.Body.Bytes(), &failure); err != nil {
			t.Fatalf("decode stock error: %v", err)
		}
		if failure.Success || failure.Error.Code != "INSUFFICIENT_STOCK" ||
			failure.Error.Details["product_id"] != float64(second) {
			t.Fatalf("unexpected stock error response: %#v", failure)
		}
		if readStock(first) != 9 || readStock(second) != 1 {
			t.Fatal("failed order changed product stock")
		}
		var orderCount int
		if err := db.QueryRow("SELECT COUNT(*) FROM orders WHERE user_id = $1", userID).Scan(&orderCount); err != nil {
			t.Fatalf("count test orders: %v", err)
		}
		if orderCount != 0 {
			t.Fatalf("failed order persisted: count=%d", orderCount)
		}
	})

	t.Run("invalid inputs and missing records are rejected", func(t *testing.T) {
		productID := createProduct("invalid-input", 4)
		for _, quantity := range []int{0, -1} {
			response := perform(http.MethodPost, "/orders", "", createRequest(
				OrderItemInput{ProductID: productID, Quantity: quantity},
			))
			if response.Code != http.StatusBadRequest {
				t.Fatalf("quantity %d: expected 400, got %d", quantity, response.Code)
			}
		}
		missingProduct := perform(http.MethodPost, "/orders", "", createRequest(
			OrderItemInput{ProductID: 9223372036854775807, Quantity: 1},
		))
		if missingProduct.Code != http.StatusBadRequest {
			t.Fatalf("missing product: expected 400, got %d", missingProduct.Code)
		}
		missingUser := perform(http.MethodPost, "/orders", "", CreateOrderInput{
			UserID: 9223372036854775807,
			Items:  []OrderItemInput{{ProductID: productID, Quantity: 1}},
		})
		if missingUser.Code != http.StatusBadRequest {
			t.Fatalf("missing user: expected 400, got %d", missingUser.Code)
		}
		missingOrder := perform(http.MethodPost, "/orders/9223372036854775807/cancel", "", nil)
		if missingOrder.Code != http.StatusNotFound {
			t.Fatalf("missing order cancellation: expected 404, got %d", missingOrder.Code)
		}
		if readStock(productID) != 4 {
			t.Fatal("invalid requests changed product stock")
		}
	})

	t.Run("product names are unique regardless of case or request concurrency", func(t *testing.T) {
		name := fmt.Sprintf("same-name-%d", suffix)
		first := perform(http.MethodPost, "/products", "", map[string]any{
			"name": name, "description": "A test product description.", "price": 10, "stock": 2,
		})
		if first.Code != http.StatusCreated {
			t.Fatalf("create first product: expected 201, got %d: %s", first.Code, first.Body)
		}
		var firstProduct Product
		if err := json.Unmarshal(first.Body.Bytes(), &firstProduct); err != nil {
			t.Fatalf("decode first product: %v", err)
		}
		if firstProduct.Description != "A test product description." {
			t.Fatalf("product description was not saved: %q", firstProduct.Description)
		}
		productIDs = append(productIDs, firstProduct.ID)

		duplicate := perform(http.MethodPost, "/products", "", map[string]any{
			"name": "  " + strings.ToUpper(name) + "  ", "price": 11, "stock": 3,
		})
		if duplicate.Code != http.StatusConflict {
			t.Fatalf("case-insensitive duplicate: expected 409, got %d: %s", duplicate.Code, duplicate.Body)
		}
		var duplicateError APIErrorResponse
		if err := json.Unmarshal(duplicate.Body.Bytes(), &duplicateError); err != nil {
			t.Fatalf("decode duplicate error: %v", err)
		}
		if duplicateError.Error.Code != "PRODUCT_NAME_EXISTS" {
			t.Fatalf("unexpected duplicate error code: %s", duplicateError.Error.Code)
		}

		concurrentName := fmt.Sprintf("concurrent-name-%d", suffix)
		type productResult struct {
			status  int
			product Product
			err     error
		}
		results := make(chan productResult, 2)
		var wait sync.WaitGroup
		for i := 0; i < 2; i++ {
			wait.Add(1)
			go func() {
				defer wait.Done()
				response := perform(http.MethodPost, "/products", "", map[string]any{
					"name": concurrentName, "price": 12, "stock": 1,
				})
				result := productResult{status: response.Code}
				if response.Code == http.StatusCreated {
					result.err = json.Unmarshal(response.Body.Bytes(), &result.product)
				}
				results <- result
			}()
		}
		wait.Wait()
		close(results)
		created, rejected := 0, 0
		for result := range results {
			if result.err != nil {
				t.Fatalf("decode concurrent product: %v", result.err)
			}
			if result.status == http.StatusCreated {
				created++
				productIDs = append(productIDs, result.product.ID)
			} else if result.status == http.StatusConflict {
				rejected++
			} else {
				t.Fatalf("unexpected concurrent product response: %d", result.status)
			}
		}
		if created != 1 || rejected != 1 {
			t.Fatalf("expected one create and one conflict, got created=%d rejected=%d", created, rejected)
		}
	})

	t.Run("idempotency key replays order without a second deduction", func(t *testing.T) {
		productID := createProduct("idempotent", 10)
		input := createRequest(OrderItemInput{ProductID: productID, Quantity: 2})
		first := perform(http.MethodPost, "/orders", fmt.Sprintf("integration-%d-order", suffix), input)
		if first.Code != http.StatusCreated {
			t.Fatalf("expected 201, got %d: %s", first.Code, first.Body)
		}
		var original Order
		if err := json.Unmarshal(first.Body.Bytes(), &original); err != nil {
			t.Fatalf("decode created order: %v", err)
		}
		updatedProduct := perform(http.MethodPut, fmt.Sprintf("/products/%d", productID), "", Product{
			Name: fmt.Sprintf("idempotent-%d", suffix), Price: 99, Stock: 8,
		})
		if updatedProduct.Code != http.StatusOK {
			t.Fatalf("update product price: %d %s", updatedProduct.Code, updatedProduct.Body)
		}
		replay := perform(http.MethodPost, "/orders", fmt.Sprintf("integration-%d-order", suffix), input)
		if replay.Code != http.StatusOK {
			t.Fatalf("expected replay 200, got %d: %s", replay.Code, replay.Body)
		}
		var repeated Order
		if err := json.Unmarshal(replay.Body.Bytes(), &repeated); err != nil {
			t.Fatalf("decode replayed order: %v", err)
		}
		if repeated.ID != original.ID || repeated.TotalAmount != 20 || readStock(productID) != 8 {
			t.Fatalf("idempotent replay changed order, price snapshot, or stock: original=%d replay=%d amount=%.2f stock=%d", original.ID, repeated.ID, repeated.TotalAmount, readStock(productID))
		}

		input.Items[0].Quantity = 3
		mismatch := perform(http.MethodPost, "/orders", fmt.Sprintf("integration-%d-order", suffix), input)
		if mismatch.Code != http.StatusConflict || readStock(productID) != 8 {
			t.Fatalf("reused key with changed payload was not rejected safely: status=%d stock=%d", mismatch.Code, readStock(productID))
		}
	})

	t.Run("concurrent retries with one idempotency key create one order", func(t *testing.T) {
		productID := createProduct("concurrent-idempotency", 10)
		input := createRequest(OrderItemInput{ProductID: productID, Quantity: 2})
		key := fmt.Sprintf("concurrent-idempotency-%d", suffix)
		type outcome struct {
			status int
			order  Order
			err    error
		}
		results := make(chan outcome, 2)
		var wait sync.WaitGroup
		for i := 0; i < 2; i++ {
			wait.Add(1)
			go func() {
				defer wait.Done()
				response := perform(http.MethodPost, "/orders", key, input)
				result := outcome{status: response.Code}
				if response.Code == http.StatusCreated || response.Code == http.StatusOK {
					result.err = json.Unmarshal(response.Body.Bytes(), &result.order)
				}
				results <- result
			}()
		}
		wait.Wait()
		close(results)
		var orderID int64
		created, replayed := 0, 0
		for result := range results {
			if result.err != nil {
				t.Fatalf("decode concurrent idempotent order: %v", result.err)
			}
			switch result.status {
			case http.StatusCreated:
				created++
			case http.StatusOK:
				replayed++
			default:
				t.Fatalf("unexpected idempotent response: %d", result.status)
			}
			if orderID != 0 && result.order.ID != orderID {
				t.Fatalf("idempotent requests returned different orders: %d and %d", orderID, result.order.ID)
			}
			orderID = result.order.ID
		}
		if created != 1 || replayed != 1 || readStock(productID) != 8 {
			t.Fatalf("expected one creation and one replay; created=%d replayed=%d stock=%d", created, replayed, readStock(productID))
		}
	})

	t.Run("concurrent orders cannot oversell", func(t *testing.T) {
		productID := createProduct("concurrent-order", 2)
		input := createRequest(OrderItemInput{ProductID: productID, Quantity: 1})
		statuses := make(chan int, 5)
		var wait sync.WaitGroup
		for i := 0; i < 5; i++ {
			wait.Add(1)
			go func(index int) {
				defer wait.Done()
				response := perform(http.MethodPost, "/orders", fmt.Sprintf("concurrent-%d-%d", suffix, index), input)
				statuses <- response.Code
			}(i)
		}
		wait.Wait()
		close(statuses)
		created, rejected := 0, 0
		for status := range statuses {
			if status == http.StatusCreated {
				created++
			} else if status == http.StatusConflict {
				rejected++
			} else {
				t.Fatalf("unexpected concurrent response status: %d", status)
			}
		}
		if created != 2 || rejected != 3 || readStock(productID) != 0 {
			t.Fatalf("expected two successful orders and stock 0; created=%d rejected=%d stock=%d", created, rejected, readStock(productID))
		}
	})

	t.Run("database failure while inserting an item rolls back stock and order", func(t *testing.T) {
		productID := createProduct("insert-failure", 6)
		functionName := fmt.Sprintf("fail_order_item_%d", suffix)
		triggerName := fmt.Sprintf("fail_order_item_trigger_%d", suffix)
		functionSQL := fmt.Sprintf(
			`CREATE FUNCTION %s() RETURNS trigger AS $$
			BEGIN
				IF NEW.product_id = %d THEN
					RAISE EXCEPTION 'test insert failure' USING ERRCODE = '23514';
				END IF;
				RETURN NEW;
			END;
			$$ LANGUAGE plpgsql`, functionName, productID,
		)
		if _, err := db.Exec(functionSQL); err != nil {
			t.Fatalf("create failure function: %v", err)
		}
		defer db.Exec(fmt.Sprintf("DROP FUNCTION IF EXISTS %s()", functionName))
		if _, err := db.Exec(fmt.Sprintf(
			"CREATE TRIGGER %s BEFORE INSERT ON order_items FOR EACH ROW EXECUTE FUNCTION %s()",
			triggerName, functionName,
		)); err != nil {
			t.Fatalf("create failure trigger: %v", err)
		}
		defer db.Exec(fmt.Sprintf("DROP TRIGGER IF EXISTS %s ON order_items", triggerName))

		key := fmt.Sprintf("insert-failure-%d", suffix)
		response := perform(http.MethodPost, "/orders", key, createRequest(
			OrderItemInput{ProductID: productID, Quantity: 2},
		))
		if response.Code != http.StatusInternalServerError {
			t.Fatalf("expected 500 from injected item insert failure, got %d: %s", response.Code, response.Body)
		}
		if readStock(productID) != 6 {
			t.Fatalf("failed item insert did not roll back stock: %d", readStock(productID))
		}
		var persisted int
		if err := db.QueryRow("SELECT COUNT(*) FROM orders WHERE idempotency_key = $1", key).Scan(&persisted); err != nil {
			t.Fatalf("check failed order rollback: %v", err)
		}
		if persisted != 0 {
			t.Fatalf("failed order persisted: count=%d", persisted)
		}
	})

	t.Run("concurrent cancellation restores stock only once", func(t *testing.T) {
		productID := createProduct("concurrent-cancel", 10)
		created := perform(http.MethodPost, "/orders", "", createRequest(
			OrderItemInput{ProductID: productID, Quantity: 3},
		))
		if created.Code != http.StatusCreated {
			t.Fatalf("create order: expected 201, got %d: %s", created.Code, created.Body)
		}
		var order Order
		if err := json.Unmarshal(created.Body.Bytes(), &order); err != nil {
			t.Fatalf("decode created order: %v", err)
		}
		if readStock(productID) != 7 {
			t.Fatalf("order did not reserve stock: got %d", readStock(productID))
		}

		statuses := make(chan int, 2)
		var wait sync.WaitGroup
		for i := 0; i < 2; i++ {
			wait.Add(1)
			go func() {
				defer wait.Done()
				response := perform(http.MethodPost, fmt.Sprintf("/orders/%d/cancel", order.ID), "", nil)
				statuses <- response.Code
			}()
		}
		wait.Wait()
		close(statuses)
		for status := range statuses {
			if status != http.StatusOK {
				t.Fatalf("concurrent cancellation returned %d", status)
			}
		}
		if stock := readStock(productID); stock != 10 {
			t.Fatalf("cancellation did not restore stock exactly once: got %d", stock)
		}
		var cancelledAt sql.NullTime
		if err := db.QueryRow("SELECT cancelled_at FROM orders WHERE id = $1", order.ID).Scan(&cancelledAt); err != nil {
			t.Fatalf("read cancellation timestamp: %v", err)
		}
		if !cancelledAt.Valid {
			t.Fatal("cancelled order has no cancellation timestamp")
		}
	})

	t.Run("restock and order remain consistent when concurrent", func(t *testing.T) {
		productID := createProduct("concurrent-restock", 5)
		orderInput := createRequest(OrderItemInput{ProductID: productID, Quantity: 4})
		statuses := make(chan int, 2)
		var wait sync.WaitGroup
		wait.Add(2)
		go func() {
			defer wait.Done()
			statuses <- perform(http.MethodPost, "/orders", "", orderInput).Code
		}()
		go func() {
			defer wait.Done()
			statuses <- perform(http.MethodPost, fmt.Sprintf("/products/%d/restock", productID), "", map[string]int{"quantity": 3}).Code
		}()
		wait.Wait()
		close(statuses)
		for status := range statuses {
			if status != http.StatusCreated && status != http.StatusOK {
				t.Fatalf("concurrent restock/order failed with status %d", status)
			}
		}
		if stock := readStock(productID); stock != 4 {
			t.Fatalf("concurrent restock/order produced incorrect stock: %d", stock)
		}
	})

	t.Run("restock adds units atomically", func(t *testing.T) {
		productID := createProduct("restock", 4)
		response := perform(http.MethodPost, fmt.Sprintf("/products/%d/restock", productID), "", map[string]int{"quantity": 3})
		if response.Code != http.StatusOK || readStock(productID) != 7 {
			t.Fatalf("restock failed: status=%d stock=%d body=%s", response.Code, readStock(productID), response.Body)
		}
		invalid := perform(http.MethodPost, fmt.Sprintf("/products/%d/restock", productID), "", map[string]int{"quantity": 0})
		if invalid.Code != http.StatusBadRequest || readStock(productID) != 7 {
			t.Fatalf("invalid restock changed stock: status=%d stock=%d", invalid.Code, readStock(productID))
		}
	})
}

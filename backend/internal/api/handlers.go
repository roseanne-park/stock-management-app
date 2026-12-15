package api

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strconv"
	"strings"
)

type userOperations interface {
	List(context.Context) ([]User, error)
}

type productOperations interface {
	List(context.Context) ([]Product, error)
	Get(context.Context, int64) (Product, error)
	Create(context.Context, Product) (Product, error)
	Update(context.Context, int64, Product) (Product, error)
	Restock(context.Context, int64, int) (Product, error)
}

type orderOperations interface {
	List(context.Context) ([]Order, error)
	Get(context.Context, int64) (Order, error)
	Create(context.Context, CreateOrderInput, string) (Order, int, error)
	Cancel(context.Context, int64) (Order, error)
}

type Handler struct {
	users    userOperations
	products productOperations
	orders   orderOperations
}

func NewHandler(db *sql.DB) http.Handler {
	return newHandler(NewUserService(db), NewProductService(db), NewOrderService(db))
}

func newHandler(users userOperations, products productOperations, orders orderOperations) http.Handler {
	handler := &Handler{users: users, products: products, orders: orders}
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
	users, err := h.users.List(r.Context())
	if err != nil {
		writeError(w, http.StatusInternalServerError, "unable to list users")
		return
	}
	writeJSON(w, http.StatusOK, users)
}

func (h *Handler) listProducts(w http.ResponseWriter, r *http.Request) {
	products, err := h.products.List(r.Context())
	if err != nil {
		writeError(w, http.StatusInternalServerError, "unable to list products")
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
	product, err := h.products.Create(r.Context(), input)
	if err != nil {
		writeServiceError(w, err, "unable to create product")
		return
	}
	writeJSON(w, http.StatusCreated, product)
}

func (h *Handler) getProduct(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r)
	if !ok {
		return
	}
	product, err := h.products.Get(r.Context(), id)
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
	product, err := h.products.Update(r.Context(), id, input)
	if err != nil {
		writeServiceError(w, err, "unable to update product")
		return
	}
	writeJSON(w, http.StatusOK, product)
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
	product, err := h.products.Restock(r.Context(), id, input.Quantity)
	if err != nil {
		writeServiceError(w, err, "unable to restock product")
		return
	}
	writeJSON(w, http.StatusOK, product)
}

func (h *Handler) listOrders(w http.ResponseWriter, r *http.Request) {
	orders, err := h.orders.List(r.Context())
	if err != nil {
		writeServiceError(w, err, "unable to list orders")
		return
	}
	writeJSON(w, http.StatusOK, orders)
}

func (h *Handler) getOrder(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r)
	if !ok {
		return
	}
	order, err := h.orders.Get(r.Context(), id)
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
	order, status, err := h.orders.Create(r.Context(), input, r.Header.Get("Idempotency-Key"))
	if err != nil {
		writeServiceError(w, err, "unable to create order")
		return
	}
	writeJSON(w, status, order)
}

func (h *Handler) cancelOrder(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r)
	if !ok {
		return
	}
	order, err := h.orders.Cancel(r.Context(), id)
	if err != nil {
		writeServiceError(w, err, "unable to cancel order")
		return
	}
	writeJSON(w, http.StatusOK, order)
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
	if decoder.Decode(&struct{}{}) != io.EOF {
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

func writeServiceError(w http.ResponseWriter, err error, fallback string) {
	var failure *serviceError
	if errors.As(err, &failure) {
		writeAPIError(w, failure.status, failure.code, failure.message, failure.details)
		return
	}
	writeError(w, http.StatusInternalServerError, fallback)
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

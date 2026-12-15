package api

import (
	"errors"
	"fmt"
	"time"
)

type User struct {
	ID   int64  `json:"id"`
	Name string `json:"name"`
}

type Product struct {
	ID          int64   `json:"id"`
	Name        string  `json:"name"`
	Description string  `json:"description"`
	Price       float64 `json:"price"`
	Stock       int     `json:"stock"`
}

type OrderItemInput struct {
	ProductID int64 `json:"product_id"`
	Quantity  int   `json:"quantity"`
}

type CreateOrderInput struct {
	UserID int64            `json:"user_id"`
	Items  []OrderItemInput `json:"items"`
}

type OrderItem struct {
	ProductID   int64   `json:"product_id"`
	ProductName string  `json:"product_name"`
	Quantity    int     `json:"quantity"`
	UnitPrice   float64 `json:"unit_price"`
}

type Order struct {
	ID          int64       `json:"id"`
	UserID      int64       `json:"user_id"`
	UserName    string      `json:"user_name"`
	Status      string      `json:"status"`
	TotalItems  int         `json:"total_items"`
	TotalAmount float64     `json:"total_amount"`
	CreatedAt   time.Time   `json:"created_at"`
	CancelledAt *time.Time  `json:"cancelled_at,omitempty"`
	Items       []OrderItem `json:"items"`
}

type APIError struct {
	Code    string         `json:"code"`
	Message string         `json:"message"`
	Details map[string]any `json:"details,omitempty"`
}

type APIErrorResponse struct {
	Success bool     `json:"success"`
	Error   APIError `json:"error"`
}

func aggregateItems(items []OrderItemInput) (map[int64]int, error) {
	if len(items) == 0 {
		return nil, errors.New("an order must contain at least one product")
	}
	quantities := make(map[int64]int, len(items))
	for _, item := range items {
		if item.ProductID <= 0 {
			return nil, errors.New("product_id must be a positive integer")
		}
		if item.Quantity <= 0 {
			return nil, errors.New("quantity must be a positive integer")
		}
		if item.Quantity > int(^uint(0)>>1)-quantities[item.ProductID] {
			return nil, fmt.Errorf("quantity for product %d is too large", item.ProductID)
		}
		quantities[item.ProductID] += item.Quantity
	}
	return quantities, nil
}

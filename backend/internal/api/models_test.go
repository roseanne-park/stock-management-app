package api

import (
	"strings"
	"testing"
)

func TestAggregateItemsCombinesDuplicateProducts(t *testing.T) {
	got, err := aggregateItems([]OrderItemInput{
		{ProductID: 8, Quantity: 2},
		{ProductID: 3, Quantity: 1},
		{ProductID: 8, Quantity: 4},
	})
	if err != nil {
		t.Fatalf("aggregateItems returned error: %v", err)
	}
	if got[8] != 6 || got[3] != 1 || len(got) != 2 {
		t.Fatalf("unexpected aggregated quantities: %#v", got)
	}
}

func TestAggregateItemsRejectsEmptyOrInvalidQuantities(t *testing.T) {
	tests := []struct {
		name  string
		items []OrderItemInput
	}{
		{name: "empty", items: nil},
		{name: "invalid product", items: []OrderItemInput{{ProductID: 0, Quantity: 1}}},
		{name: "invalid quantity", items: []OrderItemInput{{ProductID: 1, Quantity: 0}}},
	}
	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			if _, err := aggregateItems(test.items); err == nil {
				t.Fatal("expected validation error")
			}
		})
	}
}

func TestValidateProduct(t *testing.T) {
	if err := validateProduct(Product{Name: " Mug ", Price: 12, Stock: 0}); err != nil {
		t.Fatalf("valid product rejected: %v", err)
	}
	for _, product := range []Product{
		{Name: " ", Price: 1, Stock: 1},
		{Name: "Mug", Price: 0, Stock: 1},
		{Name: "Mug", Price: 1, Stock: -1},
	} {
		if err := validateProduct(product); err == nil {
			t.Fatalf("invalid product accepted: %#v", product)
		}
	}
	if err := validateProduct(Product{
		Name: "Mug", Description: strings.Repeat("a", 501), Price: 1, Stock: 1,
	}); err == nil {
		t.Fatal("description longer than 500 characters should be rejected")
	}
}

func TestOrderRequestHashIsIndependentOfInputOrder(t *testing.T) {
	first := orderRequestHash(4, []int64{2, 9}, map[int64]int{2: 3, 9: 1})
	second := orderRequestHash(4, []int64{9, 2}, map[int64]int{2: 3, 9: 1})
	differentUser := orderRequestHash(5, []int64{2, 9}, map[int64]int{2: 3, 9: 1})

	if first != second {
		t.Fatal("identical order payloads must have identical hashes")
	}
	if first == differentUser {
		t.Fatal("different order payloads must have different hashes")
	}
}

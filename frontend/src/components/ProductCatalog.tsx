import { useState } from "react";
import type { Basket, Product } from "../types";
import { formatCurrency } from "../utils/formatCurrency";

interface ProductCatalogProps {
  products: Product[];
  basket: Basket;
  submitting: boolean;
  onAddToOrder: (product: Product) => void;
  onRestock: (product: Product) => void;
}

export function ProductCatalog({
  products,
  basket,
  submitting,
  onAddToOrder,
  onRestock,
}: ProductCatalogProps) {
  const [searchQuery, setSearchQuery] = useState("");
  const query = searchQuery.trim().toLowerCase();
  const filteredProducts = products.filter((product) =>
    product.name.toLowerCase().includes(query) ||
    product.description.toLowerCase().includes(query),
  );

  return (
    <section className="panel catalog-panel">
      <div className="catalog-heading">
        <div>
          <div className="panel-title">
            <span className="panel-icon" aria-hidden="true">▦</span>
            <h2>Product catalog</h2>
            <span className="count-pill">{products.length}</span>
          </div>
          <p>Live inventory updates as orders are placed or cancelled.</p>
        </div>
        <label className="search-field">
          <span aria-hidden="true">⌕</span>
          <input
            type="search"
            aria-label="Search products"
            placeholder="Search products..."
            value={searchQuery}
            onChange={(event) => setSearchQuery(event.target.value)}
          />
        </label>
      </div>

      {filteredProducts.length === 0 ? (
        <div className="empty-panel">
          {products.length === 0 ? "No products yet. Add your first product." : "No matching products found."}
        </div>
      ) : (
        <div className="catalog-grid">
          {filteredProducts.map((product) => (
            <ProductCard
              key={product.id}
              product={product}
              quantity={basket[product.id] ?? 0}
              submitting={submitting}
              onAdd={() => onAddToOrder(product)}
              onRestock={() => onRestock(product)}
            />
          ))}
        </div>
      )}
    </section>
  );
}

interface ProductCardProps {
  product: Product;
  quantity: number;
  submitting: boolean;
  onAdd: () => void;
  onRestock: () => void;
}

function ProductCard({ product, quantity, submitting, onAdd, onRestock }: ProductCardProps) {
  const stockState = product.stock === 0
    ? "stock-out"
    : product.stock <= 5
      ? "stock-low"
      : "stock-available";

  return (
    <article className="catalog-product">
      <div className="product-card-top">
        <span className="item-code">ITEM-{String(product.id).padStart(3, "0")}</span>
        <span className={`stock-badge ${stockState}`}>
          {product.stock === 0 ? "Out of stock" : `Stock: ${product.stock}`}
        </span>
      </div>
      <div className="catalog-product-copy">
        <h3>{product.name}</h3>
        <p>{product.description || "No description provided."}</p>
      </div>
      <div className="catalog-product-bottom">
        <div className="product-price-row">
          <strong>{formatCurrency(product.price)}</strong>
          {quantity > 0 && <span>{quantity} in order</span>}
        </div>
        <div className="product-actions">
          <button
            className="button-add"
            type="button"
            onClick={onAdd}
            disabled={submitting || product.stock === 0 || quantity >= product.stock}
          >
            {product.stock === 0 ? "Unavailable" : "＋ Add to order"}
          </button>
          <button
            className="button-manage"
            type="button"
            onClick={onRestock}
            aria-label={`Restock ${product.name}`}
            title="Restock product"
          >
            <svg className="restock-icon" viewBox="0 0 28 28" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="m12 5 8 4v9l-8 4-8-4V9l8-4Z" />
              <path d="m4 9 8 4 8-4M12 13v9" />
              <circle cx="21" cy="7" r="5" fill="#4f46e5" stroke="white" strokeWidth="1.5" />
              <path d="M21 4.5v5M18.5 7h5" stroke="white" strokeWidth="1.7" />
            </svg>
            <span>Restock</span>
          </button>
        </div>
      </div>
    </article>
  );
}

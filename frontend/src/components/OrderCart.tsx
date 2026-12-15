import type { Basket, Product } from "../types";
import { formatCurrency } from "../utils/formatCurrency";

interface OrderCartProps {
  products: Product[];
  basket: Basket;
  customerName: string;
  submitting: boolean;
  onClear: () => void;
  onQuantityChange: (product: Product, value: string) => void;
  onAdd: (product: Product) => void;
  onRemove: (productId: number) => void;
  onSubmit: () => void;
}

export function OrderCart({
  products,
  basket,
  customerName,
  submitting,
  onClear,
  onQuantityChange,
  onAdd,
  onRemove,
  onSubmit,
}: OrderCartProps) {
  const cartProducts = products.filter((product) => basket[product.id] > 0);
  const totalItems = cartProducts.reduce((sum, product) => sum + basket[product.id], 0);
  const totalAmount = cartProducts.reduce(
    (sum, product) => sum + product.price * basket[product.id],
    0,
  );
  const hasInsufficientStock = cartProducts.some(
    (product) => basket[product.id] > product.stock,
  );

  return (
    <aside className="panel cart-panel">
      <div className="cart-heading">
        <h2><span className="panel-icon" aria-hidden="true">🛒</span> New order</h2>
        {cartProducts.length > 0 && (
          <button className="clear-cart" type="button" onClick={onClear} disabled={submitting}>
            Clear all
          </button>
        )}
      </div>
      <div className="ordering-customer">
        <span>Ordering as</span>
        <strong>{customerName || "No customer selected"}</strong>
      </div>
      {cartProducts.length === 0 ? (
        <div className="cart-empty">Select products from the catalog to build an order.</div>
      ) : (
        <div className="cart-items">
          {cartProducts.map((product) => (
            <CartItem
              key={product.id}
              product={product}
              quantity={basket[product.id]}
              submitting={submitting}
              onQuantityChange={(value) => onQuantityChange(product, value)}
              onAdd={() => onAdd(product)}
              onRemove={() => onRemove(product.id)}
            />
          ))}
        </div>
      )}
      <div className="cart-summary">
        <div><span>Total items</span><strong>{totalItems} pcs</strong></div>
        <div className="cart-total"><span>Total amount</span><strong>{formatCurrency(totalAmount)}</strong></div>
        <button
          className="button-checkout"
          type="button"
          onClick={onSubmit}
          disabled={submitting || cartProducts.length === 0 || !customerName || hasInsufficientStock}
        >
          {submitting ? "Processing order..." : "Place order"}
          <span aria-hidden="true">→</span>
        </button>
      </div>
    </aside>
  );
}

interface CartItemProps {
  product: Product;
  quantity: number;
  submitting: boolean;
  onQuantityChange: (value: string) => void;
  onAdd: () => void;
  onRemove: () => void;
}

function CartItem({
  product,
  quantity,
  submitting,
  onQuantityChange,
  onAdd,
  onRemove,
}: CartItemProps) {
  return (
    <div className="cart-item">
      <div className="cart-item-top">
        <div className="cart-item-copy">
          <strong>{product.name}</strong>
          <span>{formatCurrency(product.price)} each · {product.stock} available</span>
        </div>
        <button
          className="remove-item"
          type="button"
          aria-label={`Remove ${product.name}`}
          onClick={onRemove}
          disabled={submitting}
        >
          ×
        </button>
      </div>
      <div className="cart-item-bottom">
        <div className="quantity-control">
          <button
            type="button"
            aria-label={`Decrease ${product.name} quantity`}
            onClick={() => onQuantityChange(String(quantity - 1))}
            disabled={submitting || quantity <= 1}
          >
            −
          </button>
          <input
            type="number"
            aria-label={`Quantity of ${product.name}`}
            min="1"
            max={product.stock}
            value={quantity}
            onChange={(event) => onQuantityChange(event.target.value)}
            disabled={submitting}
          />
          <button
            type="button"
            aria-label={`Increase ${product.name} quantity`}
            onClick={onAdd}
            disabled={submitting || quantity >= product.stock}
          >
            +
          </button>
        </div>
        <strong>{formatCurrency(product.price * quantity)}</strong>
      </div>
      {quantity > product.stock && (
        <p className="stock-warning">Exceeds available stock ({product.stock}).</p>
      )}
    </div>
  );
}

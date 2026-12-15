import { Fragment, useCallback, useEffect, useRef, useState } from "react";
import { api } from "./api";
import type { Order, Product, User } from "./types";

type Basket = Record<number, number>;
type ProductModalMode = "create" | "restock";

export function formatCurrency(amount: number): string {
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
  }).format(amount);
}

function createIdempotencyKey(): string {
  if (globalThis.crypto.randomUUID) return globalThis.crypto.randomUUID();
  const bytes = globalThis.crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export default function App() {
  const [users, setUsers] = useState<User[]>([]);
  const [products, setProducts] = useState<Product[]>([]);
  const [orders, setOrders] = useState<Order[]>([]);
  const [activeUser, setActiveUser] = useState("");
  const [basket, setBasket] = useState<Basket>({});
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [productBusy, setProductBusy] = useState(false);
  const [cancelling, setCancelling] = useState<number | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [searchQuery, setSearchQuery] = useState("");
  const [productModalOpen, setProductModalOpen] = useState(false);
  const [productModalMode, setProductModalMode] = useState<ProductModalMode>("create");
  const [selectedProduct, setSelectedProduct] = useState<Product | null>(null);
  const [productForm, setProductForm] = useState({ name: "", description: "", price: "", stock: "" });
  const [restockQuantity, setRestockQuantity] = useState("");
  const [modalError, setModalError] = useState("");
  const [expandedOrder, setExpandedOrder] = useState<number | null>(null);
  const orderIdempotencyKey = useRef<string | null>(null);
  const feedbackRef = useRef<HTMLDivElement>(null);
  const pageRef = useRef<HTMLElement>(null);

  const refresh = useCallback(async () => {
    const [nextUsers, nextProducts, nextOrders] = await Promise.all([
      api.users(),
      api.products(),
      api.orders(),
    ]);
    setUsers(nextUsers);
    setProducts(nextProducts);
    setOrders(nextOrders);
    setActiveUser((current) => current || String(nextUsers[0]?.id ?? ""));
  }, []);

  useEffect(() => {
    refresh()
      .catch((cause: unknown) =>
        setError(cause instanceof Error ? cause.message : "Unable to load data."),
      )
      .finally(() => setLoading(false));
  }, [refresh]);

  useEffect(() => {
    if (!error && !notice) return;
    const timeout = window.setTimeout(() => {
      setError("");
      setNotice("");
    }, 1000);
    return () => window.clearTimeout(timeout);
  }, [error, notice]);

  useEffect(() => {
    const page = pageRef.current;
    if (!error && !notice) {
      page?.removeAttribute("inert");
      return;
    }

    const previouslyFocused = document.activeElement;
    page?.setAttribute("inert", "");
    feedbackRef.current?.focus();
    return () => {
      page?.removeAttribute("inert");
      if (previouslyFocused instanceof HTMLElement && previouslyFocused.isConnected) {
        previouslyFocused.focus();
      }
    };
  }, [error, notice]);

  const updateQuantity = (product: Product, value: string) => {
    orderIdempotencyKey.current = null;
    const quantity = Math.max(0, Math.min(Number(value) || 0, product.stock));
    setBasket((current) => {
      const next = { ...current };
      if (quantity === 0) delete next[product.id];
      else next[product.id] = quantity;
      return next;
    });
  };

  const addToBasket = (product: Product) => {
    const quantity = basket[product.id] ?? 0;
    if (quantity >= product.stock) {
      setError(`Only ${product.stock} ${product.name} available in stock.`);
      return;
    }
    orderIdempotencyKey.current = null;
    setBasket((current) => ({ ...current, [product.id]: quantity + 1 }));
  };

  const removeFromBasket = (productId: number) => {
    orderIdempotencyKey.current = null;
    setBasket((current) => {
      const next = { ...current };
      delete next[productId];
      return next;
    });
  };

  const openCreateProduct = () => {
    setProductModalMode("create");
    setSelectedProduct(null);
    setProductForm({ name: "", description: "", price: "", stock: "" });
    setRestockQuantity("");
    setModalError("");
    setProductModalOpen(true);
  };

  const openRestockProduct = (product: Product) => {
    setProductModalMode("restock");
    setSelectedProduct(product);
    setRestockQuantity("");
    setModalError("");
    setProductModalOpen(true);
  };

  const placeOrder = async () => {
    const items = Object.entries(basket).map(([product_id, quantity]) => ({
      product_id: Number(product_id),
      quantity,
    }));
    if (!activeUser || items.length === 0) return;

    setSubmitting(true);
    setError("");
    setNotice("");
    try {
      orderIdempotencyKey.current ??= createIdempotencyKey();
      await api.createOrder(Number(activeUser), items, orderIdempotencyKey.current);
      orderIdempotencyKey.current = null;
      setBasket({});
      await refresh();
      setNotice("Order placed successfully. Stock has been updated.");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to place order.");
    } finally {
      setSubmitting(false);
    }
  };

  const saveProduct = async (event: React.FormEvent) => {
    event.preventDefault();
    if (productModalMode === "restock") {
      const quantity = Number(restockQuantity);
      if (!Number.isInteger(quantity) || quantity <= 0) {
        setModalError("Enter a positive whole-number quantity to add.");
        return;
      }

      setProductBusy(true);
      setModalError("");
      try {
        if (!selectedProduct) throw new Error("Select a product to restock.");
        await api.restockProduct(selectedProduct.id, quantity);
        setProductModalOpen(false);
        setRestockQuantity("");
        setNotice("Product restocked.");
        try {
          await refresh();
        } catch (cause) {
          setError(cause instanceof Error
            ? `Product restocked, but inventory could not be refreshed: ${cause.message}`
            : "Product restocked, but inventory could not be refreshed.");
        }
      } catch (cause) {
        setModalError(cause instanceof Error ? cause.message : "Unable to restock product.");
      } finally {
        setProductBusy(false);
      }
      return;
    }

    const price = Number(productForm.price);
    const stock = Number(productForm.stock);
    if (!productForm.name.trim() || !productForm.stock.trim() || !Number.isFinite(price) || price <= 0 ||
      !Number.isFinite(stock) || !Number.isInteger(stock) || stock < 0) {
      setModalError("Enter a product name, a price above zero, and a non-negative whole-number stock.");
      return;
    }
    const normalizedName = productForm.name.trim().toLowerCase();
    if (products.some((product) => product.name.trim().toLowerCase() === normalizedName)) {
      setModalError("A product with this name already exists.");
      return;
    }

    setProductBusy(true);
    setModalError("");
    try {
      const product = {
        name: productForm.name.trim(),
        description: productForm.description.trim(),
        price,
        stock,
      };
      await api.createProduct(product);
      setProductModalOpen(false);
      setProductForm({ name: "", description: "", price: "", stock: "" });
      setNotice("Product created.");
      try {
        await refresh();
      } catch (cause) {
        setError(cause instanceof Error
          ? `Product created, but the catalog could not be refreshed: ${cause.message}`
          : "Product created, but the catalog could not be refreshed.");
      }
    } catch (cause) {
      setModalError(cause instanceof Error ? cause.message : "Unable to save product.");
    } finally {
      setProductBusy(false);
    }
  };

  const cancelOrder = async (order: Order) => {
    setCancelling(order.id);
    setError("");
    setNotice("");
    try {
      await api.cancelOrder(order.id);
      await refresh();
      setNotice(`Order #${order.id} cancelled and stock restored.`);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to cancel order.");
    } finally {
      setCancelling(null);
    }
  };

  const filteredProducts = products.filter((product) => {
    const query = searchQuery.trim().toLowerCase();
    return product.name.toLowerCase().includes(query) ||
      product.description.toLowerCase().includes(query);
  });
  const cartProducts = products.filter((product) => basket[product.id] > 0);
  const totalCartItems = cartProducts.reduce((sum, product) => sum + basket[product.id], 0);
  const totalCartAmount = cartProducts.reduce(
    (sum, product) => sum + product.price * basket[product.id],
    0,
  );
  const hasInsufficientStock = cartProducts.some(
    (product) => basket[product.id] > product.stock,
  );

  if (loading) return <main className="loading">Loading stockroom…</main>;

  return (
    <>
      <main
        ref={pageRef}
        className="page-shell"
        aria-hidden={Boolean(error || notice)}
      >
        <header className="app-header">
          <div className="header-inner">
            <a className="app-brand" href="#" aria-label="Toko JPT home">
              <span className="app-brand-mark" aria-hidden="true">TJ</span>
              <span className="app-brand-copy">
                <strong>Toko JPT Order &amp; Stock Manager</strong>
                <small>Transactional inventory &amp; order fulfillment</small>
              </span>
              <span className="integrity-tag"><span aria-hidden="true">✓</span> ACID &amp; Idempotent</span>
            </a>
            <div className="header-actions">
              <label className="customer-picker">
                <span>Customer</span>
                <select
                  aria-label="Active user"
                  value={activeUser}
                  disabled={submitting}
                  onChange={(event) => {
                    orderIdempotencyKey.current = null;
                    setActiveUser(event.target.value);
                  }}
                >
                  {users.map((user) => (
                    <option key={user.id} value={user.id}>{user.name}</option>
                  ))}
                </select>
              </label>
              <button className="button-primary" type="button" onClick={openCreateProduct}>
                <span aria-hidden="true">＋</span> Add product
              </button>
            </div>
          </div>
        </header>

        <div className="app-content">
          <div className="shop-grid">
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
                  {filteredProducts.map((product) => {
                    const quantity = basket[product.id] ?? 0;
                    const stockState = product.stock === 0
                      ? "stock-out"
                      : product.stock <= 5
                        ? "stock-low"
                        : "stock-available";
                    return (
                      <article className="catalog-product" key={product.id}>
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
                              onClick={() => addToBasket(product)}
                              disabled={product.stock === 0 || quantity >= product.stock || submitting}
                            >
                              {product.stock === 0 ? "Unavailable" : "＋ Add to order"}
                            </button>
                            <button
                              className="button-manage"
                              type="button"
                              onClick={() => openRestockProduct(product)}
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
                  })}
                </div>
              )}
            </section>

            <aside className="panel cart-panel">
              <div className="cart-heading">
                <h2><span className="panel-icon" aria-hidden="true">🛒</span> New order</h2>
                {cartProducts.length > 0 && (
                  <button
                    className="clear-cart"
                    type="button"
                    onClick={() => {
                      orderIdempotencyKey.current = null;
                      setBasket({});
                    }}
                    disabled={submitting}
                  >
                    Clear all
                  </button>
                )}
              </div>
              <div className="ordering-customer">
                <span>Ordering as</span>
                <strong>{users.find((user) => String(user.id) === activeUser)?.name ?? "No customer selected"}</strong>
              </div>
              {cartProducts.length === 0 ? (
                <div className="cart-empty">Select products from the catalog to build an order.</div>
              ) : (
                <div className="cart-items">
                  {cartProducts.map((product) => (
                    <div className="cart-item" key={product.id}>
                      <div className="cart-item-top">
                        <div className="cart-item-copy">
                          <strong>{product.name}</strong>
                          <span>{formatCurrency(product.price)} each · {product.stock} available</span>
                        </div>
                        <button
                          className="remove-item"
                          type="button"
                          aria-label={`Remove ${product.name}`}
                          onClick={() => removeFromBasket(product.id)}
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
                            onClick={() => updateQuantity(product, String(basket[product.id] - 1))}
                            disabled={submitting || basket[product.id] <= 1}
                          >
                            −
                          </button>
                          <input
                            type="number"
                            aria-label={`Quantity of ${product.name}`}
                            min="1"
                            max={product.stock}
                            value={basket[product.id]}
                            onChange={(event) => updateQuantity(product, event.target.value)}
                            disabled={submitting}
                          />
                          <button
                            type="button"
                            aria-label={`Increase ${product.name} quantity`}
                            onClick={() => addToBasket(product)}
                            disabled={submitting || basket[product.id] >= product.stock}
                          >
                            +
                          </button>
                        </div>
                        <strong>{formatCurrency(product.price * basket[product.id])}</strong>
                      </div>
                      {basket[product.id] > product.stock && (
                        <p className="stock-warning">Exceeds available stock ({product.stock}).</p>
                      )}
                    </div>
                  ))}
                </div>
              )}
              <div className="cart-summary">
                <div><span>Total items</span><strong>{totalCartItems} pcs</strong></div>
                <div className="cart-total"><span>Total amount</span><strong>{formatCurrency(totalCartAmount)}</strong></div>
                <button
                  className="button-checkout"
                  type="button"
                  onClick={() => void placeOrder()}
                  disabled={submitting || cartProducts.length === 0 || !activeUser || hasInsufficientStock}
                >
                  {submitting ? "Processing order..." : "Place order"}
                  <span aria-hidden="true">→</span>
                </button>
              </div>
            </aside>
          </div>

          <section className="panel orders-panel">
            <div className="orders-heading">
              <div>
                <div className="panel-title">
                  <span className="panel-icon" aria-hidden="true">▤</span>
                  <h2>Order history</h2>
                </div>
                <p>Review order details or cancel an order to restore its stock.</p>
              </div>
              <span className="orders-count">Total orders: {orders.length}</span>
            </div>
            {orders.length === 0 ? (
              <div className="empty-panel">No orders yet. Add products to an order above to get started.</div>
            ) : (
              <div className="orders-table-wrap">
                <table className="orders-table">
                  <thead>
                    <tr>
                      <th>Order ID</th>
                      <th>Customer</th>
                      <th>Items</th>
                      <th>Total amount</th>
                      <th>Status</th>
                      <th>Created</th>
                      <th>Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {orders.map((order) => (
                      <Fragment key={order.id}>
                        <tr>
                          <td className="order-number">#{order.id}</td>
                          <td>{order.user_name}</td>
                          <td>{order.total_items} pcs</td>
                          <td className="order-amount">{formatCurrency(order.total_amount)}</td>
                          <td><span className={`order-status ${order.status === "COMPLETED" ? "order-completed" : "order-cancelled"}`}>{order.status}</span></td>
                          <td className="order-date">{new Date(order.created_at).toLocaleString("id-ID")}</td>
                          <td>
                            <div className="order-actions">
                              <button
                                className="button-details"
                                type="button"
                                aria-expanded={expandedOrder === order.id}
                                onClick={() => setExpandedOrder(expandedOrder === order.id ? null : order.id)}
                              >
                                {expandedOrder === order.id ? "Hide" : "Details"}
                              </button>
                              {order.status === "COMPLETED" && (
                                <button
                                  className="button-cancel"
                                  type="button"
                                  onClick={() => void cancelOrder(order)}
                                  disabled={cancelling !== null}
                                >
                                  {cancelling === order.id ? "Cancelling..." : "Cancel"}
                                </button>
                              )}
                            </div>
                          </td>
                        </tr>
                        {expandedOrder === order.id && (
                          <tr className="order-details-row">
                            <td colSpan={7}>
                              <div className="order-details">
                                <strong>Order #{order.id} items</strong>
                                {order.items.map((item) => (
                                  <div className="order-detail-item" key={item.product_id}>
                                    <span>{item.product_name} · {item.quantity} × {formatCurrency(item.unit_price)}</span>
                                    <strong>{formatCurrency(item.quantity * item.unit_price)}</strong>
                                  </div>
                                ))}
                              </div>
                            </td>
                          </tr>
                        )}
                      </Fragment>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
          <footer className="app-footer">TOKOJPT ORDER &amp; STOCK MANAGER <span>TRANSACTIONAL INVENTORY</span></footer>
        </div>
      </main>

      {productModalOpen && (
        <div className="product-modal-backdrop">
          <section className="product-modal" role="dialog" aria-modal="true" aria-labelledby="product-modal-title">
            <header className="product-modal-header">
              <div>
                <span className="modal-eyebrow">{productModalMode === "create" ? "INVENTORY" : "STOCK MANAGEMENT"}</span>
                <h2 id="product-modal-title">{productModalMode === "create" ? "Add a product" : "Restock product"}</h2>
              </div>
              <button
                type="button"
                className="modal-close"
                aria-label="Close product form"
                onClick={() => setProductModalOpen(false)}
                disabled={productBusy}
              >
                ×
              </button>
            </header>
            {modalError && <p className="modal-error" role="alert">{modalError}</p>}
            <form className="product-dialog-form" onSubmit={(event) => void saveProduct(event)}>
              {productModalMode === "create" ? (
                <>
                  <label>
                    Product name
                    <input
                      value={productForm.name}
                      onChange={(event) => setProductForm((current) => ({ ...current, name: event.target.value }))}
                      placeholder="e.g. Studio mug"
                      required
                    />
                  </label>
                  <label>
                    Description
                    <textarea
                      value={productForm.description}
                      onChange={(event) => setProductForm((current) => ({ ...current, description: event.target.value }))}
                      placeholder="Describe this product..."
                      maxLength={500}
                      rows={3}
                    />
                  </label>
                  <div className="modal-form-row">
                    <label>
                      Price (USD)
                      <input
                        type="number"
                        min="0.01"
                        step="0.01"
                        value={productForm.price}
                        onChange={(event) => setProductForm((current) => ({ ...current, price: event.target.value }))}
                        placeholder="0.00"
                        required
                      />
                    </label>
                    <label>
                      Starting stock
                      <input
                        type="number"
                        min="0"
                        step="1"
                        value={productForm.stock}
                        onChange={(event) => setProductForm((current) => ({ ...current, stock: event.target.value }))}
                        placeholder="0"
                        required
                      />
                    </label>
                  </div>
                </>
              ) : (
                <>
                  <p className="restock-product-name">{selectedProduct?.name}</p>
                  <label>
                    Quantity to add
                    <input
                      type="number"
                      min="1"
                      step="1"
                      value={restockQuantity}
                      onChange={(event) => setRestockQuantity(event.target.value)}
                      placeholder="e.g. 10"
                      required
                    />
                  </label>
                </>
              )}
              <div className="modal-actions">
                <button
                  className="button-secondary"
                  type="button"
                  onClick={() => setProductModalOpen(false)}
                  disabled={productBusy}
                >
                  Cancel
                </button>
                <button className="button-primary" type="submit" disabled={productBusy}>
                  {productBusy
                    ? "Saving..."
                    : productModalMode === "create"
                      ? "Create product"
                      : "Add stock"}
                </button>
              </div>
            </form>
          </section>
        </div>
      )}

      {(error || notice) && (
        <div className="feedback-backdrop">
          <div
            ref={feedbackRef}
            className={`feedback feedback-centered ${error ? "feedback-error" : "feedback-success"}`}
            role={error ? "alertdialog" : "dialog"}
            aria-modal="true"
            aria-labelledby="feedback-title"
            aria-describedby="feedback-description"
            tabIndex={-1}
          >
            <span className="feedback-icon" aria-hidden="true">{error ? "!" : "✓"}</span>
            <div className="feedback-message">
              <strong id="feedback-title">{error ? "Ada kendala" : "Success"}</strong>
              <p id="feedback-description">{error || notice}</p>
            </div>
          </div>
        </div>
      )}
    </>
  );
}

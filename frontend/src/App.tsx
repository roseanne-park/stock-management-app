import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "./api";
import type { Order, Product, User } from "./types";

type Basket = Record<number, number>;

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
  const [productName, setProductName] = useState("");
  const [productPrice, setProductPrice] = useState("");
  const [productStock, setProductStock] = useState("");
  const [restockId, setRestockId] = useState("");
  const [restockQuantity, setRestockQuantity] = useState("");
  const [expandedOrder, setExpandedOrder] = useState<number | null>(null);
  const orderIdempotencyKey = useRef<string | null>(null);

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

  const placeOrder = async (event: React.FormEvent) => {
    event.preventDefault();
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
    if (restockId) {
      const quantity = Number(restockQuantity);
      if (!Number.isInteger(quantity) || quantity <= 0) {
        setError("Enter a positive whole-number quantity to add.");
        return;
      }

      setProductBusy(true);
      setError("");
      setNotice("");
      try {
        await api.restockProduct(Number(restockId), quantity);
        setRestockId("");
        setRestockQuantity("");
        await refresh();
        setNotice("Product restocked.");
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : "Unable to restock product.");
      } finally {
        setProductBusy(false);
      }
      return;
    }

    const price = Number(productPrice);
    if (!productName.trim() || !productStock.trim() || !Number.isFinite(price) || price <= 0 ||
      !Number.isFinite(Number(productStock)) ||
      !Number.isInteger(Number(productStock)) || Number(productStock) < 0) {
      setError("Enter a product name, a price above zero, and a non-negative whole-number stock.");
      return;
    }
    const normalizedName = productName.trim().toLowerCase();
    if (products.some((product) => product.name.trim().toLowerCase() === normalizedName)) {
      setError("A product with this name already exists.");
      return;
    }

    setProductBusy(true);
    setError("");
    setNotice("");
    try {
      const product = { name: productName.trim(), price, stock: Number(productStock) };
      await api.createProduct(product);
      setProductName("");
      setProductPrice("");
      await refresh();
      setNotice("Product created.");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to save product.");
    } finally {
      setProductBusy(false);
    }
  };

  const beginRestock = (product: Product) => {
    setRestockId(String(product.id));
    setRestockQuantity("");
    document.getElementById("product-form")?.scrollIntoView({ behavior: "smooth" });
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

  if (loading) return <main className="loading">Loading stockroom…</main>;

  return (
    <main className="page-shell">
      <header className="topbar">
        <a className="brand" href="#" aria-label="Stockroom home">
          <span className="brand-mark">S</span>
          <span>stockroom<span className="brand-dot">.</span></span>
        </a>
        <span className="topbar-label">ORDER & INVENTORY MANAGEMENT</span>
        <label className="user-picker">
          <span>Placing orders as</span>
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
      </header>

      <section className="intro">
        <div>
          <p className="eyebrow">OVERVIEW <span> / </span> WORKSPACE</p>
          <h1>Good things,<br /><span>in stock.</span></h1>
          <p className="intro-copy">A clear view of your products, orders, and everything moving through your stockroom.</p>
        </div>
        <div className="intro-art" aria-hidden="true">
          <div className="art-sun" />
          <div className="art-box art-box-back" />
          <div className="art-box art-box-front"><span>IN<br />STOCK</span></div>
          <div className="art-leaf leaf-one" /><div className="art-leaf leaf-two" />
        </div>
      </section>

      {(error || notice) && (
        <div
          className={`feedback feedback-centered ${error ? "feedback-error" : "feedback-success"}`}
          role={error ? "alert" : "status"}
          aria-atomic="true"
        >
          <span className="feedback-icon" aria-hidden="true">{error ? "!" : "✓"}</span>
          <div className="feedback-message">
            <strong>{error ? "Ada kendala" : "Berhasil"}</strong>
            <p>{error || notice}</p>
          </div>
          <button type="button" aria-label="Dismiss message" onClick={() => { setError(""); setNotice(""); }}>×</button>
        </div>
      )}

      <section className="workspace-grid">
        <div className="primary-column">
          <div className="section-heading">
            <div><p className="eyebrow">YOUR INVENTORY</p><h2>Product catalog</h2></div>
            <span className="count-pill">{products.length} PRODUCTS</span>
          </div>
          <form onSubmit={placeOrder}>
            <div className="product-list">
              {products.map((product, index) => (
                <article className="product-card" key={product.id}>
                  <div className={`product-icon product-icon-${index % 4}`} aria-hidden="true">
                    {["✳", "◒", "▧", "✦"][index % 4]}
                  </div>
                  <div className="product-info">
                    <h3>{product.name}</h3>
                    <span>{formatCurrency(product.price)}</span>
                  </div>
                  <div className="stock-status">
                    <span className={`stock-dot ${product.stock === 0 ? "out" : product.stock < 5 ? "low" : ""}`} />
                    {product.stock} in stock
                  </div>
                  <label className="quantity-input">
                    <span className="sr-only">Quantity of {product.name}</span>
                    <input
                      type="number"
                      aria-label={`Quantity of ${product.name}`}
                      min="0"
                      step="1"
                      max={product.stock}
                      value={basket[product.id] ?? ""}
                      onChange={(event) => updateQuantity(product, event.target.value)}
                      placeholder="0"
                      disabled={product.stock === 0 || submitting}
                    />
                    <span>QTY</span>
                  </label>
                  <button className="restock-link" type="button" onClick={() => beginRestock(product)}>Restock</button>
                </article>
              ))}
              {products.length === 0 && <p className="empty-state">No products yet. Add your first product below.</p>}
            </div>
            <div className="order-bar">
              <span>{Object.values(basket).reduce((sum, quantity) => sum + quantity, 0)} items selected</span>
              <button className="button button-dark" type="submit" disabled={submitting || Object.keys(basket).length === 0 || !activeUser}>
                {submitting ? "Placing order…" : "Place order"} <span aria-hidden="true">↗</span>
              </button>
            </div>
          </form>

          <section className="orders-section">
            <div className="section-heading">
              <div><p className="eyebrow">RECENT ACTIVITY</p><h2>Order history</h2></div>
              <span className="count-pill">{orders.length} ORDERS</span>
            </div>
            <div className="orders-list">
              {orders.map((order) => (
                <article className="order-card" key={order.id}>
                  <div className="order-main">
                    <div className="order-id"><span className="order-icon">↗</span><div><h3>Order #{order.id}</h3><span>{new Date(order.created_at).toLocaleString()}</span></div></div>
                    <div className="order-customer"><span className="eyebrow">CUSTOMER</span><strong>{order.user_name}</strong></div>
                    <div className="order-total"><span className="eyebrow">TOTAL</span><strong>{order.total_items} items · {formatCurrency(order.total_amount)}</strong></div>
                    <span className={`status-pill ${order.status === "CANCELLED" ? "status-cancelled" : ""}`}>{order.status}</span>
                    <button className="details-button" type="button" aria-expanded={expandedOrder === order.id} onClick={() => setExpandedOrder(expandedOrder === order.id ? null : order.id)}>
                      {expandedOrder === order.id ? "Hide" : "Details"}
                    </button>
                    {order.status === "COMPLETED" && (
                      <button className="cancel-button" type="button" onClick={() => cancelOrder(order)} disabled={cancelling !== null}>
                        {cancelling === order.id ? "Cancelling…" : "Cancel order"}
                      </button>
                    )}
                  </div>
                  {expandedOrder === order.id && (
                    <ul className="order-items">
                      {order.items.map((item) => <li key={item.product_id}>{item.product_name} <span>× {item.quantity} · {formatCurrency(item.unit_price * item.quantity)}</span></li>)}
                    </ul>
                  )}
                </article>
              ))}
              {orders.length === 0 && <p className="empty-state">No orders yet. Your next one starts above.</p>}
            </div>
          </section>
        </div>

        <aside className="side-column">
          <section className="side-card product-form-card" id="product-form">
            <p className="eyebrow">INVENTORY TOOLS</p>
            <h2>{restockId ? "Restock product" : "Add a product"}</h2>
            <p className="side-description">
              {restockId
                ? `Add units to ${products.find((product) => String(product.id) === restockId)?.name ?? "this product"} without overwriting existing stock.`
                : "Create a new catalog item and set its starting stock."}
            </p>
            <form onSubmit={saveProduct} className="product-form">
              {restockId ? (
                <label>Quantity to add<input type="number" min="1" step="1" value={restockQuantity} onChange={(event) => setRestockQuantity(event.target.value)} placeholder="e.g. 10" required /></label>
              ) : (
                <>
                  <label>Product name<input value={productName} onChange={(event) => setProductName(event.target.value)} placeholder="e.g. Studio mug" required /></label>
                  <div className="form-row">
                    <label>Price (USD)<input type="number" min="0.01" step="0.01" value={productPrice} onChange={(event) => setProductPrice(event.target.value)} placeholder="0.00" required /></label>
                    <label>Starting stock<input type="number" min="0" step="1" value={productStock} onChange={(event) => setProductStock(event.target.value)} placeholder="0" required /></label>
                  </div>
                </>
              )}
              <button className="button button-green" type="submit" disabled={productBusy}>
                {productBusy ? "Saving…" : restockId ? "Add stock" : "Add product"} <span aria-hidden="true">↗</span>
              </button>
              {restockId && <button className="text-button" type="button" onClick={() => { setRestockId(""); setRestockQuantity(""); }}>Cancel restocking</button>}
            </form>
          </section>
          <section className="tip-card">
            <span className="tip-spark">✳</span>
            <p className="eyebrow">QUICK TIP</p>
            <p>Stock updates happen instantly when an order is placed or cancelled.</p>
          </section>
          <footer className="side-footer">A little more order in your day. <span>✦</span></footer>
        </aside>
      </section>
      <footer className="page-footer"><span>STOCKROOM © 2025</span><span>MADE FOR BETTER FLOW</span></footer>
    </main>
  );
}

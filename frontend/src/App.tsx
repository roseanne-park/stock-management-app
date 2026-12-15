import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "./api";
import { AppHeader } from "./components/AppHeader";
import { FeedbackDialog } from "./components/FeedbackDialog";
import { OrderCart } from "./components/OrderCart";
import { OrderHistory } from "./components/OrderHistory";
import { ProductCatalog } from "./components/ProductCatalog";
import { ProductDialog, type ProductModalMode } from "./components/ProductDialog";
import type { Basket, Order, Product, User } from "./types";
import { createIdempotencyKey } from "./utils/createIdempotencyKey";

interface ProductDialogState {
  mode: ProductModalMode;
  product: Product | null;
}

export default function App() {
  const [users, setUsers] = useState<User[]>([]);
  const [products, setProducts] = useState<Product[]>([]);
  const [orders, setOrders] = useState<Order[]>([]);
  const [activeUser, setActiveUser] = useState("");
  const [basket, setBasket] = useState<Basket>({});
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [cancelling, setCancelling] = useState<number | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [productDialog, setProductDialog] = useState<ProductDialogState | null>(null);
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

  const dismissFeedback = useCallback(() => {
    setError("");
    setNotice("");
  }, []);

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

  const clearBasket = () => {
    orderIdempotencyKey.current = null;
    setBasket({});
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

  const createProduct = async (product: Omit<Product, "id">) => {
    await api.createProduct(product);
    setProductDialog(null);
    setNotice("Product created.");
    try {
      await refresh();
    } catch (cause) {
      setError(cause instanceof Error
        ? `Product created, but the catalog could not be refreshed: ${cause.message}`
        : "Product created, but the catalog could not be refreshed.");
    }
  };

  const restockProduct = async (productId: number, quantity: number) => {
    await api.restockProduct(productId, quantity);
    setProductDialog(null);
    setNotice("Product restocked.");
    try {
      await refresh();
    } catch (cause) {
      setError(cause instanceof Error
        ? `Product restocked, but inventory could not be refreshed: ${cause.message}`
        : "Product restocked, but inventory could not be refreshed.");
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

  if (loading) return <main className="loading">Loading stockroom…</main>;

  return (
    <>
      <main
        ref={pageRef}
        className="page-shell"
        aria-hidden={Boolean(error || notice)}
      >
        <AppHeader
          users={users}
          activeUser={activeUser}
          submitting={submitting}
          onUserChange={(userId) => {
            orderIdempotencyKey.current = null;
            setActiveUser(userId);
          }}
          onAddProduct={() => setProductDialog({ mode: "create", product: null })}
        />
        <div className="app-content">
          <div className="shop-grid">
            <ProductCatalog
              products={products}
              basket={basket}
              submitting={submitting}
              onAddToOrder={addToBasket}
              onRestock={(product) => setProductDialog({ mode: "restock", product })}
            />
            <OrderCart
              products={products}
              basket={basket}
              customerName={users.find((user) => String(user.id) === activeUser)?.name ?? ""}
              submitting={submitting}
              onClear={clearBasket}
              onQuantityChange={updateQuantity}
              onAdd={addToBasket}
              onRemove={removeFromBasket}
              onSubmit={() => void placeOrder()}
            />
          </div>
          <OrderHistory
            orders={orders}
            cancellingId={cancelling}
            onCancel={(order) => void cancelOrder(order)}
          />
          <footer className="app-footer">TOKOJPT ORDER &amp; STOCK MANAGER <span>TRANSACTIONAL INVENTORY</span></footer>
        </div>
      </main>

      {productDialog && (
        <ProductDialog
          mode={productDialog.mode}
          products={products}
          selectedProduct={productDialog.product}
          onClose={() => setProductDialog(null)}
          onCreate={createProduct}
          onRestock={restockProduct}
        />
      )}

      <FeedbackDialog
        ref={feedbackRef}
        error={error}
        notice={notice}
        onDismiss={dismissFeedback}
      />
    </>
  );
}

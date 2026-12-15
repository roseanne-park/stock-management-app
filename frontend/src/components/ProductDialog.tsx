import { useEffect, useState } from "react";
import type { Product } from "../types";

export type ProductModalMode = "create" | "restock";
type ProductInput = Omit<Product, "id">;

interface ProductDialogProps {
  mode: ProductModalMode;
  products: Product[];
  selectedProduct: Product | null;
  onClose: () => void;
  onCreate: (product: ProductInput) => Promise<void>;
  onRestock: (productId: number, quantity: number) => Promise<void>;
}

export function ProductDialog({
  mode,
  products,
  selectedProduct,
  onClose,
  onCreate,
  onRestock,
}: ProductDialogProps) {
  const [form, setForm] = useState({ name: "", description: "", price: "", stock: "" });
  const [restockQuantity, setRestockQuantity] = useState("");
  const [formError, setFormError] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    setForm({ name: "", description: "", price: "", stock: "" });
    setRestockQuantity("");
    setFormError("");
  }, [mode, selectedProduct?.id]);

  const save = async (event: React.FormEvent) => {
    event.preventDefault();
    setFormError("");

    if (mode === "restock") {
      const quantity = Number(restockQuantity);
      if (!Number.isInteger(quantity) || quantity <= 0) {
        setFormError("Enter a positive whole-number quantity to add.");
        return;
      }
      if (!selectedProduct) {
        setFormError("Select a product to restock.");
        return;
      }

      setSaving(true);
      try {
        await onRestock(selectedProduct.id, quantity);
        onClose();
      } catch (cause) {
        setFormError(cause instanceof Error ? cause.message : "Unable to restock product.");
      } finally {
        setSaving(false);
      }
      return;
    }

    const price = Number(form.price);
    const stock = Number(form.stock);
    if (!form.name.trim() || !form.stock.trim() || !Number.isFinite(price) || price <= 0 ||
      !Number.isFinite(stock) || !Number.isInteger(stock) || stock < 0) {
      setFormError("Enter a product name, a price above zero, and a non-negative whole-number stock.");
      return;
    }
    if (form.description.length > 500) {
      setFormError("Description must be 500 characters or fewer.");
      return;
    }
    const name = form.name.trim();
    const normalizedName = name.toLowerCase();
    if (products.some((product) => product.name.trim().toLowerCase() === normalizedName)) {
      setFormError("A product with this name already exists.");
      return;
    }

    setSaving(true);
    try {
      await onCreate({
        name,
        description: form.description.trim(),
        price,
        stock,
      });
      onClose();
    } catch (cause) {
      setFormError(cause instanceof Error ? cause.message : "Unable to save product.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="product-modal-backdrop">
      <section className="product-modal" role="dialog" aria-modal="true" aria-labelledby="product-modal-title">
        <header className="product-modal-header">
          <div>
            <span className="modal-eyebrow">{mode === "create" ? "INVENTORY" : "STOCK MANAGEMENT"}</span>
            <h2 id="product-modal-title">{mode === "create" ? "Add a product" : "Restock product"}</h2>
          </div>
          <button
            type="button"
            className="modal-close"
            aria-label="Close product form"
            onClick={onClose}
            disabled={saving}
          >
            ×
          </button>
        </header>
        {formError && <p className="modal-error" role="alert">{formError}</p>}
        <form className="product-dialog-form" onSubmit={(event) => void save(event)}>
          {mode === "create" ? (
            <>
              <label>
                Product name
                <input
                  value={form.name}
                  onChange={(event) => setForm((current) => ({ ...current, name: event.target.value }))}
                  placeholder="e.g. Studio mug"
                  required
                />
              </label>
              <label>
                Description
                <textarea
                  value={form.description}
                  onChange={(event) => setForm((current) => ({ ...current, description: event.target.value }))}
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
                    value={form.price}
                    onChange={(event) => setForm((current) => ({ ...current, price: event.target.value }))}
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
                    value={form.stock}
                    onChange={(event) => setForm((current) => ({ ...current, stock: event.target.value }))}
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
            <button className="button-secondary" type="button" onClick={onClose} disabled={saving}>
              Cancel
            </button>
            <button className="button-primary" type="submit" disabled={saving}>
              {saving ? "Saving..." : mode === "create" ? "Create product" : "Add stock"}
            </button>
          </div>
        </form>
      </section>
    </div>
  );
}

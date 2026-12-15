import type { Order, Product, User } from "./types";

const API_URL = import.meta.env.VITE_API_URL ?? "http://localhost:8080";

async function request<T>(path: string, options?: RequestInit): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`${API_URL}${path}`, {
      ...options,
      headers: {
        "Content-Type": "application/json",
        ...options?.headers,
      },
    });
  } catch {
    throw new Error("Cannot connect to the API. Check that the backend is running.");
  }

  if (!response.ok) {
    const body = (await response.json().catch(() => null)) as
      | { error?: string | { message?: string } }
      | null;
    const message = typeof body?.error === "string"
      ? body.error
      : body?.error?.message;
    throw new Error(message || `Request failed (${response.status})`);
  }

  if (response.status === 204) return undefined as T;
  return response.json() as Promise<T>;
}

export const api = {
  users: () => request<User[]>("/users"),
  products: () => request<Product[]>("/products"),
  createProduct: (product: Omit<Product, "id">) =>
    request<Product>("/products", {
      method: "POST",
      body: JSON.stringify(product),
    }),
  updateProduct: (id: number, product: Omit<Product, "id">) =>
    request<Product>(`/products/${id}`, {
      method: "PUT",
      body: JSON.stringify(product),
    }),
  restockProduct: (id: number, quantity: number) =>
    request<Product>(`/products/${id}/restock`, {
      method: "POST",
      body: JSON.stringify({ quantity }),
    }),
  orders: () => request<Order[]>("/orders"),
  createOrder: (
    userId: number,
    items: { product_id: number; quantity: number }[],
    idempotencyKey: string,
  ) =>
    request<Order>("/orders", {
      method: "POST",
      body: JSON.stringify({ user_id: userId, items }),
      headers: { "Idempotency-Key": idempotencyKey },
    }),
  cancelOrder: (id: number) =>
    request<Order>(`/orders/${id}/cancel`, { method: "POST" }),
};

import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import App from "../src/App";
import { api } from "../src/api";
import { formatCurrency } from "../src/utils/formatCurrency";

jest.mock("../src/api", () => ({
  api: {
    users: jest.fn(),
    products: jest.fn(),
    orders: jest.fn(),
    createOrder: jest.fn(),
    cancelOrder: jest.fn(),
    createProduct: jest.fn(),
    updateProduct: jest.fn(),
    restockProduct: jest.fn(),
  },
}));

const mockedApi = jest.mocked(api);
const users = [{ id: 1, name: "Avery Chen" }];
const products = [
  { id: 1, name: "Studio mug", description: "Handmade ceramic mug", price: 18, stock: 7 },
  { id: 2, name: "Linen tote", description: "", price: 24, stock: 0 },
];
const orders = [{
  id: 12,
  user_id: 1,
  user_name: "Avery Chen",
  status: "COMPLETED" as const,
  total_items: 2,
  total_amount: 36,
  created_at: "2025-01-02T03:04:05Z",
  items: [{ product_id: 1, product_name: "Studio mug", quantity: 2, unit_price: 18 }],
}];

beforeEach(() => {
  jest.resetAllMocks();
  mockedApi.users.mockResolvedValue(users);
  mockedApi.products.mockResolvedValue(products);
  mockedApi.orders.mockResolvedValue(orders);
});

test("formats prices as US dollars", () => {
  expect(formatCurrency(18)).toBe("$18.00");
});

test("automatically dismisses feedback after one second", async () => {
  mockedApi.restockProduct.mockResolvedValue(products[0]);
  mockedApi.products
    .mockResolvedValueOnce(products)
    .mockResolvedValueOnce(products);
  render(<App />);
  await screen.findByText("Studio mug");
  jest.useFakeTimers();

  fireEvent.click(screen.getByRole("button", { name: "Restock Studio mug" }));
  fireEvent.change(screen.getByLabelText("Quantity to add"), { target: { value: "1" } });
  fireEvent.click(screen.getByRole("button", { name: "Add stock" }));
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });

  expect(screen.getByText("Product restocked.")).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Dismiss message" })).not.toBeInTheDocument();
  act(() => jest.advanceTimersByTime(1000));
  expect(screen.queryByText("Product restocked.")).not.toBeInTheDocument();
  jest.useRealTimers();
});

test("shows product descriptions in the catalog", async () => {
  render(<App />);
  expect(await screen.findByText("Handmade ceramic mug")).toBeInTheDocument();
});

test("filters the catalog by product name or description", async () => {
  render(<App />);
  await screen.findByText("Studio mug");
  fireEvent.change(screen.getByLabelText("Search products"), { target: { value: "ceramic" } });

  expect(screen.getByText("Studio mug")).toBeInTheDocument();
  expect(screen.queryByText("Linen tote")).not.toBeInTheDocument();
});

test("submits and clears an optional product description", async () => {
  mockedApi.createProduct.mockResolvedValue({
    id: 3, name: "Desk lamp", description: "A warm reading light", price: 42, stock: 4,
  });
  render(<App />);
  await screen.findByText("Studio mug");
  fireEvent.click(screen.getByRole("button", { name: "Add product" }));
  fireEvent.change(screen.getByLabelText("Product name"), { target: { value: "Desk lamp" } });
  fireEvent.change(screen.getByLabelText("Description"), { target: { value: "A warm reading light" } });
  fireEvent.change(screen.getByLabelText("Price (USD)"), { target: { value: "42" } });
  fireEvent.change(screen.getByLabelText("Starting stock"), { target: { value: "4" } });
  fireEvent.click(screen.getByRole("button", { name: "Create product" }));

  await waitFor(() => expect(mockedApi.createProduct).toHaveBeenCalledWith({
    name: "Desk lamp",
    description: "A warm reading light",
    price: 42,
    stock: 4,
  }));
  expect(await screen.findByText("Product created.")).toBeInTheDocument();
  expect(screen.queryByRole("dialog", { name: "Add a product" })).not.toBeInTheDocument();
});

test("places an order and refreshes the product catalog", async () => {
  mockedApi.createOrder.mockResolvedValue(orders[0]);
  mockedApi.products
    .mockResolvedValueOnce(products)
    .mockResolvedValueOnce([{ ...products[0], stock: 5 }, products[1]]);
  render(<App />);

  await screen.findByText("Studio mug");
  fireEvent.click(screen.getByRole("button", { name: /add to order/i }));
  fireEvent.click(screen.getByRole("button", { name: /add to order/i }));
  fireEvent.click(screen.getByRole("button", { name: /place order/i }));

  await waitFor(() => expect(mockedApi.createOrder).toHaveBeenCalledWith(1, [
    { product_id: 1, quantity: 2 },
  ], expect.any(String)));
  await screen.findByText(/stock has been updated/i);
  expect(mockedApi.products).toHaveBeenCalledTimes(2);
  expect(await screen.findByText("Stock: 5")).toBeInTheDocument();
  expect(screen.getByText("Unavailable").closest("button")).toBeDisabled();
});

test("shows backend stock errors and does not submit an empty order", async () => {
  mockedApi.createOrder.mockRejectedValue(new Error("Insufficient stock for Studio mug"));
  render(<App />);
  await screen.findByText("Studio mug");

  fireEvent.click(screen.getByRole("button", { name: /place order/i }));
  expect(mockedApi.createOrder).not.toHaveBeenCalled();

  fireEvent.click(screen.getByRole("button", { name: /add to order/i }));
  fireEvent.click(screen.getByRole("button", { name: /place order/i }));
  const alert = await screen.findByRole("alertdialog");
  expect(alert).toHaveTextContent("Insufficient stock for Studio mug");
  expect(alert).toHaveClass("feedback-centered", "feedback-error");
  expect(alert).toHaveAttribute("aria-modal", "true");
  expect(document.querySelector(".page-shell")).toHaveAttribute("inert");
});

test("reuses the order idempotency key when retrying an ambiguous request", async () => {
  mockedApi.createOrder
    .mockRejectedValueOnce(new Error("Network timeout"))
    .mockResolvedValueOnce(orders[0]);
  render(<App />);
  await screen.findByText("Studio mug");
  jest.useFakeTimers();
  try {
    fireEvent.click(screen.getByRole("button", { name: /add to order/i }));
    fireEvent.click(screen.getByRole("button", { name: /place order/i }));
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(screen.getByRole("alertdialog")).toHaveTextContent("Network timeout");
    expect(screen.getByRole("alertdialog")).toHaveFocus();
    await act(async () => {
      await jest.advanceTimersByTimeAsync(1000);
    });
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /place order/i }));
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(mockedApi.createOrder).toHaveBeenCalledTimes(2);
    expect(mockedApi.createOrder.mock.calls[0][2]).toBe(mockedApi.createOrder.mock.calls[1][2]);
  } finally {
    jest.useRealTimers();
  }
});

test("disables order submission while the request is in flight", async () => {
  let finishOrder: ((order: typeof orders[0]) => void) | undefined;
  mockedApi.createOrder.mockImplementation(() => new Promise((resolve) => {
    finishOrder = resolve;
  }));
  render(<App />);
  await screen.findByText("Studio mug");
  fireEvent.click(screen.getByRole("button", { name: /add to order/i }));

  fireEvent.click(screen.getByRole("button", { name: /place order/i }));
  const pendingButton = await screen.findByRole("button", { name: /processing order/i });
  expect(pendingButton).toBeDisabled();
  fireEvent.click(pendingButton);
  expect(mockedApi.createOrder).toHaveBeenCalledTimes(1);

  finishOrder?.(orders[0]);
  await screen.findByText(/stock has been updated/i);
});

test("restocks by adding a positive quantity instead of replacing existing stock", async () => {
  mockedApi.restockProduct.mockResolvedValue({ ...products[0], stock: 12 });
  mockedApi.products
    .mockResolvedValueOnce(products)
    .mockResolvedValueOnce([{ ...products[0], stock: 12 }, products[1]]);
  render(<App />);
  await screen.findByText("Studio mug");
  fireEvent.click(screen.getByRole("button", { name: "Restock Studio mug" }));
  fireEvent.change(screen.getByLabelText("Quantity to add"), { target: { value: "5" } });
  fireEvent.click(screen.getByRole("button", { name: "Add stock" }));

  await screen.findByText("Product restocked.");
  expect(mockedApi.restockProduct).toHaveBeenCalledWith(1, 5);
  expect(await screen.findByText("Stock: 12")).toBeInTheDocument();
});

test("blocks a duplicate product name before sending the request", async () => {
  render(<App />);
  await screen.findByText("Studio mug");
  fireEvent.click(screen.getByRole("button", { name: "Add product" }));
  fireEvent.change(screen.getByLabelText("Product name"), { target: { value: "  studio MUG " } });
  fireEvent.change(screen.getByLabelText("Price (USD)"), { target: { value: "18" } });
  fireEvent.change(screen.getByLabelText("Starting stock"), { target: { value: "5" } });
  fireEvent.click(screen.getByRole("button", { name: "Create product" }));

  expect(await screen.findByRole("alert")).toHaveTextContent("A product with this name already exists.");
  expect(mockedApi.createProduct).not.toHaveBeenCalled();
});

test("shows order details and prevents repeat cancellation while pending", async () => {
  const cancelledOrder = { ...orders[0], status: "CANCELLED" as const };
  mockedApi.orders
    .mockResolvedValueOnce(orders)
    .mockResolvedValueOnce([cancelledOrder]);
  mockedApi.products
    .mockResolvedValueOnce(products)
    .mockResolvedValueOnce([{ ...products[0], stock: 9 }, products[1]]);
  let finishCancellation: ((value: typeof cancelledOrder) => void) | undefined;
  mockedApi.cancelOrder.mockImplementation(() => new Promise((resolve) => {
    finishCancellation = resolve;
  }));
  render(<App />);

  await screen.findByText("#12");
  fireEvent.click(screen.getByRole("button", { name: "Details" }));
  expect(screen.getByText(/2 ×/)).toBeInTheDocument();

  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect(screen.getByRole("button", { name: "Cancelling..." })).toBeDisabled();
  finishCancellation?.(cancelledOrder);
  await screen.findByText(/stock restored/i);
  expect(mockedApi.cancelOrder).toHaveBeenCalledTimes(1);
  expect(await screen.findByText("CANCELLED")).toBeInTheDocument();
  expect(await screen.findByText("Stock: 9")).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Cancel" })).not.toBeInTheDocument();
});

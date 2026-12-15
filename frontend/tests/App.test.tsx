import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import App, { formatCurrency } from "../src/App";
import { api } from "../src/api";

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
  { id: 1, name: "Studio mug", price: 18, stock: 7 },
  { id: 2, name: "Linen tote", price: 24, stock: 0 },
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

test("places an order and refreshes the product catalog", async () => {
  mockedApi.createOrder.mockResolvedValue(orders[0]);
  mockedApi.products
    .mockResolvedValueOnce(products)
    .mockResolvedValueOnce([{ ...products[0], stock: 5 }, products[1]]);
  render(<App />);

  await screen.findByText("Studio mug");
  fireEvent.change(screen.getByLabelText("Quantity of Studio mug"), { target: { value: "2" } });
  fireEvent.click(screen.getByRole("button", { name: /place order/i }));

  await waitFor(() => expect(mockedApi.createOrder).toHaveBeenCalledWith(1, [
    { product_id: 1, quantity: 2 },
  ], expect.any(String)));
  await screen.findByText(/stock has been updated/i);
  expect(mockedApi.products).toHaveBeenCalledTimes(2);
  expect(await screen.findByText("5 in stock")).toBeInTheDocument();
  expect(screen.getByLabelText("Quantity of Linen tote")).toBeDisabled();
});

test("shows backend stock errors and does not submit an empty order", async () => {
  mockedApi.createOrder.mockRejectedValue(new Error("Insufficient stock for Studio mug"));
  render(<App />);
  await screen.findByText("Studio mug");

  fireEvent.click(screen.getByRole("button", { name: /place order/i }));
  expect(mockedApi.createOrder).not.toHaveBeenCalled();

  fireEvent.change(screen.getByLabelText("Quantity of Studio mug"), { target: { value: "3" } });
  fireEvent.click(screen.getByRole("button", { name: /place order/i }));
  const alert = await screen.findByRole("alert");
  expect(alert).toHaveTextContent("Insufficient stock for Studio mug");
  expect(alert).toHaveClass("feedback-centered", "feedback-error");
});

test("reuses the order idempotency key when retrying an ambiguous request", async () => {
  mockedApi.createOrder
    .mockRejectedValueOnce(new Error("Network timeout"))
    .mockResolvedValueOnce(orders[0]);
  render(<App />);
  await screen.findByText("Studio mug");
  fireEvent.change(screen.getByLabelText("Quantity of Studio mug"), { target: { value: "1" } });

  fireEvent.click(screen.getByRole("button", { name: /place order/i }));
  await screen.findByRole("alert");
  fireEvent.click(screen.getByRole("button", { name: /place order/i }));

  await waitFor(() => expect(mockedApi.createOrder).toHaveBeenCalledTimes(2));
  expect(mockedApi.createOrder.mock.calls[0][2]).toBe(mockedApi.createOrder.mock.calls[1][2]);
});

test("restocks by adding a positive quantity instead of replacing existing stock", async () => {
  mockedApi.restockProduct.mockResolvedValue({ ...products[0], stock: 12 });
  mockedApi.products
    .mockResolvedValueOnce(products)
    .mockResolvedValueOnce([{ ...products[0], stock: 12 }, products[1]]);
  render(<App />);
  await screen.findByText("Studio mug");
  fireEvent.click(screen.getAllByRole("button", { name: "Restock" })[0]);
  fireEvent.change(screen.getByLabelText("Quantity to add"), { target: { value: "5" } });
  fireEvent.click(screen.getByRole("button", { name: "Add stock" }));

  await screen.findByText("Product restocked.");
  expect(mockedApi.restockProduct).toHaveBeenCalledWith(1, 5);
  expect(await screen.findByText("12 in stock")).toBeInTheDocument();
});

test("blocks a duplicate product name before sending the request", async () => {
  render(<App />);
  await screen.findByText("Studio mug");
  fireEvent.change(screen.getByLabelText("Product name"), { target: { value: "  studio MUG " } });
  fireEvent.change(screen.getByLabelText("Price (USD)"), { target: { value: "18" } });
  fireEvent.change(screen.getByLabelText("Starting stock"), { target: { value: "5" } });
  fireEvent.click(screen.getByRole("button", { name: "Add product" }));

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

  await screen.findByText("Order #12");
  fireEvent.click(screen.getByRole("button", { name: "Details" }));
  expect(screen.getByText(/× 2/)).toBeInTheDocument();

  fireEvent.click(screen.getByRole("button", { name: "Cancel order" }));
  expect(screen.getByRole("button", { name: "Cancelling…" })).toBeDisabled();
  finishCancellation?.(cancelledOrder);
  await screen.findByText(/stock restored/i);
  expect(mockedApi.cancelOrder).toHaveBeenCalledTimes(1);
  expect(await screen.findByText("CANCELLED")).toBeInTheDocument();
  expect(await screen.findByText("9 in stock")).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Cancel order" })).not.toBeInTheDocument();
});

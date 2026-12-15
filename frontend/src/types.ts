export interface User {
  id: number;
  name: string;
}

export interface Product {
  id: number;
  name: string;
  description: string;
  price: number;
  stock: number;
}

export type Basket = Record<number, number>;

export interface OrderItem {
  product_id: number;
  product_name: string;
  quantity: number;
  unit_price: number;
}

export interface Order {
  id: number;
  user_id: number;
  user_name: string;
  status: "COMPLETED" | "CANCELLED";
  total_items: number;
  total_amount: number;
  created_at: string;
  items: OrderItem[];
}

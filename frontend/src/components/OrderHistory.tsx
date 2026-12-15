import { Fragment, useState } from "react";
import type { Order } from "../types";
import { formatCurrency } from "../utils/formatCurrency";

interface OrderHistoryProps {
  orders: Order[];
  cancellingId: number | null;
  onCancel: (order: Order) => void;
}

export function OrderHistory({ orders, cancellingId, onCancel }: OrderHistoryProps) {
  const [expandedOrderId, setExpandedOrderId] = useState<number | null>(null);

  return (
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
                    <td>
                      <span className={`order-status ${order.status === "COMPLETED" ? "order-completed" : "order-cancelled"}`}>
                        {order.status}
                      </span>
                    </td>
                    <td className="order-date">{new Date(order.created_at).toLocaleString("id-ID")}</td>
                    <td>
                      <div className="order-actions">
                        <button
                          className="button-details"
                          type="button"
                          aria-expanded={expandedOrderId === order.id}
                          onClick={() => setExpandedOrderId(expandedOrderId === order.id ? null : order.id)}
                        >
                          {expandedOrderId === order.id ? "Hide" : "Details"}
                        </button>
                        {order.status === "COMPLETED" && (
                          <button
                            className="button-cancel"
                            type="button"
                            onClick={() => onCancel(order)}
                            disabled={cancellingId !== null}
                          >
                            {cancellingId === order.id ? "Cancelling..." : "Cancel"}
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                  {expandedOrderId === order.id && (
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
  );
}

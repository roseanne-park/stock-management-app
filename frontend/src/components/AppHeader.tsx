import type { User } from "../types";

interface AppHeaderProps {
  users: User[];
  activeUser: string;
  submitting: boolean;
  onUserChange: (userId: string) => void;
  onAddProduct: () => void;
}

export function AppHeader({
  users,
  activeUser,
  submitting,
  onUserChange,
  onAddProduct,
}: AppHeaderProps) {
  return (
    <header className="app-header">
      <div className="header-inner">
        <a className="app-brand" href="#" aria-label="Toko JPT home">
          <span className="app-brand-mark" aria-hidden="true">TJ</span>
          <span className="app-brand-copy">
            <strong>Toko JPT Order &amp; Stock Manager</strong>
            <small>Transactional inventory &amp; order fulfillment</small>
          </span>
        </a>
        <div className="header-actions">
          <label className="customer-picker">
            <span>Customer</span>
            <select
              aria-label="Active user"
              value={activeUser}
              disabled={submitting}
              onChange={(event) => onUserChange(event.target.value)}
            >
              {users.map((user) => (
                <option key={user.id} value={user.id}>{user.name}</option>
              ))}
            </select>
          </label>
          <button className="button-primary" type="button" onClick={onAddProduct}>
            <span aria-hidden="true">＋</span> Add product
          </button>
        </div>
      </div>
    </header>
  );
}

/**
 * Shared TypeScript domain models matching NusaBill FastAPI Pydantic v2 schemas.
 * All monetary amounts are integer Rupiah; percentages are integer basis points (10000 = 100%).
 */

export type UserRole = "CUSTOMER" | "CS" | "ADMIN";
export type UserStatus = "ACTIVE" | "SUSPENDED";
export type ProductCategory = "DATA" | "PULSA" | "VOUCHER";
export type ProductSort = "name" | "price_asc" | "price_desc";
export type DiscountType = "PERCENT" | "FIXED";

export type OrderStatus =
  | "DRAFT"
  | "PENDING_PAYMENT"
  | "PAID"
  | "PROCESSING"
  | "COMPLETED"
  | "CANCELLED"
  | "EXPIRED"
  | "REFUND_REQUESTED"
  | "REFUNDED"
  | "REFUND_REJECTED";

export type PaymentAttemptStatus =
  | "PENDING"
  | "AUTHORIZED"
  | "PAID"
  | "FAILED"
  | "EXPIRED"
  | "CANCELLED"
  | "REFUNDED";

export type LedgerType = "TOPUP" | "PURCHASE" | "REFUND" | "ADJUSTMENT";
export type LedgerRefType = "PAYMENT_ATTEMPT" | "ORDER" | "REFUND";
export type RefundStatus = "REQUESTED" | "APPROVED" | "REJECTED";
export type RefundDestination = "WALLET" | "ORIGINAL_METHOD";

export interface ApiErrorBody {
  code: string;
  message: string;
  details: Record<string, unknown>;
}

export interface PaginatedResponse<T> {
  items: T[];
  page: number;
  page_size: number;
  total: number;
  total_pages: number;
}

export interface UserProfile {
  id: string;
  email: string;
  full_name: string;
  role: UserRole;
  status: UserStatus;
  created_at: string;
}

export interface Product {
  id: string;
  sku: string;
  name: string;
  description: string | null;
  category: ProductCategory;
  price: number;
  validity_days: number;
  active: boolean;
  created_at: string;
  updated_at: string;
}

export interface Wallet {
  id: string;
  user_id: string;
  balance: number;
  created_at: string;
  updated_at: string;
}

export interface LedgerEntry {
  id: string;
  wallet_id: string;
  type: LedgerType;
  amount: number;
  ref_type: LedgerRefType;
  ref_id: string;
  description: string | null;
  created_at: string;
}

export interface TopupResult {
  attempt_id: string;
  status: PaymentAttemptStatus;
  amount: number;
  fee: number;
  wallet_balance: number;
  ledger_entry_id: string;
  paid_at: string;
}

export interface OrderItem {
  id: string;
  product_id: string;
  qty: number;
  unit_price: number;
  line_total: number;
}

export interface Order {
  id: string;
  user_id: string;
  created_by: string;
  status: OrderStatus;
  subtotal: number;
  discount: number;
  total: number;
  promo_id: string | null;
  expires_at: string | null;
  paid_at: string | null;
  created_at: string;
  updated_at: string;
  items: OrderItem[];
}

export interface OrderPayResult {
  order: Order;
  attempt_id: string | null;
  attempt_status: PaymentAttemptStatus;
  amount: number;
  fee: number;
  wallet_balance: number;
}

export interface Promo {
  id: string;
  code: string;
  discount_type: DiscountType;
  value: number;
  max_discount: number | null;
  min_spend: number;
  quota: number;
  used: number;
  valid_from: string;
  valid_to: string;
  active: boolean;
  created_at: string;
  updated_at: string;
}

export interface Refund {
  id: string;
  order_id: string;
  user_id: string;
  requested_by: string;
  amount: number;
  reason: string;
  decision_reason: string | null;
  status: RefundStatus;
  refund_destination: RefundDestination;
  decided_by: string | null;
  decided_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface AdminUser {
  id: string;
  email: string;
  full_name: string;
  role: UserRole;
  status: UserStatus;
  failed_login_count: number;
  locked_until: string | null;
  created_at: string;
  updated_at: string;
}

export interface CustomerSummary {
  id: string;
  email: string;
  full_name: string;
  role: UserRole;
  status: UserStatus;
  created_at: string;
}

export interface AuditLogEntry {
  id: string;
  actor_id: string | null;
  action: string;
  entity_type: string;
  entity_id: string | null;
  before_payload: Record<string, unknown> | null;
  after_payload: Record<string, unknown> | null;
  created_at: string;
}

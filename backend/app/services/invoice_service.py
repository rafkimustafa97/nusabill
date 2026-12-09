"""Sequential monthly invoice generation (`NB-YYYYMM-000001`) and printable HTML renderer."""

from datetime import datetime, timezone
import html
import uuid

from sqlalchemy import func, select, text
from sqlalchemy.orm import Session, selectinload

from app.core.clock import clock
from app.core.errors import AppError
from app.models.billing import Invoice
from app.models.catalog import Product, Promo
from app.models.order import Order
from app.models.user import User


def _as_utc(dt: datetime) -> datetime:
    """Normalize naive or aware datetime to UTC."""
    if dt.tzinfo is None:
        return dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc)


def _format_rupiah(amount: int) -> str:
    """Format integer Rupiah using Indonesian dot thousands separator (`Rp 50.000`)."""
    sign = "-" if amount < 0 else ""
    formatted = f"{abs(amount):,}".replace(",", ".")
    return f"{sign}Rp {formatted}"


def ensure_invoice_for_paid_order_in_tx(
    db: Session,
    *,
    order: Order,
    issued_at: datetime | None = None,
) -> Invoice:
    """Atomically create a sequential `NB-YYYYMM-XXXXXX` invoice for a newly PAID order.

    Uses a transaction-scoped PostgreSQL advisory lock keyed by `YYYYMM` so concurrent
    payments in the same UTC month never collide on `uq_invoices_number`.
    Caller commits the surrounding transaction.
    """
    existing = db.scalar(select(Invoice).where(Invoice.order_id == order.id))
    if existing is not None:
        return existing

    ts = _as_utc(issued_at or order.paid_at or clock.now())
    yyyymm = ts.strftime("%Y%m")
    prefix = f"NB-{yyyymm}-"

    # Serialize invoice sequence allocation per UTC month until surrounding tx commits/rolls back
    db.execute(
        text("SELECT pg_advisory_xact_lock(hashtext(:lock_key))"),
        {"lock_key": f"nusabill:invoice_seq:{yyyymm}"},
    )

    last_number = db.scalar(
        select(func.max(Invoice.number)).where(Invoice.number.like(f"{prefix}%"))
    )
    next_seq = int(last_number.rsplit("-", 1)[1]) + 1 if last_number else 1
    invoice_number = f"{prefix}{next_seq:06d}"

    invoice = Invoice(
        order_id=order.id,
        number=invoice_number,
        issued_at=ts,
        created_at=ts,
        updated_at=ts,
    )
    db.add(invoice)
    db.flush()
    return invoice


def render_order_invoice_html(
    db: Session,
    current_user: User,
    order_id: uuid.UUID,
) -> str:
    """Render printable, XSS-safe HTML invoice enforcing BR-07 ownership isolation."""
    from app.services.order_service import _assert_order_access

    order = db.scalar(
        select(Order)
        .options(selectinload(Order.items), selectinload(Order.invoice))
        .where(Order.id == order_id)
    )
    order = _assert_order_access(order, current_user)

    invoice = order.invoice
    if invoice is None:
        raise AppError(
            code="NOT_FOUND",
            message="Invoice not found for this order.",
            status_code=404,
            details={
                "order_id": str(order.id),
                "order_status": order.status.value,
            },
        )

    customer = db.get(User, order.user_id)
    promo = db.get(Promo, order.promo_id) if order.promo_id is not None else None

    product_ids = [item.product_id for item in order.items]
    products_by_id = (
        {
            prod.id: prod
            for prod in db.scalars(
                select(Product).where(Product.id.in_(product_ids))
            ).all()
        }
        if product_ids
        else {}
    )

    esc = lambda val: html.escape(str(val), quote=True)
    issued_iso = _as_utc(invoice.issued_at).strftime("%Y-%m-%d %H:%M:%S UTC")
    paid_iso = (
        _as_utc(order.paid_at).strftime("%Y-%m-%d %H:%M:%S UTC")
        if order.paid_at is not None
        else issued_iso
    )

    sorted_items = sorted(order.items, key=lambda it: (it.created_at, str(it.id)))
    item_rows_html: list[str] = []
    for idx, item in enumerate(sorted_items, start=1):
        prod = products_by_id.get(item.product_id)
        sku = prod.sku if prod is not None else str(item.product_id)
        name = prod.name if prod is not None else "Digital Product"
        line_total = item.qty * item.unit_price
        item_rows_html.append(
            f"""
            <tr data-testid="invoice-row-{esc(sku)}">
              <td>{idx}</td>
              <td><code>{esc(sku)}</code></td>
              <td>{esc(name)}</td>
              <td class="num">{item.qty}</td>
              <td class="num">{esc(_format_rupiah(item.unit_price))}</td>
              <td class="num">{esc(_format_rupiah(line_total))}</td>
            </tr>"""
        )

    promo_label = f" ({esc(promo.code)})" if promo is not None else ""
    customer_name = customer.full_name if customer is not None else "-"
    customer_email = customer.email if customer is not None else "-"

    return f"""<!DOCTYPE html>
<html lang="id">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Invoice {esc(invoice.number)} - NusaBill</title>
  <style>
    body {{ font-family: system-ui, -apple-system, Segoe UI, Roboto, sans-serif; color: #111827; margin: 2rem auto; max-width: 820px; padding: 0 1rem; line-height: 1.5; }}
    .card {{ border: 1px solid #d1d5db; border-radius: 8px; padding: 1.75rem; }}
    .header {{ display: flex; justify-content: space-between; align-items: flex-start; border-bottom: 2px solid #111827; padding-bottom: 1rem; margin-bottom: 1.25rem; }}
    .brand {{ font-size: 1.5rem; font-weight: 700; margin: 0; }}
    .meta-grid {{ display: grid; grid-template-columns: 1fr 1fr; gap: 1rem; margin-bottom: 1.5rem; font-size: 0.925rem; }}
    table {{ width: 100%; border-collapse: collapse; margin-bottom: 1.25rem; font-size: 0.925rem; }}
    th, td {{ border-bottom: 1px solid #e5e7eb; padding: 0.6rem 0.5rem; text-align: left; }}
    th {{ background: #f9fafb; font-weight: 600; }}
    .num {{ text-align: right; font-variant-numeric: tabular-nums; }}
    .totals {{ margin-left: auto; width: 320px; font-size: 0.95rem; }}
    .totals-row {{ display: flex; justify-content: space-between; padding: 0.35rem 0; }}
    .totals-final {{ border-top: 2px solid #111827; font-weight: 700; font-size: 1.05rem; padding-top: 0.6rem; margin-top: 0.25rem; }}
    .actions {{ margin-bottom: 1rem; text-align: right; }}
    button {{ background: #111827; color: #ffffff; border: none; border-radius: 6px; padding: 0.5rem 1rem; cursor: pointer; font-size: 0.9rem; }}
    @media print {{ .no-print {{ display: none !important; }} body {{ margin: 0; max-width: none; }} .card {{ border: none; padding: 0; }} }}
  </style>
</head>
<body>
  <div class="actions no-print">
    <button type="button" data-testid="invoice-print-button" onclick="window.print()">Cetak Invoice</button>
  </div>
  <main class="card" data-testid="invoice-document-view">
    <header class="header">
      <div>
        <h1 class="brand">NusaBill</h1>
        <div>Faktur Pembelian Produk Digital</div>
      </div>
      <div style="text-align: right;">
        <div style="font-weight: 700; font-size: 1.15rem;" data-testid="invoice-number-text">{esc(invoice.number)}</div>
        <div>Status Order: <strong data-testid="invoice-status-text">{esc(order.status.value)}</strong></div>
      </div>
    </header>

    <section class="meta-grid">
      <div>
        <div><strong>Pelanggan:</strong> <span data-testid="invoice-customer-name">{esc(customer_name)}</span></div>
        <div><strong>Email:</strong> <span data-testid="invoice-customer-email">{esc(customer_email)}</span></div>
      </div>
      <div>
        <div><strong>Order ID:</strong> <code data-testid="invoice-order-id">{esc(order.id)}</code></div>
        <div><strong>Diterbitkan:</strong> <span data-testid="invoice-issued-at">{esc(issued_iso)}</span></div>
        <div><strong>Dibayar:</strong> <span data-testid="invoice-paid-at">{esc(paid_iso)}</span></div>
      </div>
    </section>

    <table>
      <thead>
        <tr>
          <th>#</th>
          <th>SKU</th>
          <th>Produk</th>
          <th class="num">Qty</th>
          <th class="num">Harga Satuan</th>
          <th class="num">Subtotal Item</th>
        </tr>
      </thead>
      <tbody>{"".join(item_rows_html)}
      </tbody>
    </table>

    <section class="totals">
      <div class="totals-row">
        <span>Subtotal</span>
        <span class="num" data-testid="invoice-subtotal-amount" data-amount="{order.subtotal}">{esc(_format_rupiah(order.subtotal))}</span>
      </div>
      <div class="totals-row">
        <span>Diskon{promo_label}</span>
        <span class="num" data-testid="invoice-discount-amount" data-amount="{order.discount}">{esc(_format_rupiah(-order.discount if order.discount > 0 else 0))}</span>
      </div>
      <div class="totals-row totals-final">
        <span>Total Tagihan Pokok</span>
        <span class="num" data-testid="invoice-total-amount" data-amount="{order.total}">{esc(_format_rupiah(order.total))}</span>
      </div>
    </section>
  </main>
</body>
</html>
"""

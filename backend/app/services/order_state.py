"""Single-source explicit transition table for the NusaBill Order State Machine."""

from dataclasses import dataclass
from enum import StrEnum

from app.core.bug_flags import BugFlag, is_bug_enabled
from app.core.errors import AppError
from app.models.enums import OrderStatus, UserRole
from app.models.order import Order


class TransitionActor(StrEnum):
    """Actors permitted to trigger an order state transition."""

    CUSTOMER = "CUSTOMER"
    CS = "CS"
    ADMIN = "ADMIN"
    SYSTEM = "SYSTEM"


@dataclass(frozen=True)
class TransitionRule:
    """Declarative metadata for a single allowed `(from_status, to_status)` edge."""

    from_status: OrderStatus
    to_status: OrderStatus
    allowed_actors: frozenset[TransitionActor]
    condition: str


ALL_HUMAN_ACTORS = frozenset(
    {TransitionActor.CUSTOMER, TransitionActor.CS, TransitionActor.ADMIN}
)
STAFF_ACTORS = frozenset({TransitionActor.CS, TransitionActor.ADMIN})
SYSTEM_ONLY = frozenset({TransitionActor.SYSTEM})
HUMAN_AND_SYSTEM = ALL_HUMAN_ACTORS | SYSTEM_ONLY


# Explicit transition table mandated by docs/SPEC.md Section 3 (NO scattered if-else).
ORDER_TRANSITIONS: dict[tuple[OrderStatus, OrderStatus], TransitionRule] = {
    (OrderStatus.DRAFT, OrderStatus.PENDING_PAYMENT): TransitionRule(
        from_status=OrderStatus.DRAFT,
        to_status=OrderStatus.PENDING_PAYMENT,
        allowed_actors=ALL_HUMAN_ACTORS,
        condition="Draft order submitted for payment; sets expires_at = now + 15m.",
    ),
    (OrderStatus.DRAFT, OrderStatus.CANCELLED): TransitionRule(
        from_status=OrderStatus.DRAFT,
        to_status=OrderStatus.CANCELLED,
        allowed_actors=ALL_HUMAN_ACTORS,
        condition="Owner or CS/ADMIN cancels an unpaid draft order.",
    ),
    (OrderStatus.PENDING_PAYMENT, OrderStatus.PAID): TransitionRule(
        from_status=OrderStatus.PENDING_PAYMENT,
        to_status=OrderStatus.PAID,
        allowed_actors=HUMAN_AND_SYSTEM,
        condition="Order is not expired and net PAID payment attempts cover orders.total.",
    ),
    (OrderStatus.PENDING_PAYMENT, OrderStatus.CANCELLED): TransitionRule(
        from_status=OrderStatus.PENDING_PAYMENT,
        to_status=OrderStatus.CANCELLED,
        allowed_actors=ALL_HUMAN_ACTORS,
        condition="Owner or CS/ADMIN cancels order before payment completes.",
    ),
    (OrderStatus.PENDING_PAYMENT, OrderStatus.EXPIRED): TransitionRule(
        from_status=OrderStatus.PENDING_PAYMENT,
        to_status=OrderStatus.EXPIRED,
        allowed_actors=SYSTEM_ONLY,
        condition="Current UTC clock >= orders.expires_at (15 minutes elapsed, BR-04).",
    ),
    (OrderStatus.PAID, OrderStatus.PROCESSING): TransitionRule(
        from_status=OrderStatus.PAID,
        to_status=OrderStatus.PROCESSING,
        allowed_actors=STAFF_ACTORS | SYSTEM_ONLY,
        condition="Fulfillment started for a paid order.",
    ),
    (OrderStatus.PROCESSING, OrderStatus.COMPLETED): TransitionRule(
        from_status=OrderStatus.PROCESSING,
        to_status=OrderStatus.COMPLETED,
        allowed_actors=STAFF_ACTORS | SYSTEM_ONLY,
        condition="Digital product fulfillment delivered and completed.",
    ),
    (OrderStatus.PAID, OrderStatus.REFUND_REQUESTED): TransitionRule(
        from_status=OrderStatus.PAID,
        to_status=OrderStatus.REFUND_REQUESTED,
        allowed_actors=ALL_HUMAN_ACTORS,
        condition="Refund requested within 7 days of paid_at with no prior refund (BR-05).",
    ),
    (OrderStatus.COMPLETED, OrderStatus.REFUND_REQUESTED): TransitionRule(
        from_status=OrderStatus.COMPLETED,
        to_status=OrderStatus.REFUND_REQUESTED,
        allowed_actors=ALL_HUMAN_ACTORS,
        condition="Refund requested within 7 days of paid_at with no prior refund (BR-05).",
    ),
    (OrderStatus.REFUND_REQUESTED, OrderStatus.REFUNDED): TransitionRule(
        from_status=OrderStatus.REFUND_REQUESTED,
        to_status=OrderStatus.REFUNDED,
        allowed_actors=STAFF_ACTORS,
        condition="CS (<= Rp500.000) or ADMIN approves refund; decider != requester (BR-06, BR-23).",
    ),
    (OrderStatus.REFUND_REQUESTED, OrderStatus.REFUND_REJECTED): TransitionRule(
        from_status=OrderStatus.REFUND_REQUESTED,
        to_status=OrderStatus.REFUND_REJECTED,
        allowed_actors=STAFF_ACTORS,
        condition="CS or ADMIN rejects refund with reason; terminal state (BR-23, ADR-004).",
    ),
}


def actor_from_role(role: UserRole) -> TransitionActor:
    """Map a user's RBAC role to its corresponding state machine TransitionActor."""
    return TransitionActor(role.value)


def validate_order_transition(
    from_status: OrderStatus,
    to_status: OrderStatus,
    actor: TransitionActor,
) -> TransitionRule:
    """Validate `(from_status, to_status)` and `actor` against `ORDER_TRANSITIONS`.

    Raises:
        409 INVALID_STATE_TRANSITION if the transition edge does not exist.
        403 FORBIDDEN if the transition exists in the graph but `actor` is not permitted.
    """
    rule = ORDER_TRANSITIONS.get((from_status, to_status))
    # BUG_INJECTION: BUG_STATE_SKIP — allow order to skip PROCESSING and jump PAID -> COMPLETED (violates SPEC Section 3)
    if (
        rule is None
        and is_bug_enabled(BugFlag.BUG_STATE_SKIP)
        and (from_status, to_status) == (OrderStatus.PAID, OrderStatus.COMPLETED)
    ):
        rule = TransitionRule(
            from_status=OrderStatus.PAID,
            to_status=OrderStatus.COMPLETED,
            allowed_actors=STAFF_ACTORS | SYSTEM_ONLY,
            condition="BUG_STATE_SKIP: direct jump from PAID to COMPLETED bypassing PROCESSING.",
        )
    if rule is None:
        raise AppError(
            code="INVALID_STATE_TRANSITION",
            message=f"Cannot transition order from {from_status.value} to {to_status.value}.",
            status_code=409,
            details={
                "from_status": from_status.value,
                "to_status": to_status.value,
            },
        )

    if actor not in rule.allowed_actors:
        raise AppError(
            code="FORBIDDEN",
            message=(
                f"Actor {actor.value} is not allowed to transition order "
                f"from {from_status.value} to {to_status.value}."
            ),
            status_code=403,
            details={
                "from_status": from_status.value,
                "to_status": to_status.value,
                "actor": actor.value,
            },
        )

    return rule


def apply_order_transition(
    order: Order,
    to_status: OrderStatus,
    actor: TransitionActor,
) -> TransitionRule:
    """Validate and mutate `order.status` through the central transition table."""
    rule = validate_order_transition(order.status, to_status, actor)
    order.status = to_status
    return rule

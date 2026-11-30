"""Cents for a Stripe refund.

A cancellation refunds the whole fare. There is no percent of that fare.
"""

from decimal import Decimal, ROUND_HALF_UP


def to_cents(amount: Decimal) -> int:
    return int((Decimal(amount) * 100).quantize(Decimal("1"), rounding=ROUND_HALF_UP))

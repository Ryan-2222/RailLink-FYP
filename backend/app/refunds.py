"""How much of a paid fare comes back as the train gets closer.

Tiers are read from REFUND_TIERS, for example "48:100,24:80,2:50,0:20".
The first threshold the remaining hours still meet is the percent. A train
that has already left is not a tier question; the caller refuses that case.
"""

from decimal import Decimal, ROUND_HALF_UP


def parse_refund_tiers(text: str) -> tuple[tuple[Decimal, int], ...]:
    tiers: list[tuple[Decimal, int]] = []
    seen: set[Decimal] = set()
    for part in text.split(","):
        part = part.strip()
        if not part:
            continue
        try:
            hours_text, percent_text = part.split(":", 1)
        except ValueError:
            raise ValueError(f"REFUND_TIERS entry {part!r} should look like 48:100") from None
        try:
            hours = Decimal(hours_text.strip())
            percent = int(percent_text.strip())
        except Exception:
            raise ValueError(f"REFUND_TIERS entry {part!r} should look like 48:100") from None
        if hours < 0:
            raise ValueError("refund tier hours cannot be negative")
        if percent < 0 or percent > 100:
            raise ValueError("refund percent must be from 0 to 100")
        if hours in seen:
            raise ValueError(f"duplicate refund tier at {hours} hours")
        seen.add(hours)
        tiers.append((hours, percent))
    if not tiers:
        raise ValueError("REFUND_TIERS is empty")
    tiers.sort(key=lambda item: item[0], reverse=True)
    return tuple(tiers)


def select_percent(hours_remaining: Decimal, tiers: tuple[tuple[Decimal, int], ...]) -> int:
    for threshold, percent in tiers:
        if hours_remaining >= threshold:
            return percent
    return 0


def hours_until(depart, now) -> Decimal:
    delta = depart - now
    seconds = delta.days * 86400 + delta.seconds
    return Decimal(seconds) / Decimal(3600)


def money_percent(total: Decimal, percent: int) -> Decimal:
    amount = Decimal(total) * Decimal(percent) / Decimal(100)
    return amount.quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)


def to_cents(amount: Decimal) -> int:
    return int((Decimal(amount) * 100).quantize(Decimal("1"), rounding=ROUND_HALF_UP))

"""Card fee and refund helpers. Bake-off fixture: contains two planted bugs."""

from decimal import ROUND_DOWN, Decimal

CENT = Decimal("0.01")


def card_fee(amount: Decimal, rate: Decimal, fixed: Decimal) -> Decimal:
    """Fee is amount * rate + fixed, rounded half-up to the cent."""
    fee = amount * rate + fixed
    return fee.quantize(CENT)


def split_refund(total: Decimal, parts: int) -> list[Decimal]:
    """Split a refund into `parts` cent amounts that sum exactly to `total`.

    When the total does not divide evenly, the earliest parts each get one extra cent.
    """
    share = (total / parts).quantize(CENT, rounding=ROUND_DOWN)
    amounts = [share] * parts
    remainder = total - share * parts
    amounts[-1] += remainder
    return amounts

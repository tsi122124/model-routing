import unittest
from decimal import Decimal

from pricing import card_fee, split_refund


class CardFeeTest(unittest.TestCase):
    def test_exact_fee(self) -> None:
        self.assertEqual(card_fee(Decimal("10.00"), Decimal("0.029"), Decimal("0.30")), Decimal("0.59"))

    def test_half_cent_rounds_up(self) -> None:
        self.assertEqual(card_fee(Decimal("5.00"), Decimal("0.029"), Decimal("0.30")), Decimal("0.45"))


class SplitRefundTest(unittest.TestCase):
    def test_even_split(self) -> None:
        self.assertEqual(split_refund(Decimal("9.00"), 3), [Decimal("3.00")] * 3)

    def test_extra_cent_goes_to_earliest_part(self) -> None:
        self.assertEqual(split_refund(Decimal("10.00"), 3), [Decimal("3.34"), Decimal("3.33"), Decimal("3.33")])

    def test_two_extra_cents(self) -> None:
        self.assertEqual(split_refund(Decimal("0.05"), 3), [Decimal("0.02"), Decimal("0.02"), Decimal("0.01")])

    def test_parts_sum_to_total(self) -> None:
        self.assertEqual(sum(split_refund(Decimal("100.01"), 7)), Decimal("100.01"))


if __name__ == "__main__":
    unittest.main()

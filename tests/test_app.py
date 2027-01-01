import tempfile
import unittest
from pathlib import Path

import database


_test_data = tempfile.TemporaryDirectory()
database.DATA_DIRECTORY = Path(_test_data.name)
database.DATABASE_PATH = database.DATA_DIRECTORY / "finora-test.db"

from app import app


class TransactionApiTests(unittest.TestCase):
    def setUp(self):
        self.client = app.test_client()
        with database.get_connection() as connection:
            connection.execute("DELETE FROM transactions")

    def test_create_list_and_delete_transactions_in_sorted_order(self):
        transactions = [
            {
                "type": "expense",
                "amount": 120000,
                "category": "Ăn uống",
                "date": "2026-12-01",
            },
            {
                "type": "income",
                "amount": 5000000,
                "category": "Lương",
                "date": "2026-12-03",
            },
            {
                "type": "expense",
                "amount": 45000,
                "category": "Cà phê",
                "date": "2026-12-03",
            },
        ]
        created = [
            self.client.post("/api/transactions", json=transaction)
            for transaction in transactions
        ]

        self.assertTrue(all(response.status_code == 201 for response in created))
        transaction_ids = [response.get_json()["id"] for response in created]

        response = self.client.get("/api/transactions")
        self.assertEqual(
            [item["id"] for item in response.get_json()],
            [transaction_ids[2], transaction_ids[1], transaction_ids[0]],
        )

        deleted = self.client.delete(f"/api/transactions/{transaction_ids[1]}")
        self.assertEqual(deleted.status_code, 204)
        self.assertEqual(
            [item["id"] for item in self.client.get("/api/transactions").get_json()],
            [transaction_ids[2], transaction_ids[0]],
        )

    def test_rejects_non_positive_amount_without_inserting(self):
        response = self.client.post(
            "/api/transactions",
            json={
                "type": "expense",
                "amount": 0,
                "category": "Ăn uống",
                "date": "2026-12-31",
            },
        )

        self.assertEqual(response.status_code, 400)
        self.assertEqual(self.client.get("/api/transactions").get_json(), [])

    def test_delete_returns_not_found_for_unknown_transaction(self):
        response = self.client.delete("/api/transactions/999")

        self.assertEqual(response.status_code, 404)


if __name__ == "__main__":
    unittest.main()

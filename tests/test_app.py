import tempfile
import unittest
from datetime import date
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
            connection.execute("DELETE FROM transfers")
            connection.execute("DELETE FROM recurring_transactions")
            connection.execute("DELETE FROM budgets")
            connection.execute("DELETE FROM saving_goals")
            connection.execute("DELETE FROM transactions")
            connection.execute("DELETE FROM wallets WHERE is_default = 0")
            connection.execute(
                "UPDATE wallets SET opening_balance = 0 WHERE is_default = 1"
            )

    def test_finance_pages_have_direct_routes(self):
        for path in (
            "/",
            "/transactions",
            "/wallets",
            "/budgets",
            "/goals",
            "/recurring",
            "/analytics",
        ):
            with self.subTest(path=path):
                self.assertEqual(self.client.get(path).status_code, 200)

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

    def test_rejects_non_iso_date_format(self):
        response = self.client.post(
            "/api/transactions",
            json={
                "type": "expense",
                "amount": 1000,
                "category": "Ăn uống",
                "date": "20270101",
            },
        )

        self.assertEqual(response.status_code, 400)

    def test_wallet_transfers_preserve_balances_and_reject_overspending(self):
        default_wallet = self.client.get("/api/wallets").get_json()[0]
        created = self.client.post(
            "/api/wallets",
            json={"name": "Tiết kiệm", "opening_balance": 250000},
        )
        self.assertEqual(created.status_code, 201)
        savings_wallet = created.get_json()
        updated_wallet = self.client.patch(
            f"/api/wallets/{savings_wallet['id']}",
            json={"name": "Quỹ tiết kiệm", "opening_balance": 250000},
        )
        self.assertEqual(updated_wallet.get_json()["name"], "Quỹ tiết kiệm")
        savings_wallet = updated_wallet.get_json()

        rejected = self.client.post(
            "/api/transfers",
            json={
                "from_wallet_id": default_wallet["id"],
                "to_wallet_id": savings_wallet["id"],
                "amount": 1,
                "date": date.today().isoformat(),
            },
        )
        self.assertEqual(rejected.status_code, 400)

        transferred = self.client.post(
            "/api/transfers",
            json={
                "from_wallet_id": savings_wallet["id"],
                "to_wallet_id": default_wallet["id"],
                "amount": 50000,
                "date": date.today().isoformat(),
            },
        )
        self.assertEqual(transferred.status_code, 201)
        wallet_balances = {
            wallet["id"]: wallet["balance"]
            for wallet in self.client.get("/api/wallets").get_json()
        }
        self.assertEqual(wallet_balances[savings_wallet["id"]], 200000)
        self.assertEqual(wallet_balances[default_wallet["id"]], 50000)
        self.assertEqual(
            self.client.delete(f"/api/transfers/{transferred.get_json()['id']}").status_code,
            204,
        )

    def test_budget_reports_real_spend_and_savings_goal_progress(self):
        today = date.today()
        self.client.post(
            "/api/transactions",
            json={
                "type": "expense",
                "amount": 120000,
                "category": "Ăn uống",
                "date": today.replace(day=1).isoformat(),
            },
        )
        budget = self.client.post(
            "/api/budgets",
            json={
                "month": today.strftime("%Y-%m"),
                "category": "Ăn uống",
                "amount": 100000,
            },
        )
        self.assertEqual(budget.status_code, 201)
        self.assertEqual(budget.get_json()["spent"], 120000)
        self.assertTrue(budget.get_json()["exceeded"])
        budget_id = budget.get_json()["id"]
        changed_budget = self.client.patch(
            f"/api/budgets/{budget_id}",
            json={"amount": 200000},
        )
        self.assertEqual(changed_budget.get_json()["amount"], 200000)
        self.assertEqual(
            self.client.delete(f"/api/budgets/{budget_id}").status_code,
            204,
        )

        goal = self.client.post(
            "/api/goals",
            json={
                "name": "Quỹ dự phòng",
                "target_amount": 500000,
                "current_amount": 125000,
            },
        )
        self.assertEqual(goal.status_code, 201)
        goal_id = goal.get_json()["id"]
        self.assertEqual(goal.get_json()["remaining"], 375000)
        updated = self.client.patch(
            f"/api/goals/{goal_id}",
            json={"current_amount": 500000},
        )
        self.assertTrue(updated.get_json()["completed"])
        self.assertEqual(self.client.delete(f"/api/goals/{goal_id}").status_code, 204)

    def test_recurring_process_creates_due_transactions_once(self):
        today = date.today().isoformat()
        wallet_id = self.client.get("/api/wallets").get_json()[0]["id"]
        created = self.client.post(
            "/api/recurring",
            json={
                "type": "expense",
                "amount": 25000,
                "category": "Internet",
                "wallet_id": wallet_id,
                "frequency": "monthly",
                "next_date": today,
            },
        )
        self.assertEqual(created.status_code, 201)

        first_run = self.client.post("/api/recurring/process").get_json()
        second_run = self.client.post("/api/recurring/process").get_json()
        self.assertEqual(first_run["processed"], 1)
        self.assertEqual(second_run["processed"], 0)
        rows = self.client.get("/api/transactions").get_json()
        self.assertEqual([row["category"] for row in rows], ["Internet"])
        recurring_id = created.get_json()["id"]
        paused = self.client.patch(
            f"/api/recurring/{recurring_id}",
            json={"active": False},
        )
        self.assertEqual(paused.get_json()["active"], 0)
        self.assertEqual(self.client.delete(f"/api/recurring/{recurring_id}").status_code, 204)

    def test_analytics_and_csv_use_persisted_transactions(self):
        today = date.today()
        self.client.post(
            "/api/transactions",
            json={
                "type": "income",
                "amount": 1000000,
                "category": "Lương",
                "description": "=1+1",
                "date": today.isoformat(),
            },
        )
        report = self.client.get(
            f"/api/analytics?month={today.strftime('%Y-%m')}"
        ).get_json()
        self.assertEqual(report["totals"]["income"], 1000000)
        self.assertEqual(report["health"]["score"], 100)

        exported = self.client.get("/api/export.csv")
        self.assertEqual(exported.status_code, 200)
        self.assertIn(b"'=1+1", exported.data)
        imported = self.client.post(
            "/api/import.csv",
            data="type,amount,category,date\nexpense,5000,Coffee,2026-01-02\n",
            content_type="text/csv",
        )
        self.assertEqual(imported.status_code, 201)
        self.assertEqual(imported.get_json()["imported"], 1)


class DatabaseMigrationTests(unittest.TestCase):
    def test_existing_transactions_are_assigned_to_default_wallet(self):
        original_directory = database.DATA_DIRECTORY
        original_path = database.DATABASE_PATH
        try:
            with tempfile.TemporaryDirectory() as temporary_directory:
                database.DATA_DIRECTORY = Path(temporary_directory)
                database.DATABASE_PATH = database.DATA_DIRECTORY / "legacy.db"
                with database.get_connection() as connection:
                    connection.execute(
                        """
                        CREATE TABLE transactions (
                            id INTEGER PRIMARY KEY,
                            type TEXT NOT NULL,
                            amount REAL NOT NULL,
                            category TEXT NOT NULL,
                            description TEXT NOT NULL DEFAULT '',
                            date TEXT NOT NULL
                        )
                        """
                    )
                    connection.execute(
                        """
                        INSERT INTO transactions (type, amount, category, date)
                        VALUES ('expense', 1200, 'Cà phê', '2026-01-02')
                        """
                    )

                database.initialize_database()
                with database.get_connection() as connection:
                    transaction = connection.execute(
                        "SELECT wallet_id FROM transactions WHERE id = 1"
                    ).fetchone()
                    wallet = connection.execute(
                        "SELECT is_default FROM wallets WHERE id = ?",
                        (transaction["wallet_id"],),
                    ).fetchone()
                self.assertEqual(wallet["is_default"], 1)
        finally:
            database.DATA_DIRECTORY = original_directory
            database.DATABASE_PATH = original_path


if __name__ == "__main__":
    unittest.main()

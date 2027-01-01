import sqlite3
from contextlib import contextmanager
from pathlib import Path


DATA_DIRECTORY = Path(__file__).resolve().parent / "data"
DATABASE_PATH = DATA_DIRECTORY / "finora.db"


@contextmanager
def get_connection():
    DATA_DIRECTORY.mkdir(parents=True, exist_ok=True)
    legacy_database_path = DATA_DIRECTORY / "moneymind.db"
    if not DATABASE_PATH.exists() and legacy_database_path.exists():
        legacy_database_path.replace(DATABASE_PATH)
    connection = sqlite3.connect(DATABASE_PATH)
    connection.row_factory = sqlite3.Row
    connection.execute("PRAGMA foreign_keys = ON")
    try:
        with connection:
            yield connection
    finally:
        connection.close()


def initialize_database():
    with get_connection() as connection:
        connection.execute(
            """
            CREATE TABLE IF NOT EXISTS wallets (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                name TEXT NOT NULL,
                currency TEXT NOT NULL DEFAULT 'VND',
                opening_balance REAL NOT NULL DEFAULT 0 CHECK (opening_balance >= 0),
                is_default INTEGER NOT NULL DEFAULT 0 CHECK (is_default IN (0, 1)),
                created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
            )
            """
        )
        connection.execute(
            """
            CREATE TABLE IF NOT EXISTS transactions (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                type TEXT NOT NULL CHECK (type IN ('income', 'expense')),
                amount REAL NOT NULL CHECK (amount > 0),
                category TEXT NOT NULL,
                description TEXT NOT NULL DEFAULT '',
                date TEXT NOT NULL,
                wallet_id INTEGER REFERENCES wallets(id),
                recurring_id INTEGER,
                recurring_date TEXT
            )
            """
        )
        transaction_columns = {
            row["name"]
            for row in connection.execute("PRAGMA table_info(transactions)").fetchall()
        }
        if "wallet_id" not in transaction_columns:
            connection.execute(
                "ALTER TABLE transactions ADD COLUMN wallet_id INTEGER REFERENCES wallets(id)"
            )
        if "recurring_id" not in transaction_columns:
            connection.execute("ALTER TABLE transactions ADD COLUMN recurring_id INTEGER")
        if "recurring_date" not in transaction_columns:
            connection.execute("ALTER TABLE transactions ADD COLUMN recurring_date TEXT")

        default_wallet = connection.execute(
            "SELECT id FROM wallets WHERE is_default = 1 ORDER BY id LIMIT 1"
        ).fetchone()
        if default_wallet is None:
            cursor = connection.execute(
                "INSERT INTO wallets (name, currency, opening_balance, is_default) "
                "VALUES ('Tiền mặt', 'VND', 0, 1)"
            )
            default_wallet_id = cursor.lastrowid
        else:
            default_wallet_id = default_wallet["id"]
        connection.execute(
            "UPDATE transactions SET wallet_id = ? WHERE wallet_id IS NULL",
            (default_wallet_id,),
        )

        connection.executescript(
            """
            CREATE INDEX IF NOT EXISTS transactions_wallet_date_idx
                ON transactions(wallet_id, date);
            CREATE UNIQUE INDEX IF NOT EXISTS transactions_recurring_occurrence_idx
                ON transactions(recurring_id, recurring_date);
            CREATE UNIQUE INDEX IF NOT EXISTS wallets_one_default_idx
                ON wallets(is_default) WHERE is_default = 1;
            CREATE UNIQUE INDEX IF NOT EXISTS wallets_owner_name_idx
                ON wallets(name COLLATE NOCASE);

            CREATE TABLE IF NOT EXISTS budgets (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                month TEXT NOT NULL,
                category TEXT NOT NULL,
                amount REAL NOT NULL CHECK (amount > 0),
                wallet_id INTEGER REFERENCES wallets(id),
                created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
            );

            CREATE TABLE IF NOT EXISTS saving_goals (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                name TEXT NOT NULL,
                target_amount REAL NOT NULL CHECK (target_amount > 0),
                current_amount REAL NOT NULL DEFAULT 0 CHECK (current_amount >= 0),
                target_date TEXT,
                created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
            );

            CREATE TABLE IF NOT EXISTS recurring_transactions (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                type TEXT NOT NULL CHECK (type IN ('income', 'expense')),
                amount REAL NOT NULL CHECK (amount > 0),
                category TEXT NOT NULL,
                description TEXT NOT NULL DEFAULT '',
                wallet_id INTEGER NOT NULL REFERENCES wallets(id),
                frequency TEXT NOT NULL CHECK (frequency IN ('weekly', 'monthly', 'yearly')),
                next_date TEXT NOT NULL,
                active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
                created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
            );

            CREATE TABLE IF NOT EXISTS transfers (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                from_wallet_id INTEGER NOT NULL REFERENCES wallets(id),
                to_wallet_id INTEGER NOT NULL REFERENCES wallets(id),
                amount REAL NOT NULL CHECK (amount > 0),
                date TEXT NOT NULL,
                description TEXT NOT NULL DEFAULT '',
                created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
                CHECK (from_wallet_id != to_wallet_id)
            );

            CREATE INDEX IF NOT EXISTS budgets_month_category_idx
                ON budgets(month, category);
            CREATE UNIQUE INDEX IF NOT EXISTS budgets_global_unique_idx
                ON budgets(month, category COLLATE NOCASE) WHERE wallet_id IS NULL;
            CREATE UNIQUE INDEX IF NOT EXISTS budgets_wallet_unique_idx
                ON budgets(month, category COLLATE NOCASE, wallet_id) WHERE wallet_id IS NOT NULL;
            CREATE INDEX IF NOT EXISTS recurring_due_idx
                ON recurring_transactions(active, next_date);
            CREATE INDEX IF NOT EXISTS transfers_wallet_date_idx
                ON transfers(from_wallet_id, to_wallet_id, date);
            """
        )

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
    try:
        with connection:
            yield connection
    finally:
        connection.close()


def initialize_database():
    with get_connection() as connection:
        connection.execute(
            """
            CREATE TABLE IF NOT EXISTS transactions (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                type TEXT NOT NULL CHECK (type IN ('income', 'expense')),
                amount REAL NOT NULL CHECK (amount > 0),
                category TEXT NOT NULL,
                description TEXT NOT NULL DEFAULT '',
                date TEXT NOT NULL
            )
            """
        )

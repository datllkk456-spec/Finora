import csv
import io
import os
import re
from calendar import monthrange
from datetime import date, timedelta
from math import isfinite

from flask import Flask, Response, jsonify, render_template, request
from waitress import serve

from algorithms.sorting import merge_sort
from database import get_connection, initialize_database

app = Flask(__name__)
initialize_database()

MAX_AMOUNT = 9_000_000_000_000_000
MAX_IMPORT_BYTES = 1_048_576
MAX_IMPORT_ROWS = 5_000
MONTH_PATTERN = re.compile(r"^\d{4}-(0[1-9]|1[0-2])$")


def read_payload():
    payload = request.get_json(silent=True)
    return payload if isinstance(payload, dict) else None


def parse_amount(value, *, allow_zero=False):
    if isinstance(value, bool):
        raise ValueError("Số tiền không hợp lệ.")
    try:
        amount = float(value)
    except (TypeError, ValueError):
        raise ValueError("Số tiền phải là số nguyên dương.") from None
    minimum = 0 if allow_zero else 1
    if (
        not isfinite(amount)
        or amount < minimum
        or amount > MAX_AMOUNT
        or not amount.is_integer()
    ):
        raise ValueError("Số tiền phải là số nguyên hợp lệ.")
    return int(amount)


def parse_date(value, *, optional=False):
    if optional and value in (None, ""):
        return None
    if not isinstance(value, str) or not re.fullmatch(r"\d{4}-\d{2}-\d{2}", value):
        raise ValueError("Ngày phải đúng định dạng YYYY-MM-DD.")
    try:
        return date.fromisoformat(value)
    except (TypeError, ValueError):
        raise ValueError("Ngày phải đúng định dạng YYYY-MM-DD.") from None


def valid_text(value, label, maximum, *, optional=False):
    if optional and value is None:
        return ""
    if not isinstance(value, str):
        raise ValueError(f"{label} không hợp lệ.")
    value = value.strip()
    if (not optional and not value) or len(value) > maximum:
        raise ValueError(f"{label} phải có từ 1 đến {maximum} ký tự.")
    return value


def positive_id(value, label="ID"):
    try:
        parsed = int(value)
    except (TypeError, ValueError):
        raise ValueError(f"{label} không hợp lệ.") from None
    if parsed <= 0 or str(parsed) != str(value):
        raise ValueError(f"{label} không hợp lệ.")
    return parsed


def selected_month(raw_value=None):
    value = raw_value or date.today().strftime("%Y-%m")
    if not isinstance(value, str) or not MONTH_PATTERN.fullmatch(value):
        raise ValueError("Tháng phải đúng định dạng YYYY-MM.")
    return value


def month_shift(month, offset):
    year, number = (int(part) for part in month.split("-"))
    month_index = year * 12 + number - 1 + offset
    year, zero_based_month = divmod(month_index, 12)
    return f"{year:04d}-{zero_based_month + 1:02d}"


def next_due_date(current, frequency):
    if frequency == "weekly":
        return current + timedelta(days=7)
    year, month = current.year, current.month
    if frequency == "yearly":
        year += 1
    else:
        month += 1
        if month == 13:
            year += 1
            month = 1
    day = min(current.day, monthrange(year, month)[1])
    return date(year, month, day)


def default_wallet_id(connection):
    wallet = connection.execute(
        "SELECT id FROM wallets WHERE is_default = 1 ORDER BY id LIMIT 1"
    ).fetchone()
    if wallet is None:
        cursor = connection.execute(
            "INSERT INTO wallets (name, currency, opening_balance, is_default) "
            "VALUES ('Tiền mặt', 'VND', 0, 1)"
        )
        return cursor.lastrowid
    return wallet["id"]


def wallet_exists(connection, wallet_id):
    return connection.execute(
        "SELECT id FROM wallets WHERE id = ?", (wallet_id,)
    ).fetchone() is not None


def wallet_balance(connection, wallet_id):
    row = connection.execute(
        """
        SELECT w.opening_balance
            + COALESCE((SELECT SUM(amount) FROM transactions
                        WHERE wallet_id = w.id AND type = 'income'), 0)
            - COALESCE((SELECT SUM(amount) FROM transactions
                        WHERE wallet_id = w.id AND type = 'expense'), 0)
            + COALESCE((SELECT SUM(amount) FROM transfers
                        WHERE to_wallet_id = w.id), 0)
            - COALESCE((SELECT SUM(amount) FROM transfers
                        WHERE from_wallet_id = w.id), 0) AS balance
        FROM wallets w WHERE w.id = ?
        """,
        (wallet_id,),
    ).fetchone()
    return row["balance"] if row else None


def budget_rows(connection, month):
    rows = connection.execute(
        """
        SELECT b.id, b.month, b.category, b.amount, b.wallet_id,
            w.name AS wallet_name,
            COALESCE((
                SELECT SUM(t.amount) FROM transactions t
                WHERE t.type = 'expense'
                    AND t.category = b.category
                    AND substr(t.date, 1, 7) = b.month
                    AND (b.wallet_id IS NULL OR t.wallet_id = b.wallet_id)
            ), 0) AS spent
        FROM budgets b
        LEFT JOIN wallets w ON w.id = b.wallet_id
        WHERE b.month = ?
        ORDER BY b.category COLLATE NOCASE
        """,
        (month,),
    ).fetchall()
    return [
        {
            **dict(row),
            "remaining": row["amount"] - row["spent"],
            "ratio": row["spent"] / row["amount"],
            "exceeded": row["spent"] > row["amount"],
        }
        for row in rows
    ]


def month_totals(connection, month):
    rows = connection.execute(
        """
        SELECT type, COALESCE(SUM(amount), 0) AS total
        FROM transactions
        WHERE substr(date, 1, 7) = ?
        GROUP BY type
        """,
        (month,),
    ).fetchall()
    totals = {"income": 0, "expenses": 0}
    for row in rows:
        totals["income" if row["type"] == "income" else "expenses"] = row["total"]
    totals["net"] = totals["income"] - totals["expenses"]
    return totals


@app.get("/")
def index():
    return render_template("index.html")


@app.get("/transactions")
@app.get("/wallets")
@app.get("/budgets")
@app.get("/goals")
@app.get("/recurring")
@app.get("/analytics")
def finance_page():
    return render_template("index.html")


@app.get("/api/transactions")
def list_transactions():
    with get_connection() as connection:
        default_wallet_id(connection)
        transactions = [
            dict(row)
            for row in connection.execute(
                """
                SELECT t.id, t.type, t.amount, t.category, t.description, t.date,
                       t.wallet_id, w.name AS wallet_name
                FROM transactions t JOIN wallets w ON w.id = t.wallet_id
                """
            ).fetchall()
        ]
    return jsonify(
        merge_sort(
            transactions,
            key=lambda item: (item["date"], item["id"]),
            reverse=True,
        )
    )


@app.post("/api/transactions")
def create_transaction():
    payload = read_payload()
    if payload is None:
        return jsonify(error="Dữ liệu gửi lên phải là JSON."), 400
    try:
        transaction_type = payload.get("type")
        if transaction_type not in ("income", "expense"):
            raise ValueError("Loại giao dịch phải là thu nhập hoặc chi tiêu.")
        amount = parse_amount(payload.get("amount"))
        category = valid_text(payload.get("category"), "Danh mục", 80)
        description = valid_text(
            payload.get("description", ""), "Ghi chú", 240, optional=True
        )
        transaction_date = parse_date(payload.get("date"))
        requested_wallet = payload.get("wallet_id")
        with get_connection() as connection:
            wallet_id = (
                positive_id(requested_wallet, "Ví")
                if requested_wallet not in (None, "")
                else default_wallet_id(connection)
            )
            if not wallet_exists(connection, wallet_id):
                raise ValueError("Không tìm thấy ví.")
            cursor = connection.execute(
                """
                INSERT INTO transactions (type, amount, category, description, date, wallet_id)
                VALUES (?, ?, ?, ?, ?, ?)
                """,
                (
                    transaction_type,
                    amount,
                    category,
                    description,
                    transaction_date.isoformat(),
                    wallet_id,
                ),
            )
            transaction = connection.execute(
                """
                SELECT t.id, t.type, t.amount, t.category, t.description, t.date,
                       t.wallet_id, w.name AS wallet_name
                FROM transactions t JOIN wallets w ON w.id = t.wallet_id
                WHERE t.id = ?
                """,
                (cursor.lastrowid,),
            ).fetchone()
        return jsonify(dict(transaction)), 201
    except ValueError as error:
        return jsonify(error=str(error)), 400


@app.delete("/api/transactions/<int:transaction_id>")
def delete_transaction(transaction_id):
    with get_connection() as connection:
        cursor = connection.execute(
            "DELETE FROM transactions WHERE id = ?", (transaction_id,)
        )
    if cursor.rowcount == 0:
        return jsonify(error="Không tìm thấy giao dịch."), 404
    return "", 204


@app.get("/api/wallets")
def list_wallets():
    with get_connection() as connection:
        default_wallet_id(connection)
        rows = connection.execute(
            """
            SELECT w.id, w.name, w.currency, w.opening_balance, w.is_default,
                w.opening_balance
                    + COALESCE((SELECT SUM(amount) FROM transactions
                                WHERE wallet_id = w.id AND type = 'income'), 0)
                    - COALESCE((SELECT SUM(amount) FROM transactions
                                WHERE wallet_id = w.id AND type = 'expense'), 0)
                    + COALESCE((SELECT SUM(amount) FROM transfers
                                WHERE to_wallet_id = w.id), 0)
                    - COALESCE((SELECT SUM(amount) FROM transfers
                                WHERE from_wallet_id = w.id), 0) AS balance
            FROM wallets w ORDER BY w.is_default DESC, w.name COLLATE NOCASE
            """
        ).fetchall()
    return jsonify([dict(row) for row in rows])


@app.post("/api/wallets")
def create_wallet():
    payload = read_payload()
    if payload is None:
        return jsonify(error="Dữ liệu gửi lên phải là JSON."), 400
    try:
        name = valid_text(payload.get("name"), "Tên ví", 60)
        opening_balance = parse_amount(
            payload.get("opening_balance", 0), allow_zero=True
        )
        with get_connection() as connection:
            duplicate = connection.execute(
                "SELECT id FROM wallets WHERE name = ? COLLATE NOCASE", (name,)
            ).fetchone()
            if duplicate:
                raise ValueError("Tên ví đã tồn tại.")
            cursor = connection.execute(
                "INSERT INTO wallets (name, currency, opening_balance) VALUES (?, 'VND', ?)",
                (name, opening_balance),
            )
            wallet_id = cursor.lastrowid
        return jsonify({"id": wallet_id, "name": name, "currency": "VND",
                        "opening_balance": opening_balance, "balance": opening_balance,
                        "is_default": 0}), 201
    except ValueError as error:
        return jsonify(error=str(error)), 400


@app.patch("/api/wallets/<int:wallet_id>")
def update_wallet(wallet_id):
    payload = read_payload()
    if payload is None:
        return jsonify(error="Dữ liệu gửi lên phải là JSON."), 400
    try:
        with get_connection() as connection:
            wallet = connection.execute(
                "SELECT * FROM wallets WHERE id = ?", (wallet_id,)
            ).fetchone()
            if wallet is None:
                return jsonify(error="Không tìm thấy ví."), 404
            name = valid_text(payload.get("name", wallet["name"]), "Tên ví", 60)
            opening_balance = parse_amount(
                payload.get("opening_balance", wallet["opening_balance"]),
                allow_zero=True,
            )
            duplicate = connection.execute(
                "SELECT id FROM wallets WHERE name = ? COLLATE NOCASE AND id != ?",
                (name, wallet_id),
            ).fetchone()
            if duplicate:
                raise ValueError("Tên ví đã tồn tại.")
            connection.execute(
                "UPDATE wallets SET name = ?, opening_balance = ? WHERE id = ?",
                (name, opening_balance, wallet_id),
            )
            result = {
                "id": wallet_id,
                "name": name,
                "currency": wallet["currency"],
                "opening_balance": opening_balance,
                "is_default": wallet["is_default"],
                "balance": wallet_balance(connection, wallet_id),
            }
        return jsonify(result)
    except ValueError as error:
        return jsonify(error=str(error)), 400


@app.delete("/api/wallets/<int:wallet_id>")
def delete_wallet(wallet_id):
    with get_connection() as connection:
        wallet = connection.execute(
            "SELECT is_default FROM wallets WHERE id = ?", (wallet_id,)
        ).fetchone()
        if wallet is None:
            return jsonify(error="Không tìm thấy ví."), 404
        if wallet["is_default"]:
            return jsonify(error="Không thể xóa ví mặc định."), 400
        linked = connection.execute(
            """
            SELECT
                EXISTS(SELECT 1 FROM transactions WHERE wallet_id = ?) OR
                EXISTS(SELECT 1 FROM transfers WHERE from_wallet_id = ? OR to_wallet_id = ?) OR
                EXISTS(SELECT 1 FROM budgets WHERE wallet_id = ?) OR
                EXISTS(SELECT 1 FROM recurring_transactions WHERE wallet_id = ?) AS linked
            """,
            (wallet_id, wallet_id, wallet_id, wallet_id, wallet_id),
        ).fetchone()["linked"]
        if linked:
            return jsonify(error="Ví đang được sử dụng; hãy chuyển hoặc xóa dữ liệu liên quan trước."), 409
        connection.execute("DELETE FROM wallets WHERE id = ?", (wallet_id,))
    return "", 204


@app.get("/api/transfers")
def list_transfers():
    with get_connection() as connection:
        rows = connection.execute(
            """
            SELECT t.id, t.amount, t.date, t.description,
                   t.from_wallet_id, source.name AS from_wallet_name,
                   t.to_wallet_id, target.name AS to_wallet_name
            FROM transfers t
            JOIN wallets source ON source.id = t.from_wallet_id
            JOIN wallets target ON target.id = t.to_wallet_id
            ORDER BY t.date DESC, t.id DESC
            """
        ).fetchall()
    return jsonify([dict(row) for row in rows])


@app.post("/api/transfers")
def create_transfer():
    payload = read_payload()
    if payload is None:
        return jsonify(error="Dữ liệu gửi lên phải là JSON."), 400
    try:
        source_id = positive_id(payload.get("from_wallet_id"), "Ví nguồn")
        target_id = positive_id(payload.get("to_wallet_id"), "Ví nhận")
        amount = parse_amount(payload.get("amount"))
        transfer_date = parse_date(payload.get("date"))
        description = valid_text(
            payload.get("description", ""), "Ghi chú", 240, optional=True
        )
        if source_id == target_id:
            raise ValueError("Ví nguồn và ví nhận phải khác nhau.")
        with get_connection() as connection:
            if not wallet_exists(connection, source_id) or not wallet_exists(connection, target_id):
                raise ValueError("Không tìm thấy ví nguồn hoặc ví nhận.")
            if wallet_balance(connection, source_id) < amount:
                raise ValueError("Số dư ví nguồn không đủ để chuyển.")
            cursor = connection.execute(
                """
                INSERT INTO transfers (from_wallet_id, to_wallet_id, amount, date, description)
                VALUES (?, ?, ?, ?, ?)
                """,
                (source_id, target_id, amount, transfer_date.isoformat(), description),
            )
            transfer = connection.execute(
                """
                SELECT t.id, t.amount, t.date, t.description,
                       t.from_wallet_id, source.name AS from_wallet_name,
                       t.to_wallet_id, target.name AS to_wallet_name
                FROM transfers t
                JOIN wallets source ON source.id = t.from_wallet_id
                JOIN wallets target ON target.id = t.to_wallet_id
                WHERE t.id = ?
                """,
                (cursor.lastrowid,),
            ).fetchone()
        return jsonify(dict(transfer)), 201
    except ValueError as error:
        return jsonify(error=str(error)), 400


@app.delete("/api/transfers/<int:transfer_id>")
def delete_transfer(transfer_id):
    with get_connection() as connection:
        cursor = connection.execute("DELETE FROM transfers WHERE id = ?", (transfer_id,))
    if cursor.rowcount == 0:
        return jsonify(error="Không tìm thấy giao dịch chuyển tiền."), 404
    return "", 204


@app.get("/api/budgets")
def list_budgets():
    try:
        month = selected_month(request.args.get("month"))
    except ValueError as error:
        return jsonify(error=str(error)), 400
    with get_connection() as connection:
        return jsonify(budget_rows(connection, month))


@app.post("/api/budgets")
def create_budget():
    payload = read_payload()
    if payload is None:
        return jsonify(error="Dữ liệu gửi lên phải là JSON."), 400
    try:
        month = selected_month(payload.get("month"))
        category = valid_text(payload.get("category"), "Danh mục", 80)
        amount = parse_amount(payload.get("amount"))
        raw_wallet_id = payload.get("wallet_id")
        wallet_id = positive_id(raw_wallet_id, "Ví") if raw_wallet_id else None
        with get_connection() as connection:
            if wallet_id is not None and not wallet_exists(connection, wallet_id):
                raise ValueError("Không tìm thấy ví.")
            duplicate = connection.execute(
                """
                SELECT id FROM budgets
                WHERE month = ? AND category = ? COLLATE NOCASE
                    AND wallet_id IS ?
                """,
                (month, category, wallet_id),
            ).fetchone()
            if duplicate:
                raise ValueError("Ngân sách cho danh mục và ví này đã tồn tại trong tháng.")
            cursor = connection.execute(
                "INSERT INTO budgets (month, category, amount, wallet_id) VALUES (?, ?, ?, ?)",
                (month, category, amount, wallet_id),
            )
            result_id = cursor.lastrowid
            result = next(row for row in budget_rows(connection, month) if row["id"] == result_id)
        return jsonify(result), 201
    except ValueError as error:
        return jsonify(error=str(error)), 400


@app.patch("/api/budgets/<int:budget_id>")
def update_budget(budget_id):
    payload = read_payload()
    if payload is None:
        return jsonify(error="Dữ liệu gửi lên phải là JSON."), 400
    try:
        with get_connection() as connection:
            budget = connection.execute(
                "SELECT * FROM budgets WHERE id = ?", (budget_id,)
            ).fetchone()
            if budget is None:
                return jsonify(error="Không tìm thấy ngân sách."), 404
            month = selected_month(payload.get("month", budget["month"]))
            category = valid_text(payload.get("category", budget["category"]), "Danh mục", 80)
            amount = parse_amount(payload.get("amount", budget["amount"]))
            raw_wallet_id = payload.get("wallet_id", budget["wallet_id"])
            wallet_id = positive_id(raw_wallet_id, "Ví") if raw_wallet_id else None
            if wallet_id is not None and not wallet_exists(connection, wallet_id):
                raise ValueError("Không tìm thấy ví.")
            duplicate = connection.execute(
                """
                SELECT id FROM budgets
                WHERE month = ? AND category = ? COLLATE NOCASE
                    AND wallet_id IS ? AND id != ?
                """,
                (month, category, wallet_id, budget_id),
            ).fetchone()
            if duplicate:
                raise ValueError("Ngân sách cho danh mục và ví này đã tồn tại trong tháng.")
            connection.execute(
                "UPDATE budgets SET month = ?, category = ?, amount = ?, wallet_id = ? WHERE id = ?",
                (month, category, amount, wallet_id, budget_id),
            )
            result = next(row for row in budget_rows(connection, month) if row["id"] == budget_id)
        return jsonify(result)
    except ValueError as error:
        return jsonify(error=str(error)), 400


@app.delete("/api/budgets/<int:budget_id>")
def delete_budget(budget_id):
    with get_connection() as connection:
        cursor = connection.execute("DELETE FROM budgets WHERE id = ?", (budget_id,))
    if cursor.rowcount == 0:
        return jsonify(error="Không tìm thấy ngân sách."), 404
    return "", 204


@app.get("/api/goals")
def list_goals():
    with get_connection() as connection:
        rows = connection.execute(
            "SELECT * FROM saving_goals ORDER BY created_at DESC, id DESC"
        ).fetchall()
    return jsonify(
        [
            {
                **dict(row),
                "remaining": max(0, row["target_amount"] - row["current_amount"]),
                "progress": min(100, row["current_amount"] / row["target_amount"] * 100),
                "completed": row["current_amount"] >= row["target_amount"],
            }
            for row in rows
        ]
    )


@app.post("/api/goals")
def create_goal():
    payload = read_payload()
    if payload is None:
        return jsonify(error="Dữ liệu gửi lên phải là JSON."), 400
    try:
        name = valid_text(payload.get("name"), "Tên mục tiêu", 80)
        target = parse_amount(payload.get("target_amount"))
        current = parse_amount(payload.get("current_amount", 0), allow_zero=True)
        target_date = parse_date(payload.get("target_date"), optional=True)
        with get_connection() as connection:
            cursor = connection.execute(
                """
                INSERT INTO saving_goals (name, target_amount, current_amount, target_date)
                VALUES (?, ?, ?, ?)
                """,
                (name, target, current, target_date.isoformat() if target_date else None),
            )
            row = connection.execute(
                "SELECT * FROM saving_goals WHERE id = ?", (cursor.lastrowid,)
            ).fetchone()
        return jsonify(
            {**dict(row), "remaining": max(0, target - current),
             "progress": min(100, current / target * 100), "completed": current >= target}
        ), 201
    except ValueError as error:
        return jsonify(error=str(error)), 400


@app.patch("/api/goals/<int:goal_id>")
def update_goal(goal_id):
    payload = read_payload()
    if payload is None:
        return jsonify(error="Dữ liệu gửi lên phải là JSON."), 400
    try:
        with get_connection() as connection:
            goal = connection.execute(
                "SELECT * FROM saving_goals WHERE id = ?", (goal_id,)
            ).fetchone()
            if goal is None:
                return jsonify(error="Không tìm thấy mục tiêu."), 404
            name = valid_text(payload.get("name", goal["name"]), "Tên mục tiêu", 80)
            target = parse_amount(payload.get("target_amount", goal["target_amount"]))
            current = parse_amount(
                payload.get("current_amount", goal["current_amount"]),
                allow_zero=True,
            )
            raw_target_date = payload.get("target_date", goal["target_date"])
            target_date = parse_date(raw_target_date, optional=True)
            connection.execute(
                """
                UPDATE saving_goals
                SET name = ?, target_amount = ?, current_amount = ?, target_date = ?
                WHERE id = ?
                """,
                (name, target, current, target_date.isoformat() if target_date else None, goal_id),
            )
            result = {
                "id": goal_id, "name": name, "target_amount": target,
                "current_amount": current,
                "target_date": target_date.isoformat() if target_date else None,
                "remaining": max(0, target - current),
                "progress": min(100, current / target * 100),
                "completed": current >= target,
            }
        return jsonify(result)
    except ValueError as error:
        return jsonify(error=str(error)), 400


@app.delete("/api/goals/<int:goal_id>")
def delete_goal(goal_id):
    with get_connection() as connection:
        cursor = connection.execute("DELETE FROM saving_goals WHERE id = ?", (goal_id,))
    if cursor.rowcount == 0:
        return jsonify(error="Không tìm thấy mục tiêu."), 404
    return "", 204


@app.get("/api/recurring")
def list_recurring():
    with get_connection() as connection:
        rows = connection.execute(
            """
            SELECT r.*, w.name AS wallet_name
            FROM recurring_transactions r JOIN wallets w ON w.id = r.wallet_id
            ORDER BY r.active DESC, r.next_date
            """
        ).fetchall()
    return jsonify([dict(row) for row in rows])


@app.post("/api/recurring")
def create_recurring():
    payload = read_payload()
    if payload is None:
        return jsonify(error="Dữ liệu gửi lên phải là JSON."), 400
    try:
        transaction_type = payload.get("type")
        if transaction_type not in ("income", "expense"):
            raise ValueError("Loại giao dịch phải là thu nhập hoặc chi tiêu.")
        amount = parse_amount(payload.get("amount"))
        category = valid_text(payload.get("category"), "Danh mục", 80)
        description = valid_text(
            payload.get("description", ""), "Ghi chú", 240, optional=True
        )
        wallet_id = positive_id(payload.get("wallet_id"), "Ví")
        frequency = payload.get("frequency")
        if frequency not in ("weekly", "monthly", "yearly"):
            raise ValueError("Chu kỳ phải là hàng tuần, hàng tháng hoặc hàng năm.")
        next_date = parse_date(payload.get("next_date"))
        with get_connection() as connection:
            if not wallet_exists(connection, wallet_id):
                raise ValueError("Không tìm thấy ví.")
            cursor = connection.execute(
                """
                INSERT INTO recurring_transactions
                    (type, amount, category, description, wallet_id, frequency, next_date)
                VALUES (?, ?, ?, ?, ?, ?, ?)
                """,
                (transaction_type, amount, category, description, wallet_id,
                 frequency, next_date.isoformat()),
            )
            result = connection.execute(
                """
                SELECT r.*, w.name AS wallet_name
                FROM recurring_transactions r JOIN wallets w ON w.id = r.wallet_id
                WHERE r.id = ?
                """,
                (cursor.lastrowid,),
            ).fetchone()
        return jsonify(dict(result)), 201
    except ValueError as error:
        return jsonify(error=str(error)), 400


@app.patch("/api/recurring/<int:recurring_id>")
def update_recurring(recurring_id):
    payload = read_payload()
    if payload is None:
        return jsonify(error="Dữ liệu gửi lên phải là JSON."), 400
    try:
        with get_connection() as connection:
            row = connection.execute(
                "SELECT * FROM recurring_transactions WHERE id = ?", (recurring_id,)
            ).fetchone()
            if row is None:
                return jsonify(error="Không tìm thấy khoản định kỳ."), 404
            transaction_type = payload.get("type", row["type"])
            if transaction_type not in ("income", "expense"):
                raise ValueError("Loại giao dịch phải là thu nhập hoặc chi tiêu.")
            amount = parse_amount(payload.get("amount", row["amount"]))
            category = valid_text(payload.get("category", row["category"]), "Danh mục", 80)
            description = valid_text(
                payload.get("description", row["description"]), "Ghi chú", 240,
                optional=True,
            )
            wallet_id = positive_id(payload.get("wallet_id", row["wallet_id"]), "Ví")
            frequency = payload.get("frequency", row["frequency"])
            if frequency not in ("weekly", "monthly", "yearly"):
                raise ValueError("Chu kỳ không hợp lệ.")
            next_date = parse_date(payload.get("next_date", row["next_date"]))
            active = payload.get("active", row["active"])
            if active not in (True, False, 0, 1):
                raise ValueError("Trạng thái không hợp lệ.")
            if not wallet_exists(connection, wallet_id):
                raise ValueError("Không tìm thấy ví.")
            connection.execute(
                """
                UPDATE recurring_transactions
                SET type = ?, amount = ?, category = ?, description = ?, wallet_id = ?,
                    frequency = ?, next_date = ?, active = ?
                WHERE id = ?
                """,
                (transaction_type, amount, category, description, wallet_id, frequency,
                 next_date.isoformat(), int(active), recurring_id),
            )
            result = connection.execute(
                """
                SELECT r.*, w.name AS wallet_name
                FROM recurring_transactions r JOIN wallets w ON w.id = r.wallet_id
                WHERE r.id = ?
                """,
                (recurring_id,),
            ).fetchone()
        return jsonify(dict(result))
    except ValueError as error:
        return jsonify(error=str(error)), 400


@app.delete("/api/recurring/<int:recurring_id>")
def delete_recurring(recurring_id):
    with get_connection() as connection:
        cursor = connection.execute(
            "DELETE FROM recurring_transactions WHERE id = ?", (recurring_id,)
        )
    if cursor.rowcount == 0:
        return jsonify(error="Không tìm thấy khoản định kỳ."), 404
    return "", 204


@app.post("/api/recurring/process")
def process_recurring():
    today = date.today()
    processed = 0
    with get_connection() as connection:
        rules = connection.execute(
            """
            SELECT * FROM recurring_transactions
            WHERE active = 1 AND next_date <= ?
            ORDER BY next_date, id
            """,
            (today.isoformat(),),
        ).fetchall()
        for rule in rules:
            due_date = date.fromisoformat(rule["next_date"])
            for _ in range(100):
                if due_date > today:
                    break
                connection.execute(
                    """
                    INSERT OR IGNORE INTO transactions
                        (type, amount, category, description, date, wallet_id,
                         recurring_id, recurring_date)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    (rule["type"], rule["amount"], rule["category"], rule["description"],
                     due_date.isoformat(), rule["wallet_id"], rule["id"],
                     due_date.isoformat()),
                )
                processed += connection.execute("SELECT changes()").fetchone()[0]
                due_date = next_due_date(due_date, rule["frequency"])
            connection.execute(
                "UPDATE recurring_transactions SET next_date = ? WHERE id = ?",
                (due_date.isoformat(), rule["id"]),
            )
    return jsonify(processed=processed)


@app.get("/api/analytics")
def get_analytics():
    try:
        month = selected_month(request.args.get("month"))
    except ValueError as error:
        return jsonify(error=str(error)), 400
    previous_month = month_shift(month, -1)
    month_keys = [month_shift(month, offset) for offset in range(-5, 1)]
    with get_connection() as connection:
        totals = month_totals(connection, month)
        previous = month_totals(connection, previous_month)
        trend = []
        for month_key in month_keys:
            month_data = month_totals(connection, month_key)
            trend.append({"month": month_key, **month_data})
        categories = [
            dict(row)
            for row in connection.execute(
                """
                SELECT category, SUM(amount) AS amount
                FROM transactions
                WHERE type = 'expense' AND substr(date, 1, 7) = ?
                GROUP BY category ORDER BY amount DESC
                """,
                (month,),
            ).fetchall()
        ]
        budgets = budget_rows(connection, month)
        spent_against_budgets = sum(row["spent"] for row in budgets)
        budget_amount = sum(row["amount"] for row in budgets)
        has_transactions = connection.execute(
            "SELECT EXISTS(SELECT 1 FROM transactions WHERE substr(date, 1, 7) = ?) AS present",
            (month,),
        ).fetchone()["present"]

    savings_rate = (
        totals["net"] / totals["income"] if totals["income"] > 0 else None
    )
    savings_points = (
        min(50, max(0, savings_rate / 0.20 * 50))
        if savings_rate is not None
        else 0
    )
    budget_points = None
    score = None
    if not has_transactions:
        score = None
    elif budget_amount > 0:
        usage = spent_against_budgets / budget_amount
        budget_points = 50 * min(1, max(0, (1 - usage) / 0.20))
        score = round(savings_points + budget_points)
    elif savings_rate is not None:
        score = round(savings_points / 50 * 100)
    return jsonify(
        {
            "month": month,
            "totals": totals,
            "previous": previous,
            "change": {
                "income": totals["income"] - previous["income"],
                "expenses": totals["expenses"] - previous["expenses"],
                "net": totals["net"] - previous["net"],
            },
            "savings_rate": savings_rate,
            "monthly": trend,
            "categories": categories,
            "budgets": budgets,
            "health": {
                "score": score,
                "savings_points": round(savings_points),
                "budget_points": round(budget_points) if budget_points is not None else None,
                "has_budget_data": budget_amount > 0,
                "has_transactions": bool(has_transactions),
                "method": "Tỷ lệ tiết kiệm mục tiêu 20%; nếu có ngân sách, tính thêm mức sử dụng ngân sách (100 điểm chia đều).",
            },
        }
    )


def safe_csv_cell(value):
    text = str(value if value is not None else "")
    return f"'{text}" if text.startswith(("=", "+", "-", "@", "\t", "\r")) else text


@app.get("/api/export.csv")
def export_csv():
    with get_connection() as connection:
        rows = connection.execute(
            """
            SELECT t.type, t.amount, t.category, t.date, t.description, w.name AS wallet
            FROM transactions t JOIN wallets w ON w.id = t.wallet_id
            ORDER BY t.date, t.id
            """
        ).fetchall()
    output = io.StringIO(newline="")
    writer = csv.writer(output)
    writer.writerow(["type", "amount", "category", "date", "description", "wallet"])
    for row in rows:
        writer.writerow(
            [
                safe_csv_cell(row["type"]),
                row["amount"],
                safe_csv_cell(row["category"]),
                row["date"],
                safe_csv_cell(row["description"]),
                safe_csv_cell(row["wallet"]),
            ]
        )
    return Response(
        "\ufeff" + output.getvalue(),
        mimetype="text/csv; charset=utf-8",
        headers={"Content-Disposition": 'attachment; filename="finora-transactions.csv"'},
    )


@app.post("/api/import.csv")
def import_csv():
    raw = request.get_data(cache=False)
    if len(raw) > MAX_IMPORT_BYTES:
        return jsonify(error="Tệp CSV vượt quá giới hạn 1 MB."), 413
    try:
        content = raw.decode("utf-8-sig")
        reader = csv.DictReader(io.StringIO(content, newline=""))
        required = {"type", "amount", "category", "date"}
        if not reader.fieldnames or not required.issubset(set(reader.fieldnames)):
            raise ValueError("CSV cần có các cột type, amount, category, date.")
        rows = []
        for row_number, row in enumerate(reader, start=2):
            if row_number > MAX_IMPORT_ROWS + 1:
                raise ValueError(f"CSV chỉ được tối đa {MAX_IMPORT_ROWS} dòng.")
            transaction_type = row.get("type", "").strip()
            if transaction_type not in ("income", "expense"):
                raise ValueError(f"Dòng {row_number}: loại giao dịch không hợp lệ.")
            amount = parse_amount(row.get("amount"))
            category = valid_text(row.get("category"), "Danh mục", 80)
            transaction_date = parse_date(row.get("date"))
            description = valid_text(
                row.get("description", ""), "Ghi chú", 240, optional=True
            )
            wallet_name = valid_text(
                row.get("wallet", ""), "Tên ví", 60, optional=True
            )
            rows.append(
                {
                    "type": transaction_type,
                    "amount": amount,
                    "category": category,
                    "date": transaction_date.isoformat(),
                    "description": description,
                    "wallet": wallet_name,
                    "line": row_number,
                }
            )
        with get_connection() as connection:
            default_id = default_wallet_id(connection)
            wallet_map = {
                row["name"].casefold(): row["id"]
                for row in connection.execute("SELECT id, name FROM wallets").fetchall()
            }
            prepared = []
            for row in rows:
                wallet_id = (
                    wallet_map.get(row["wallet"].casefold())
                    if row["wallet"]
                    else default_id
                )
                if wallet_id is None:
                    raise ValueError(
                        f"Dòng {row['line']}: không tìm thấy ví “{row['wallet']}”."
                    )
                prepared.append((row, wallet_id))
            connection.executemany(
                """
                INSERT INTO transactions (type, amount, category, description, date, wallet_id)
                VALUES (?, ?, ?, ?, ?, ?)
                """,
                [
                    (row["type"], row["amount"], row["category"], row["description"],
                     row["date"], wallet_id)
                    for row, wallet_id in prepared
                ],
            )
        return jsonify(imported=len(rows)), 201
    except (UnicodeDecodeError, csv.Error, ValueError) as error:
        return jsonify(error=str(error)), 400


if __name__ == "__main__":
    serve(app, host="0.0.0.0", port=int(os.environ.get("PORT", "5000")))

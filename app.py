import os
from datetime import date
from math import isfinite

from flask import Flask, jsonify, render_template, request
from waitress import serve

from algorithms.sorting import merge_sort
from database import get_connection, initialize_database

app = Flask(__name__)
initialize_database()


@app.get("/")
def index():
    return render_template("index.html")


@app.get("/api/transactions")
def list_transactions():
    with get_connection() as connection:
        transactions = [
            dict(row)
            for row in connection.execute(
                "SELECT id, type, amount, category, description, date "
                "FROM transactions"
            ).fetchall()
        ]
    sorted_transactions = merge_sort(
        transactions,
        key=lambda item: (item["date"], item["id"]),
        reverse=True,
    )
    return jsonify(sorted_transactions)


@app.post("/api/transactions")
def create_transaction():
    payload = request.get_json(silent=True)
    if not isinstance(payload, dict):
        return jsonify(error="Dữ liệu gửi lên phải là JSON."), 400

    transaction_type = payload.get("type")
    category = payload.get("category")
    description = payload.get("description", "")
    transaction_date = payload.get("date")

    try:
        amount = float(payload.get("amount"))
    except (TypeError, ValueError):
        return jsonify(error="Số tiền phải là một số dương."), 400

    if transaction_type not in ("income", "expense"):
        return jsonify(error="Loại giao dịch phải là thu nhập hoặc chi tiêu."), 400
    if not isfinite(amount) or amount <= 0:
        return jsonify(error="Số tiền phải lớn hơn 0."), 400
    if not isinstance(category, str) or not category.strip() or len(category.strip()) > 80:
        return jsonify(error="Danh mục phải từ 1 đến 80 ký tự."), 400
    if not isinstance(description, str) or len(description) > 240:
        return jsonify(error="Ghi chú không được vượt quá 240 ký tự."), 400
    try:
        date.fromisoformat(transaction_date)
    except (TypeError, ValueError):
        return jsonify(error="Ngày phải đúng định dạng YYYY-MM-DD."), 400

    with get_connection() as connection:
        cursor = connection.execute(
            "INSERT INTO transactions (type, amount, category, description, date) "
            "VALUES (?, ?, ?, ?, ?)",
            (
                transaction_type,
                amount,
                category.strip(),
                description.strip(),
                transaction_date,
            ),
        )
        transaction = connection.execute(
            "SELECT id, type, amount, category, description, date "
            "FROM transactions WHERE id = ?",
            (cursor.lastrowid,),
        ).fetchone()
    return jsonify(dict(transaction)), 201


@app.delete("/api/transactions/<int:transaction_id>")
def delete_transaction(transaction_id):
    with get_connection() as connection:
        cursor = connection.execute(
            "DELETE FROM transactions WHERE id = ?", (transaction_id,)
        )
    if cursor.rowcount == 0:
        return jsonify(error="Không tìm thấy giao dịch."), 404
    return "", 204


if __name__ == "__main__":
    serve(app, host="0.0.0.0", port=int(os.environ.get("PORT", "5000")))

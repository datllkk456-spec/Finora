const locale = "vi-VN";
const currency = new Intl.NumberFormat(locale, {
  style: "currency",
  currency: "VND",
  maximumFractionDigits: 0,
});
const chartCurrency = new Intl.NumberFormat(locale, {
  style: "currency",
  currency: "VND",
  notation: "compact",
  maximumFractionDigits: 1,
});

const form = document.querySelector("#transaction-form");
const formMessage = document.querySelector("#form-message");
const transactionList = document.querySelector("#transaction-list");
const emptyState = document.querySelector("#empty-state");
let chart;
let transactions = [];

document.querySelector("#today-label").textContent = new Intl.DateTimeFormat(
  locale,
  { day: "numeric", month: "long", year: "numeric" },
).format(new Date());
document.querySelector("#date").value = new Date().toISOString().slice(0, 10);

document.querySelectorAll(".type-button").forEach((button) => {
  button.addEventListener("click", () => {
    const type = button.dataset.type;
    document.querySelectorAll(".type-button").forEach((option) => {
      option.classList.toggle("selected", option === button);
      option.setAttribute("aria-pressed", String(option === button));
    });
    button.closest(".type-switch").dataset.type = type;
    form.elements.type.value = type;
  });
});

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  formMessage.textContent = "";
  formMessage.classList.remove("success");
  const fields = new FormData(form);
  const payload = Object.fromEntries(fields.entries());
  payload.amount = Number(payload.amount);

  try {
    const response = await fetch("/api/transactions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || "Không thể lưu giao dịch.");

    form.elements.amount.value = "";
    form.elements.category.value = "";
    form.elements.description.value = "";
    formMessage.textContent = "Đã lưu giao dịch.";
    formMessage.classList.add("success");
    await loadTransactions();
  } catch (error) {
    formMessage.textContent = error.message;
  }
});

transactionList.addEventListener("click", async (event) => {
  const button = event.target.closest("[data-delete-id]");
  if (!button) return;
  button.disabled = true;
  try {
    const response = await fetch(`/api/transactions/${button.dataset.deleteId}`, {
      method: "DELETE",
    });
    if (!response.ok) {
      const result = await response.json();
      throw new Error(result.error || "Không thể xóa giao dịch.");
    }
    await loadTransactions();
  } catch (error) {
    button.disabled = false;
    formMessage.classList.remove("success");
    formMessage.textContent = error.message;
  }
});

async function loadTransactions() {
  const response = await fetch("/api/transactions");
  if (!response.ok) throw new Error("Không thể tải danh sách giao dịch.");
  transactions = await response.json();
  renderSummary();
  renderTransactions();
  renderChart();
}

function renderSummary() {
  const income = transactions
    .filter((item) => item.type === "income")
    .reduce((sum, item) => sum + item.amount, 0);
  const expenses = transactions
    .filter((item) => item.type === "expense")
    .reduce((sum, item) => sum + item.amount, 0);
  document.querySelector("#balance").textContent = currency.format(income - expenses);
  document.querySelector("#income").textContent = currency.format(income);
  document.querySelector("#expenses").textContent = currency.format(expenses);
  document.querySelector("#transaction-count").textContent = transactions.length;
  document.querySelector("#entry-count").textContent =
    `${transactions.length} giao dịch`;
}

function renderTransactions() {
  transactionList.replaceChildren();
  emptyState.hidden = transactions.length > 0;
  for (const item of transactions) {
    const row = document.createElement("tr");
    const sign = item.type === "income" ? "+" : "−";
    const typeLabel = item.type === "income" ? "Thu nhập" : "Chi tiêu";
    const typeIcon = item.type === "income"
      ? '<path d="M12 19V5m-6 6 6-6 6 6"/>'
      : '<path d="M12 5v14m6-6-6 6-6-6"/>';
    row.innerHTML = `
      <td><div class="transaction-name ${item.type}">
        <span class="transaction-icon" aria-hidden="true"><svg viewBox="0 0 24 24">${typeIcon}</svg></span>
        <span class="transaction-copy">
          <span class="transaction-title">${escapeHtml(item.description || item.category)}</span>
          <span class="transaction-meta">${typeLabel} · ${escapeHtml(item.category)}</span>
        </span>
      </div></td>
      <td data-label="Ngày">${formatDate(item.date)}</td>
      <td class="amount-cell ${item.type}" data-label="Số tiền">${sign}${currency.format(item.amount)}</td>
      <td><button class="delete-button" type="button" data-delete-id="${item.id}" aria-label="Xóa giao dịch ${escapeHtml(item.category)}" title="Xóa giao dịch"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16M9 7V4h6v3m3 0-.8 13H6.8L6 7m4 3v6m4-6v6"/></svg></button></td>`;
    transactionList.append(row);
  }
}

function renderChart() {
  const months = [];
  const monthKeys = [];
  const now = new Date();
  for (let offset = 5; offset >= 0; offset -= 1) {
    const month = new Date(now.getFullYear(), now.getMonth() - offset, 1);
    monthKeys.push(`${month.getFullYear()}-${String(month.getMonth() + 1).padStart(2, "0")}`);
    months.push(`T${month.getMonth() + 1}`);
  }
  const sums = (type) => monthKeys.map((monthKey) =>
    transactions
      .filter((item) => item.type === type && item.date.slice(0, 7) === monthKey)
      .reduce((total, item) => total + item.amount, 0),
  );

  if (!window.Chart) return;
  if (chart) chart.destroy();
  chart = new Chart(document.querySelector("#cashflow-chart"), {
    type: "bar",
    data: {
      labels: months,
      datasets: [
        { label: "Thu nhập", data: sums("income"), backgroundColor: "#438565", borderRadius: 4, maxBarThickness: 24 },
        { label: "Chi tiêu", data: sums("expense"), backgroundColor: "#ce8872", borderRadius: 4, maxBarThickness: 24 },
      ],
    },
    options: {
      maintainAspectRatio: false,
      animation: { duration: 500, easing: "easeOutQuart" },
      interaction: { mode: "index", intersect: false },
      plugins: {
        legend: { display: false },
        tooltip: {
          padding: 11,
          displayColors: true,
          callbacks: { label: (context) => ` ${currency.format(context.parsed.y)}` },
        },
      },
      scales: {
        x: {
          grid: { display: false },
          border: { display: false },
          ticks: { color: "#77867d", font: { family: "DM Sans", size: 11 }, padding: 8 },
        },
        y: {
          beginAtZero: true,
          grid: { color: "#edf1ed", drawTicks: false },
          border: { display: false },
          ticks: {
            color: "#8a978f",
            padding: 10,
            maxTicksLimit: 5,
            font: { family: "DM Sans", size: 10 },
            callback: (value) => chartCurrency.format(value),
          },
        },
      },
    },
  });
}

function formatDate(value) {
  return new Intl.DateTimeFormat(locale, {
    month: "short",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  }).format(new Date(`${value}T00:00:00Z`));
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (character) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  })[character]);
}

loadTransactions().catch((error) => {
  formMessage.classList.remove("success");
  formMessage.textContent = error.message;
});

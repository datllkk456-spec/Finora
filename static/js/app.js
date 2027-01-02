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
  maximumFractionDigits: 0,
});
const prefersReducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

const form = document.querySelector("#transaction-form");
const formMessage = document.querySelector("#form-message");
const transactionList = document.querySelector("#transaction-list");
const emptyState = document.querySelector("#empty-state");
const chartEmptyState = document.querySelector("#chart-empty");
let chart;
let transactions = [];
let wallets = [];

const themeToggle = document.querySelector("#theme-toggle");
const savedTheme = localStorage.getItem("finora-theme");
const preferredTheme = window.matchMedia("(prefers-color-scheme: dark)").matches
  ? "dark"
  : "light";

function applyTheme(theme) {
  document.documentElement.dataset.theme = theme;
  themeToggle?.setAttribute(
    "aria-label",
    theme === "dark"
      ? "Chuyển sang giao diện sáng"
      : "Chuyển sang giao diện tối",
  );
  if (chart) renderChart();
}

applyTheme(savedTheme === "dark" || savedTheme === "light" ? savedTheme : preferredTheme);

themeToggle?.addEventListener("click", () => {
  const nextTheme =
    document.documentElement.dataset.theme === "dark" ? "light" : "dark";
  localStorage.setItem("finora-theme", nextTheme);
  applyTheme(nextTheme);
});

document.querySelector("#today-label").textContent = new Intl.DateTimeFormat(
  locale,
  { day: "numeric", month: "long", year: "numeric" },
).format(new Date());
document.querySelector("#date").value = new Date().toISOString().slice(0, 10);
document.querySelector("#transfer-date").value = new Date().toISOString().slice(0, 10);
document.querySelector("#recurring-next").value = new Date().toISOString().slice(0, 10);
const currentMonth = new Date().toISOString().slice(0, 7);
document.querySelector("#budget-month").value = currentMonth;
document.querySelector("#analytics-month").value = currentMonth;

const mobileMenu = document.querySelector(".mobile-menu");
const sidebar = document.querySelector(".sidebar");
const pagePaths = {
  "/": "dashboard",
  "/transactions": "transactions",
  "/wallets": "wallets",
  "/budgets": "budgets",
  "/goals": "goals",
  "/recurring": "recurring",
  "/analytics": "analytics",
};
const pageTitles = {
  dashboard: "Tổng quan",
  transactions: "Giao dịch",
  wallets: "Ví tiền",
  budgets: "Ngân sách",
  goals: "Mục tiêu tiết kiệm",
  recurring: "Giao dịch định kỳ",
  analytics: "Phân tích",
};
const currentPage = pagePaths[window.location.pathname.replace(/\/+$/, "") || "/"];
document.querySelector("main").dataset.currentPage = currentPage;
document.querySelector(".topbar-kicker").textContent = pageTitles[currentPage];
document.title = `Finora — ${pageTitles[currentPage]}`;
document.querySelectorAll("[data-page-root]").forEach((section) => {
  section.hidden = section.dataset.pageRoot !== currentPage;
});
document.querySelectorAll(".nav-link").forEach((link) => {
  const active = link.pathname === window.location.pathname;
  link.classList.toggle("active", active);
  if (active) link.setAttribute("aria-current", "page");
  else link.removeAttribute("aria-current");
});

mobileMenu?.addEventListener("click", () => {
  const isOpen = sidebar.classList.toggle("open");
  mobileMenu.setAttribute("aria-expanded", String(isOpen));
});
document.querySelectorAll(".nav-link").forEach((link) => {
  link.addEventListener("click", () => {
    sidebar.classList.remove("open");
    mobileMenu?.setAttribute("aria-expanded", "false");
  });
});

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
  const submit = form.querySelector('[type="submit"]');
  if (submit.disabled) return;
  formMessage.textContent = "";
  formMessage.classList.remove("success");
  const fields = new FormData(form);
  const payload = Object.fromEntries(fields.entries());
  payload.amount = Number(payload.amount);

  try {
    await runButtonAction(submit, async () => {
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
      await loadTransactions();
    });
    formMessage.textContent = "Đã lưu giao dịch.";
    formMessage.classList.add("success");
  } catch (error) {
    formMessage.textContent = error.message;
  }
});

transactionList.addEventListener("click", async (event) => {
  const button = event.target.closest("[data-delete-id]");
  if (!button || button.disabled) return;
  formMessage.textContent = "";
  formMessage.classList.remove("success");
  try {
    await runButtonAction(button, async () => {
      const response = await fetch(`/api/transactions/${button.dataset.deleteId}`, {
        method: "DELETE",
      });
      if (!response.ok) {
        const result = await response.json();
        throw new Error(result.error || "Không thể xóa giao dịch.");
      }
      await loadTransactions();
    });
    formMessage.textContent = "Đã xóa giao dịch.";
    formMessage.classList.add("success");
  } catch (error) {
    formMessage.classList.remove("success");
    formMessage.textContent = error.message;
  }
});

async function loadTransactions() {
  const [walletResponse, transactionResponse] = await Promise.all([
    fetch("/api/wallets"),
    fetch("/api/transactions"),
  ]);
  if (!walletResponse.ok || !transactionResponse.ok) {
    throw new Error("Không thể tải dữ liệu tài chính.");
  }
  wallets = await walletResponse.json();
  transactions = await transactionResponse.json();
  renderWalletChoices();
  renderSummary();
  renderTransactions();
  renderChart();
  await Promise.all([loadWallets(), loadBudgets(), loadGoals(), loadRecurring(), loadAnalytics()]);
}

function renderSummary() {
  const income = transactions
    .filter((item) => item.type === "income")
    .reduce((sum, item) => sum + item.amount, 0);
  const expenses = transactions
    .filter((item) => item.type === "expense")
    .reduce((sum, item) => sum + item.amount, 0);
  document.querySelector("#balance").textContent = currency.format(
    wallets.reduce((total, wallet) => total + wallet.balance, 0),
  );
  document.querySelector("#income").textContent = currency.format(income);
  document.querySelector("#expenses").textContent = currency.format(expenses);
  document.querySelector("#transaction-count").textContent = transactions.length;
  document.querySelector("#entry-count").textContent =
    `${transactions.length} giao dịch`;
  const balanceStatus = document.querySelector("#balance-status");
  if (balanceStatus) {
    balanceStatus.textContent = transactions.length === 0
      ? "Chưa có dữ liệu giao dịch"
      : income >= expenses
        ? "Thu nhập đang cao hơn chi tiêu"
        : "Chi tiêu đang cao hơn thu nhập";
  }
}

function renderTransactions() {
  transactionList.replaceChildren();
  emptyState.hidden = transactions.length > 0;
  for (const item of transactions) {
    const row = document.createElement("tr");
    const sign = item.type === "income" ? "+" : "−";
    const typeLabel = item.type === "income" ? "Thu nhập" : "Chi tiêu";
    row.innerHTML = `
      <td>
        <div class="transaction-name ${item.type}">
          <span class="transaction-copy">
            <span class="transaction-title">${escapeHtml(item.description || item.category)}</span>
            <span class="transaction-meta">${typeLabel}</span>
          </span>
        </div>
      </td>
      <td data-label="Danh mục">${escapeHtml(item.category)}</td>
      <td data-label="Ngày">${formatDate(item.date)}</td>
      <td class="amount-cell ${item.type}" data-label="Số tiền">${sign}${currency.format(item.amount)}</td>
      <td><button class="ui-button ui-button--ghost ui-button--destructive ui-button--icon delete-button" type="button" data-delete-id="${item.id}" aria-label="Xóa giao dịch ${escapeHtml(item.category)}" title="Xóa giao dịch"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16M9 7V4h6v3m3 0-.8 13H6.8L6 7m4 3v6m4-6v6"/></svg></button></td>`;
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
  const incomeSums = sums("income");
  const expenseSums = sums("expense");
  const hasCashflow = incomeSums.some((amount) => amount > 0)
    || expenseSums.some((amount) => amount > 0);
  chartEmptyState.hidden = hasCashflow;

  if (!window.Chart) return;
  if (chart) chart.destroy();
  const styles = getComputedStyle(document.documentElement);
  const forest = styles.getPropertyValue("--forest").trim();
  const coral = styles.getPropertyValue("--coral").trim();
  const muted = styles.getPropertyValue("--muted").trim();
  const line = styles.getPropertyValue("--line").trim();
  const surface = styles.getPropertyValue("--surface").trim();
  chart = new Chart(document.querySelector("#cashflow-chart"), {
    type: "bar",
    data: {
      labels: months,
      datasets: [
        { label: "Thu nhập", data: incomeSums, backgroundColor: forest, borderRadius: 4, borderSkipped: false, maxBarThickness: 18 },
        { label: "Chi tiêu", data: expenseSums, backgroundColor: coral, borderRadius: 4, borderSkipped: false, maxBarThickness: 18 },
      ],
    },
    options: {
      maintainAspectRatio: false,
      animation: { duration: prefersReducedMotion ? 0 : 500, easing: "easeOutQuart" },
      interaction: { mode: "index", intersect: false },
      plugins: {
        legend: { display: false },
        tooltip: {
          padding: 10,
          displayColors: true,
          backgroundColor: surface,
          titleColor: styles.getPropertyValue("--ink").trim(),
          bodyColor: muted,
          borderColor: line,
          borderWidth: 1,
          callbacks: { label: (context) => ` ${context.dataset.label}: ${currency.format(context.parsed.y)}` },
        },
      },
      scales: {
        x: {
          grid: { display: false },
          border: { display: false },
          ticks: { color: muted, font: { family: "DM Sans", size: 12, weight: "700" }, padding: 8 },
        },
        y: {
          beginAtZero: true,
          max: hasCashflow ? undefined : 1,
          grid: { display: hasCashflow, color: line, drawTicks: false },
          border: { display: false },
          ticks: {
            display: hasCashflow,
            color: muted,
            padding: 10,
            stepSize: hasCashflow ? undefined : 1,
            maxTicksLimit: 5,
            font: { family: "DM Sans", size: 12 },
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

requestJson("/api/recurring/process", { method: "POST" })
  .then(loadTransactions)
  .catch((error) => {
  formMessage.classList.remove("success");
  formMessage.textContent = error.message;
});

async function requestJson(path, options = {}) {
  const response = await fetch(path, {
    ...options,
    headers: options.body instanceof FormData
      ? options.headers
      : { "Content-Type": "application/json", ...options.headers },
  });
  if (response.status === 204) return null;
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || "Không thể hoàn tất thao tác.");
  return result;
}

const buttonStateTimers = new WeakMap();

function setButtonState(button, state) {
  const timer = buttonStateTimers.get(button);
  if (timer) window.clearTimeout(timer);

  if (state === "idle") {
    delete button.dataset.state;
    button.classList.remove("ui-button--loading", "ui-button--success");
    button.disabled = false;
    button.removeAttribute("aria-busy");
    buttonStateTimers.delete(button);
    return;
  }

  button.dataset.state = state;
  button.classList.toggle("ui-button--loading", state === "loading");
  button.classList.toggle("ui-button--success", state === "success");
  button.disabled = true;
  if (state === "loading") {
    button.setAttribute("aria-busy", "true");
    return;
  }

  button.removeAttribute("aria-busy");
  buttonStateTimers.set(button, window.setTimeout(() => {
    setButtonState(button, "idle");
  }, 900));
}

async function runButtonAction(button, action) {
  if (!button || button.disabled) return false;
  setButtonState(button, "loading");
  try {
    await action();
    setButtonState(button, "success");
    return true;
  } catch (error) {
    setButtonState(button, "idle");
    throw error;
  }
}

function payloadFrom(formElement) {
  const payload = Object.fromEntries(new FormData(formElement).entries());
  for (const key of ["amount", "opening_balance", "target_amount", "current_amount"]) {
    if (payload[key] !== undefined && payload[key] !== "") payload[key] = Number(payload[key]);
  }
  if (payload.wallet_id === "") payload.wallet_id = null;
  if (formElement.id === "budget-form") {
    payload.month = document.querySelector("#budget-month").value || currentMonth;
  }
  return payload;
}

function showFinanceMessage(message, success = false) {
  formMessage.textContent = message;
  formMessage.classList.toggle("success", success);
}

function renderWalletChoices() {
  const selects = [
    ["#transaction-wallet", false],
    ["#transfer-source", false],
    ["#transfer-target", false],
    ["#budget-wallet", true],
    ["#recurring-wallet", false],
  ];
  for (const [selector, allowAll] of selects) {
    const select = document.querySelector(selector);
    const previous = select.value;
    select.replaceChildren();
    if (allowAll) select.add(new Option("Tất cả ví", ""));
    for (const wallet of wallets) {
      select.add(new Option(`${wallet.name} · ${currency.format(wallet.balance)}`, wallet.id));
    }
    if ([...select.options].some((option) => option.value === previous)) select.value = previous;
  }
}

function financeItem(title, details, actions = "") {
  return `<article class="finance-item"><div class="finance-item-head"><strong>${escapeHtml(title)}</strong></div><p>${details}</p>${actions ? `<div class="finance-item-actions">${actions}</div>` : ""}</article>`;
}

function financeActionButton(label, variant, dataAttributes) {
  const attributes = Object.entries(dataAttributes)
    .map(([name, value]) => `data-${name}="${escapeHtml(value)}"`)
    .join(" ");
  return `<button type="button" class="ui-button ui-button--${variant} ui-button--compact" ${attributes}><span class="ui-button__label">${escapeHtml(label)}</span></button>`;
}

async function loadWallets() {
  wallets = await requestJson("/api/wallets");
  renderWalletChoices();
  document.querySelector("#wallet-total").textContent = `${wallets.length} ví`;
  const list = document.querySelector("#wallet-list");
  list.replaceChildren();
  if (!wallets.length) {
    list.innerHTML = '<p class="finance-empty">Chưa có ví nào.</p>';
    return;
  }
  for (const wallet of wallets) {
    const item = document.createElement("article");
    item.className = "finance-item";
    item.innerHTML = `<div class="finance-item-head"><strong>${escapeHtml(wallet.name)}${wallet.is_default ? " · Mặc định" : ""}</strong><strong>${currency.format(wallet.balance)}</strong></div><p>Số dư ban đầu: ${currency.format(wallet.opening_balance)}</p><div class="finance-item-actions">${financeActionButton("Chỉnh sửa", "secondary", { "edit-wallet": wallet.id })}${wallet.is_default ? "" : financeActionButton("Xóa ví", "destructive", { "delete-wallet": wallet.id })}</div>`;
    list.append(item);
  }
}

async function loadTransfers() {
  const transfers = await requestJson("/api/transfers");
  const list = document.querySelector("#transfer-list");
  list.replaceChildren();
  if (!transfers.length) {
    list.innerHTML = '<p class="finance-empty">Chưa có giao dịch chuyển ví.</p>';
    return;
  }
  for (const transfer of transfers) {
    list.insertAdjacentHTML("beforeend", financeItem(
      `${escapeHtml(transfer.from_wallet_name)} → ${escapeHtml(transfer.to_wallet_name)}`,
      `${currency.format(transfer.amount)} · ${formatDate(transfer.date)}${transfer.description ? ` · ${escapeHtml(transfer.description)}` : ""}`,
      financeActionButton("Xóa chuyển tiền", "destructive", { "delete-transfer": transfer.id }),
    ));
  }
}

async function loadBudgets() {
  const targetMonth = document.querySelector("#budget-month").value || currentMonth;
  const budgets = await requestJson(`/api/budgets?month=${encodeURIComponent(targetMonth)}`);
  const list = document.querySelector("#budget-list");
  list.replaceChildren();
  if (!budgets.length) {
    list.innerHTML = '<p class="finance-empty">Chưa có ngân sách cho tháng này.</p>';
    return;
  }
  for (const budget of budgets) {
    const item = document.createElement("article");
    item.className = `finance-item${budget.exceeded ? " exceeded" : ""}`;
    const used = Math.min(100, budget.ratio * 100);
    item.innerHTML = `<div class="finance-item-head"><strong>${escapeHtml(budget.category)}${budget.wallet_name ? ` · ${escapeHtml(budget.wallet_name)}` : " · Tất cả ví"}</strong><strong>${currency.format(budget.spent)} / ${currency.format(budget.amount)}</strong></div><progress max="100" value="${used}" aria-label="Đã dùng ${Math.round(used)} phần trăm ngân sách"></progress><p>${budget.exceeded ? "Đã vượt " + currency.format(Math.abs(budget.remaining)) : "Còn lại " + currency.format(budget.remaining)}</p><div class="finance-item-actions">${financeActionButton("Sửa giới hạn", "secondary", { "edit-budget": budget.id, amount: budget.amount })}${financeActionButton("Xóa", "destructive", { "delete-budget": budget.id })}</div>`;
    list.append(item);
  }
}

async function loadGoals() {
  const goals = await requestJson("/api/goals");
  const list = document.querySelector("#goal-list");
  list.replaceChildren();
  if (!goals.length) {
    list.innerHTML = '<p class="finance-empty">Tạo mục tiêu đầu tiên để theo dõi khoản tiết kiệm.</p>';
    return;
  }
  for (const goal of goals) {
    const item = document.createElement("article");
    item.className = "finance-item";
    item.innerHTML = `<div class="finance-item-head"><strong>${escapeHtml(goal.name)}</strong><strong>${Math.round(goal.progress)}%</strong></div><progress max="100" value="${goal.progress}" aria-label="Tiến độ ${Math.round(goal.progress)} phần trăm"></progress><p>${currency.format(goal.current_amount)} / ${currency.format(goal.target_amount)} · Còn ${currency.format(goal.remaining)}${goal.target_date ? ` · Dự kiến ${formatDate(goal.target_date)}` : ""}</p><div class="finance-item-actions">${financeActionButton("Cập nhật tiến độ", "secondary", { "add-goal": goal.id, current: goal.current_amount })}${financeActionButton("Xóa mục tiêu", "destructive", { "delete-goal": goal.id })}</div>`;
    list.append(item);
  }
}

async function loadRecurring() {
  const rules = await requestJson("/api/recurring");
  const list = document.querySelector("#recurring-list");
  list.replaceChildren();
  if (!rules.length) {
    list.innerHTML = '<p class="finance-empty">Chưa có khoản thu chi định kỳ.</p>';
    return;
  }
  const frequencyLabels = { weekly: "Hàng tuần", monthly: "Hàng tháng", yearly: "Hàng năm" };
  for (const rule of rules) {
    list.insertAdjacentHTML("beforeend", financeItem(
      `${rule.category} · ${currency.format(rule.amount)}`,
      `${rule.type === "income" ? "Thu nhập" : "Chi tiêu"} · ${frequencyLabels[rule.frequency]} · ${escapeHtml(rule.wallet_name)} · ${rule.active ? "Tiếp theo " + formatDate(rule.next_date) : "Đã tạm dừng"}`,
      `${financeActionButton(rule.active ? "Tạm dừng" : "Tiếp tục", "secondary", { "toggle-recurring": rule.id, active: rule.active })}${financeActionButton("Xóa", "destructive", { "delete-recurring": rule.id })}`,
    ));
  }
}

async function loadAnalytics() {
  const selected = document.querySelector("#analytics-month").value || currentMonth;
  const report = await requestJson(`/api/analytics?month=${encodeURIComponent(selected)}`);
  const healthLabel = report.health.score === null ? "Chưa đủ dữ liệu" : `${report.health.score} / 100`;
  document.querySelector("#analytics-summary").innerHTML = [
    ["Sức khỏe tài chính", healthLabel],
    ["Thu nhập tháng", currency.format(report.totals.income)],
    ["Chi tiêu tháng", currency.format(report.totals.expenses)],
    ["Tỷ lệ tiết kiệm", report.savings_rate === null ? "Chưa có dữ liệu" : `${(report.savings_rate * 100).toFixed(1)}%`],
  ].map(([label, value]) => `<div class="analytics-metric"><span>${label}</span><strong>${value}</strong></div>`).join("");
  document.querySelector("#health-method").textContent =
    `${report.health.method} Điểm tiết kiệm: ${report.health.savings_points}/50; điểm ngân sách: ${report.health.budget_points ?? "chưa có dữ liệu"}/50.`;
  const trend = document.querySelector("#analytics-trend");
  trend.replaceChildren();
  for (const item of report.monthly) {
    trend.insertAdjacentHTML("beforeend", financeItem(
      new Intl.DateTimeFormat(locale, { month: "long", year: "numeric", timeZone: "UTC" })
        .format(new Date(`${item.month}-01T00:00:00Z`)),
      `Thu ${currency.format(item.income)} · Chi ${currency.format(item.expenses)} · Ròng ${currency.format(item.net)}`,
    ));
  }
  const categories = document.querySelector("#analytics-categories");
  categories.replaceChildren();
  if (!report.categories.length) {
    categories.innerHTML = '<p class="finance-empty">Chưa có chi tiêu trong tháng được chọn.</p>';
  } else {
    for (const item of report.categories) {
      categories.insertAdjacentHTML("beforeend", financeItem(escapeHtml(item.category), currency.format(item.amount)));
    }
  }
}

async function refreshFinance({ transactions: reloadTransactions = true } = {}) {
  await loadWallets();
  if (reloadTransactions) {
    const response = await fetch("/api/transactions");
    if (!response.ok) throw new Error("Không thể tải danh sách giao dịch.");
    transactions = await response.json();
    renderSummary();
    renderTransactions();
    renderChart();
  }
  await Promise.all([loadTransfers(), loadBudgets(), loadGoals(), loadRecurring(), loadAnalytics()]);
}

async function handleFinanceForm(formElement, path, message, { afterSave } = {}) {
  const submit = formElement.querySelector('[type="submit"]');
  if (submit.disabled) return false;
  try {
    const completed = await runButtonAction(submit, async () => {
      await requestJson(path, {
        method: "POST",
        body: JSON.stringify(payloadFrom(formElement)),
      });
      formElement.reset();
      if (formElement.id === "wallet-form") formElement.elements.opening_balance.value = "0";
      if (formElement.id === "goal-form") formElement.elements.current_amount.value = "0";
      if (formElement.id === "transfer-form") formElement.elements.date.value = new Date().toISOString().slice(0, 10);
      if (formElement.id === "recurring-form") formElement.elements.next_date.value = new Date().toISOString().slice(0, 10);
      if (afterSave) await afterSave();
      else await refreshFinance();
    });
    if (!completed) return false;
    showFinanceMessage(message, true);
    return true;
  } catch (error) {
    showFinanceMessage(error.message);
    return false;
  }
}

document.querySelector("#wallet-form").addEventListener("submit", (event) => {
  event.preventDefault();
  handleFinanceForm(event.currentTarget, "/api/wallets", "Đã tạo ví.");
});

document.querySelector("#transfer-form").addEventListener("submit", (event) => {
  event.preventDefault();
  handleFinanceForm(event.currentTarget, "/api/transfers", "Đã chuyển tiền.");
});

document.querySelector("#budget-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  await handleFinanceForm(event.currentTarget, "/api/budgets", "Đã lưu ngân sách.", {
    afterSave: loadBudgets,
  });
});

document.querySelector("#goal-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  await handleFinanceForm(event.currentTarget, "/api/goals", "Đã tạo mục tiêu.", {
    afterSave: loadGoals,
  });
});

document.querySelector("#recurring-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  await handleFinanceForm(event.currentTarget, "/api/recurring", "Đã lưu khoản định kỳ.", {
    afterSave: async () => {
      await requestJson("/api/recurring/process", { method: "POST" });
      await refreshFinance();
    },
  });
});

document.querySelector("#budget-month").addEventListener("change", () => {
  loadBudgets().catch((error) => showFinanceMessage(error.message));
});

document.querySelector("#analytics-month").addEventListener("change", () => {
  loadAnalytics().catch((error) => showFinanceMessage(error.message));
});

document.querySelector("#csv-file").addEventListener("change", async (event) => {
  const [file] = event.currentTarget.files;
  const message = document.querySelector("#csv-message");
  if (!file) return;
  const importButton = document.querySelector("#csv-import-button");
  try {
    await runButtonAction(importButton, async () => {
      const response = await fetch("/api/import.csv", { method: "POST", body: await file.text() });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Không thể nhập CSV.");
      message.textContent = `Đã nhập ${result.imported} giao dịch.`;
      await refreshFinance();
    });
  } catch (error) {
    message.textContent = error.message;
  } finally {
    event.currentTarget.value = "";
  }
});

document.querySelector("#csv-import-button").addEventListener("click", () => {
  document.querySelector("#csv-file").click();
});

document.querySelector(".dashboard").addEventListener("click", async (event) => {
  const button = event.target.closest("button[data-delete-wallet], button[data-edit-wallet], button[data-delete-transfer], button[data-edit-budget], button[data-delete-budget], button[data-add-goal], button[data-delete-goal], button[data-toggle-recurring], button[data-delete-recurring]");
  if (!button || button.disabled) return;
  try {
    const id = button.dataset.deleteWallet || button.dataset.editWallet
      || button.dataset.deleteTransfer || button.dataset.editBudget
      || button.dataset.deleteBudget || button.dataset.addGoal
      || button.dataset.deleteGoal || button.dataset.toggleRecurring
      || button.dataset.deleteRecurring;
    let path = "";
    let method = "DELETE";
    let payload;
    if (button.dataset.editWallet) {
      const wallet = wallets.find((item) => item.id === Number(id));
      const name = window.prompt("Tên ví", wallet.name);
      if (name === null) return;
      const openingBalance = window.prompt("Số dư ban đầu (VND)", wallet.opening_balance);
      if (openingBalance === null) return;
      path = `/api/wallets/${id}`;
      method = "PATCH";
      payload = { name, opening_balance: Number(openingBalance) };
    } else if (button.dataset.editBudget) {
      const value = window.prompt("Giới hạn ngân sách (VND)", button.dataset.amount);
      if (value === null) return;
      path = `/api/budgets/${id}`;
      method = "PATCH";
      payload = { amount: Number(value) };
    } else if (button.dataset.addGoal) {
      const value = window.prompt("Tổng số tiền đã tiết kiệm (VND)", button.dataset.current);
      if (value === null) return;
      path = `/api/goals/${id}`;
      method = "PATCH";
      payload = { current_amount: Number(value) };
    } else if (button.dataset.toggleRecurring) {
      path = `/api/recurring/${id}`;
      method = "PATCH";
      payload = { active: button.dataset.active !== "true" };
    } else {
      const confirmed = window.confirm("Bạn có chắc muốn xóa dữ liệu này?");
      if (!confirmed) return;
      path = button.dataset.deleteWallet ? `/api/wallets/${id}`
        : button.dataset.deleteTransfer ? `/api/transfers/${id}`
          : button.dataset.deleteBudget ? `/api/budgets/${id}`
            : button.dataset.deleteGoal ? `/api/goals/${id}` : `/api/recurring/${id}`;
    }
    await runButtonAction(button, async () => {
      await requestJson(path, {
        method,
        body: payload ? JSON.stringify(payload) : undefined,
      });
      await refreshFinance();
    });
    showFinanceMessage("Đã cập nhật dữ liệu.", true);
  } catch (error) {
    showFinanceMessage(error.message);
  }
});

loadTransfers().catch((error) => showFinanceMessage(error.message));

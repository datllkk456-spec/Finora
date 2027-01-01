# Finora

Finora là ứng dụng quản lý tài chính cá nhân, viết bằng Flask, SQLite, HTML/CSS/JavaScript và Chart.js. Ứng dụng giữ lại backend hiện có, đồng thời hỗ trợ bản web tĩnh trên Netlify với Netlify Database/PostgreSQL.

## Chức năng

- Dashboard số dư, thu nhập, chi tiêu và xu hướng dòng tiền.
- Ghi, xem và xóa giao dịch; gán giao dịch vào từng ví.
- Quản lý nhiều ví, số dư ban đầu và chuyển tiền giữa các ví.
- Ngân sách theo tháng, danh mục và ví; hiển thị số đã chi và cảnh báo vượt mức.
- Mục tiêu tiết kiệm với tiến độ, số tiền còn thiếu và ngày dự kiến.
- Giao dịch định kỳ theo tuần, tháng hoặc năm.
- Phân tích thu/chi theo tháng, so sánh tháng trước và theo dõi sức khỏe tài chính.
- Nhập/xuất giao dịch bằng CSV.
- Giao diện sáng/tối, có bố cục cho màn hình nhỏ.

Điểm sức khỏe tài chính là chỉ số tham khảo, không phải tư vấn tài chính: điểm tiết kiệm dựa trên mục tiêu tỷ lệ tiết kiệm 20%; nếu có ngân sách, mức sử dụng ngân sách cũng được tính vào điểm.

## Các trang

| Đường dẫn | Nội dung |
| --- | --- |
| `/` | Tổng quan |
| `/transactions` | Tạo và xem giao dịch |
| `/wallets` | Ví và chuyển tiền |
| `/budgets` | Ngân sách tháng |
| `/goals` | Mục tiêu tiết kiệm |
| `/recurring` | Giao dịch định kỳ |
| `/analytics` | Phân tích và điểm sức khỏe |

## Chạy local bằng Flask và SQLite

Cần Python 3.13 trở lên.

```powershell
python -m venv .venv
.\.venv\Scripts\Activate.ps1
python -m pip install -r requirements.txt
python app.py
```

Mở `http://localhost:5000`. SQLite được lưu tại `data/finora.db`; database cũ `data/moneymind.db` được đổi tên tự động khi cần. Docker Compose mount thư mục `data` để dữ liệu vẫn còn sau khi container dừng:

```powershell
docker compose up --build
```

## Kiểm thử và build

```powershell
python -m unittest discover -s tests -v
python -m compileall -q app.py database.py algorithms tests
npm ci
npx tsc --noEmit
npx drizzle-kit check
npm run build
```

Build Netlify tạo thư mục `dist/` từ template và static assets; thư mục này không chứa database.

## Netlify

Netlify phục vụ frontend tĩnh từ `dist/`, các đường dẫn trang được rewrite về trang chủ và API chạy bằng Netlify Functions. Dữ liệu hosted dùng PostgreSQL/Netlify Database và Drizzle; các migration nằm trong `netlify/database/migrations/`. Migration tài chính gán giao dịch hosted hiện có vào ví mặc định thay vì xóa hoặc thay thế giao dịch.

Khi deploy:

1. Kết nối repository với Netlify và bật Netlify Database cho site.
2. Giữ build command `npm run build` và publish directory `dist`.
3. Deploy site. Netlify áp dụng các migration và build các Functions.

Giao dịch định kỳ trên bản hosted được xử lý bằng scheduled function hằng ngày. Bản local xử lý các khoản đến hạn khi mở ứng dụng.

Local SQLite và database hosted là hai kho dữ liệu riêng, không tự đồng bộ với nhau. Có thể dùng xuất/nhập CSV để chuyển giao dịch; ví đích cần tồn tại trước nếu CSV có cột `wallet`.

## CSV

CSV cần có các cột `type`, `amount`, `category`, `date`; có thể thêm `description`, `wallet`. `type` nhận `income` hoặc `expense`, ngày dùng định dạng `YYYY-MM-DD`. Tệp nhập tối đa 1 MB và 5.000 giao dịch. Dữ liệu xuất được bảo vệ khỏi công thức bảng tính bắt đầu bằng ký tự nguy hiểm.

## Bảo mật và dữ liệu

- Các thao tác validate loại giao dịch, số tiền nguyên dương, ngày, ID và độ dài nội dung.
- Database SQLite được bật foreign keys; migration bổ sung schema, không xóa giao dịch cũ.
- Bản Netlify phân tách dữ liệu theo cookie trình duyệt riêng.
- Bản Flask local hiện dành cho một người dùng và chưa có đăng nhập. Không nên đưa trực tiếp lên Internet công cộng nếu chưa bổ sung xác thực và các biện pháp bảo vệ triển khai.

## CI/CD

GitHub Actions chạy test Python, kiểm tra kiểu TypeScript và build Netlify. Khi push lên `main`, workflow cũng build, publish Docker image và smoke-test container. Netlify tự deploy nếu site được kết nối với repository.

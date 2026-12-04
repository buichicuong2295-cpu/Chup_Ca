# Hiệu ứng mặt nước Chụp Cá

Bộ PNG nền trong suốt được xuất từ demo Canvas. Tệp `water_fx.json` chứa tọa độ cắt từng khung, tâm đặt, tốc độ phát và lớp hiển thị.

Bản này tăng tầm văng ngang và độ cao của tia nước khi úp nơm thêm 15% trên quỹ đạo 3D trước khi chiếu lên màn hình. Có thể thay `Up_Nom_Nuoc_Ban.png` trong bộ cũ với cùng cách cắt khung và nhịp phát.

| Thao tác | File PNG | Kích thước mỗi khung | Số khung |
| --- | --- | ---: | ---: |
| Úp nơm, gợn và bọt | `Up_Nom_Mat_Nuoc.png` | 256 × 256 | 42 |
| Úp nơm, nước bắn | `Up_Nom_Nuoc_Ban.png` | 192 × 192 | 20 |
| Lội nước | `Loi_Nuoc.png` | 160 × 160 | 23 |
| Mò cá | `Bot_Mo_Ca.png` | 160 × 160 | 45 |

## Gắn trong game

1. Cắt atlas theo `frames` trong JSON. Thứ tự đi từ trái sang phải, từ trên xuống dưới. Phát một lượt ở **24 FPS**, dùng alpha thông thường. Các khung dư cuối atlas nằm ngoài `frameCount`.
2. Đặt **tâm mỗi khung** tại vị trí tiếp xúc trên mặt nước. Hình đã có phối cảnh của camera mẫu 52°. Cho sprite hướng về camera, hoặc vẽ trực tiếp tại tọa độ màn hình sau khi chiếu điểm chạm. Cả bốn atlas có cùng tỉ lệ mẫu, khoảng 58 pixel cho một mét ở giữa ao.
3. Phát hai lớp úp nơm cùng lúc tại mốc vành nơm chạm nước. Giới hạn lớp gợn và bọt trong viền nước. Cho lớp tia nước bắn hiển thị phía trên mặt ao để tia vẫn thấy được sát bờ.
4. Phát `Loi_Nuoc.png` theo nhịp chân chạm nước và `Bot_Mo_Ca.png` lúc bắt đầu mò. Đặt cây tiền cảnh phía trên cùng nếu cần che các tia nước ở rìa.

## Thay art tia nước

File vẽ lại `Up_Nom_Ve_Lai_Nuoc_Ban.psd` dùng đúng bố cục của `Up_Nom_Nuoc_Ban.png`: 960 × 768 px, 5 cột × 4 hàng. Vẽ vào lớp **VẼ Ở ĐÂY · Tia nước mới**. Giữ dấu tâm ở giữa ô làm điểm nước bật lên, canh chuyển động vào các ô theo thứ tự đọc. Khi xuất PNG thay thế, chỉ bật lớp art mới và giữ nền trong suốt. Hai lớp úp nơm có chung điểm chạm ngay tại khung đầu.

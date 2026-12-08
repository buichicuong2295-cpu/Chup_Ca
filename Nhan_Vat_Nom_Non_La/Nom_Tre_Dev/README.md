# Nơm tre cho dev Chụp Cá

| File | Dùng trong game | Tam giác | Texture nhúng |
| --- | --- | ---: | --- |
| `SM_NomTre_LOD0.glb` | Bản chi tiết cho góc gần | 7.668 | 3 ảnh 2048 × 2048 |
| `SM_NomTre_LOD1.glb` | Bản nhẹ cho camera trên cao | 1.988 | 3 ảnh 1024 × 1024 |
| `NomTre_Collision.glb` | Lưới va chạm tùy chọn, import riêng và tắt phần hiển thị | 96 | — |

Hai bản hiển thị dùng GLB 2.0 với một vật liệu PBR. Mỗi file chứa sẵn base color, metallic/roughness và normal map. Hai mảnh nan rời đã được bỏ khỏi lưới.

## Gắn vào nhân vật

- Hệ trục glTF dùng `+Y` hướng lên và `+Z` hướng về mặt trước của model. Một đơn vị là một mét. Kích thước LOD0 khoảng `0.712 × 0.852 × 0.678 m` theo thứ tự `X × Y × Z`. Gốc model nằm giữa đáy ở `Y = 0`.
- Hai bản LOD có cùng các điểm gắn. `hand-grip` nằm giữa quai, tọa độ cục bộ `(0, 0.805, 0.047)`. `ground-contact` nằm ở tâm vành đáy `(0, 0, 0)`.
- Trong demo Ao Làng, gắn nơm vào `Prop_Nom` để dùng chuyển động đã có. Đặt model sao cho `hand-grip` trùng với điểm cầm của xương. Chỉnh hướng và kích thước trên cùng một nhóm cha cho cả hai LOD, sau đó kiểm tra bàn tay ở tư thế cầm và tư thế úp.
- Khi clip úp tới khung chạm nước, lấy vị trí thế giới của `ground-contact` để đặt nước bắn và tâm vòng phạm vi. Bán kính bắt cá lấy từ cấu hình gameplay của game.
- Lưới va chạm là hình trụ 24 cạnh, bán kính `0.36 m` và cao `0.85 m`. Dùng chung transform với model hiển thị nếu game cần va chạm vật lý.

## Kiểm tra bàn giao

- Lưới của cả hai LOD liền khối theo vị trí đỉnh, có UV, normal và tangent. Mỗi bản dùng một vật liệu và có đầy đủ ba texture bên trong GLB.
- Hai file hiển thị có cùng cấu trúc điểm gắn. Lưới va chạm được xuất riêng.
- Phụ kiện là model tĩnh. Chuyển động lấy từ xương nhân vật trong game.

# Quét 3 nhân vật (Nam, Nữ, Ông già) và demo hoàn thiện — 2026-12-09

Demo trên **bản sao** (`goc_*.blend` là bản gốc chép lại, `demo_*.blend` là bản đã chỉnh). File game trong `models/` **không bị đụng tới**.

## Số liệu quét
| | Nam | Nữ | Ông già |
|---|---|---|---|
| Tam giác tổng | 33.9k | 28.0k | 22.4k |
| Thân (1 mesh, 1 vật liệu) | 12k | 12k | 12k |
| Xương / xương deform | 18 / 18 | 18 / 14 | 19 / 15 |
| Nón lá | 3 mesh rời | 9 mesh rời (6 vật liệu) | **dính liền vào thân** |
| Clip | 16 | 16 | 16 |

Texture thân: 1 ảnh 1024 màu + 1 nhám + 1 normal. Phụ kiện (nón, giỏ, nơm): 256 px mỗi vật liệu.

## Lỗi tìm thấy
1. **UV thân bị băm nát thành hàng trăm mảnh nhỏ** (xem `sheet_tex_basecolor.png`). Mặt chỉ được vài mảnh ⇒ da lem, có đường chéo cắt ngang mặt (Nữ), mặt Ông già lộ mặt phẳng low-poly.
2. **Hoa văn ô vuông / thoi chạy khắp vải** (áo chàm, áo hồng, áo xanh rêu): do ảnh texture AI sinh ra, không phải lưới nón.
3. **Dây đeo giỏ** là dải phẳng, nổi lên khỏi người, đứt đoạn ở ngực (rõ nhất ở Ông già khi nhìn trước).
4. **Cán nơm**: ở Nữ và Ông già có một khối phẳng chọc xuyên bàn tay; ngón không ôm quai nơm ở cả 3 nhân vật.
5. **Nón Ông già** là một khối trơn dính vào thân, không có đan nan như Nam và Nữ.
6. **Tóc sau gáy** Nam và Nữ là mảng phẳng tối, nhiều cạnh nhọn.
7. Phụ kiện 256 px nên mềm; vật liệu trùng (`.001`); Nữ dùng tới 9 mesh cho cái nón (nhiều draw call).
8. Rig thiếu xương ngón và xương mặt; Nam không có xương lưng như Ông già.

## Demo đã làm (3 nhân vật, tự động bằng `fix_demo.py`)
- Dựng lại **dây đeo giỏ** thành sợi dây tròn, bám sát thân (cả mặt trước lẫn mặt sau, vắt qua vai). Gắn vào đúng xương `Body` như cũ nên vẫn chạy theo animation.
- **Ẩn khối cán cầm nơm** thừa ở Nữ và Ông già.
- So sánh: `cmp_all_front.png`, `cmp_all_back.png`, `cmp_all_q34.png`, `cmp_grip.png` (cột trái là gốc, cột phải là demo).

## Chưa làm (cần quyết định, làm thật sẽ mất thêm công)
- Gỡ UV, dựng lại layout (mặt có mật độ texel cao) rồi bake sang texture 2048.
- Tách nón Ông già ra khỏi thân, dùng chung bộ nón có đan nan.
- Chỉnh tư thế bàn tay để ngón ôm quai nơm (thêm xương ngón hoặc sửa clip).
- Tóc sau gáy, gộp mesh và vật liệu nón, nâng texture phụ kiện lên 512–1024.
- Kiểm tra lại toàn bộ 16 clip sau khi sửa (chỉ mới xem dáng đầu clip).

---
# Phần 2: làm lại UV và texture (demo, 2026-12-09)

Kết quả: `moi4k_nam.blend`, `moi4k_nu.blend`, `moi4k_ong.blend` (đã gồm cả dây đeo mới). Ảnh so sánh gốc (hàng trên) với mới (hàng dưới): `final_head_front.png`, `final_head_back.png`, `final_front.png`, `final_back.png`.

## Cách làm (script `rebake_uv.py`, `swap_color.py`)
1. Giữ nguyên hình các mảnh UV cũ (không làm méo lại), **phóng mảnh của đầu gấp 2 và bàn tay 1,4 lần**, rồi xếp lại (pack).
2. Bake lại màu, độ nhám và normal từ UV cũ sang UV mới ở 2048.
3. Đưa texture màu qua service `upscale` của ZPS (×2, 4096) để vẽ lại chi tiết rồi thay vào. Normal và nhám giữ ở 2048.

## Số liệu mật độ texel (px trên 1 cm bề mặt, mặt)
| | Gốc (1024) | Sau bake 2048 | Sau upscale 4096 |
|---|---|---|---|
| Nam | 7,0 | 17,5 | khoảng 35 |
| Nữ | 7,3 | 19,1 | khoảng 38 |
| Ông già | 5,2 | 12,3 | khoảng 25 |

Số mảnh UV giữ nguyên (Nam 779, Nữ 421, Ông 549). Mật độ thân cũng tăng nhẹ (khoảng 3,5–4,5 lên 6,6–9,8 px/cm), tay tăng nhiều hơn.

## Nhận xét
- Mặt rõ nét hơn (mắt, mi, râu), da bớt lem.
- Hoa văn ô vuông trên vải gần như biến mất, thay bằng vân dệt mịn (rõ nhất ở Nữ và Ông già).
- Bake riêng ở 2048 chưa tăng chi tiết, chỉ tăng chỗ chứa; phần chi tiết mới đến từ upscale AI.

## Còn tồn tại
- Mặt phẳng low-poly trên má (Nữ, Nam) vẫn còn: đó là lỗi **hình học**, texture không sửa được.
- 4096 màu + 2048 normal/nhám cho mỗi nhân vật là nặng; nên hạ màu về 2048 khi đưa vào game, hoặc chỉ giữ 4096 cho vùng đầu.
- Texture AI vẽ lại nên nên người duyệt mắt lại từng nhân vật trước khi dùng thật (đặc biệt chữ, họa tiết, màu).
- Chưa export GLB, chưa chạy lại 16 clip, chưa đổi vào game.

---
# Phần 3: kiểm tra lưới và xương, rồi sửa bộ chuyển động (demo, 2026-12-09)

Kết quả: `col_nam.blend`, `col_nu.blend` (Nữ cũ, tóc đuôi), `col_nu_toc_bui.blend` (Nữ mới), `col_ong.blend`. Xem nhanh ở trang 360° (`xem_360/`): chọn hoạt ảnh Chạy nhanh, Lội, Giơ nơm, Úp nơm, Mò cá, Nhấc cá.

## Kiểm tra lưới và xương
- Xương sạch: 18–19 xương, đối xứng hoàn toàn ở hông; mọi xương deform đều có nhóm đỉnh; không có đỉnh nào chưa gán trọng số; tối đa 4 xương ảnh hưởng một đỉnh; tổng trọng số luôn bằng 1.
- Vùng háng lệch trọng số: Nữ mới có đùi trái chiếm 0,47 so với đùi phải 0,19; Ông già 0,17 so với 0,29; Nam có 23 đỉnh bị cả hai đùi kéo cùng lúc nên rách và loe ra khi hai chân đảo ngược. Đã đối xứng hoá và kéo bớt trọng số về xương chậu (`fix_weights.py`).
- Chân không dang ngang (góc dang tối đa 5–6 độ so với 2 độ lúc đứng). Cảm giác "giang rộng" đến từ hai việc: bước chân quá dài (hai bàn chân cách nhau 0,58 m ở clip Chạy nhanh của Nam, hơn chiều dài chân) và vùng háng lệch trọng số.

## Lỗi chuyển động tìm thấy và đã sửa (`fix_gait.py`, `fix_collide.py`)
| Lỗi | Trước | Sau |
|---|---|---|
| Tay không vung theo chân (Chạy nhanh, Nam) | biên độ tay trái 0,11 m, ngược pha | 0,24 m, ngược pha với chân cùng bên (hệ số tương quan -0,98) |
| Bước chân quá dài (Chạy nhanh, Nam) | 0,58 m | 0,46 m (Ông già 0,36 m) |
| Giơ nơm: nơm che mặt, tay chạm cằm và râu | 16–25 trên 35 khung vi phạm | 0 khung |
| Úp nơm: hai tay dính cằm hoặc râu | 4–15 trên 24 khung | 0 khung (Nữ cũ không vi phạm) |
| Mò cá và Nhấc cá: tay hoặc nơm sát mặt | 5–55 khung | 0 khung |

Cách chỉnh: xoay cả cánh tay quanh vai theo lượng nhỏ nhất đủ để cách mặt ít nhất 2 cm, nơm đi theo tay, rồi làm mượt theo thời gian để không giật.

## Còn tồn tại
- Giơ nơm của Ông già: đã chạy thêm lượt thứ hai với biên độ rộng hơn, giờ 0 khung vi phạm.
- Chưa đưa vào game: game đang dùng `models/*.glb` gốc, nên bạn chạy game vẫn thấy lỗi cũ cho đến khi thay.
- Mới xem trực quan bằng ảnh các khung đại diện, chưa xem từng clip chạy liên tục trong game.

## Kiểm tra bổ sung
- Vòng lặp: clip Chạy nhanh khép kín như cũ (chênh vị trí khung đầu và cuối bằng 0,000 m). Các clip Lội, Giơ nơm, Mò cá vốn không khép kín, giá trị không đổi so với gốc.
- Tay không xuyên vào thân: khoảng cách tay-thân nhỏ nhất gần như không đổi so với gốc (Chạy nhanh của Ông 0,072 m trước và 0,072 m sau). Lệch lớn nhất là Nam, Nhấc cá, tay phải 0,038 xuống 0,029 m. Khoảng sát nhất 0,004–0,010 m là tay trái đặt lên ngực khi giữ nơm, vốn có ở bản gốc.

---
# Phần 4: đồng bộ chân khi Úp nơm (demo, 2026-12-09)

## Phát hiện
Nữ cũ và Ông già dùng đúng một động tác chân (góc đùi 5 độ lên 20 độ rồi về 11 độ, gối gập tới -36 độ, hông hạ khoảng 10 cm, hai bàn chân cách nhau 0,147 m). Nam khác hẳn: đùi lúc nào cũng khoảng 15–18 độ, gối -26 tới -30 độ (đã gập sẵn ngay khung đầu), hông không hạ, hai bàn chân cách nhau 0,2 m. Nữ tóc búi lại có kiểu riêng "chân trước chân sau".

## Cách đồng bộ (`dump_ref_slam.py`, `sync_slam_legs.py`)
- Lấy Ông già làm mẫu chung. Hướng đùi, cẳng chân, bàn chân và độ hạ hông của mẫu được áp lên Nam và Nữ tóc búi theo từng khung. Sai số hướng sau khi áp là 0,0 độ.
- Giữ chân chạm đất (cổ chân cùng độ cao với mẫu) và giữ nguyên chỗ hai tay nắm nơm bằng IK hai xương (tay lệch tối đa 1,6 cm, khoảng cách tay-nơm không đổi).
- Chạy lại kiểm tra chạm mặt: Nam không vi phạm; Nữ tóc búi 1 khung, đã sửa.

## Kết quả
Bốn nhân vật có cùng góc đùi và gối ở mọi khung (chênh 0,0 độ). Khoảng cách hai bàn chân: Nam 0,152–0,160 m, ba người còn lại 0,147 m (chênh dưới 1 cm do hông Nam rộng hơn 3 mm).

## Lưu ý
- Nữ tóc búi mất kiểu "chân trước chân sau" riêng. Bản gốc vẫn còn trong `goc_nu_toc_bui.blend` nếu bạn muốn giữ.
- Nam hạ thấp thân hơn trước khoảng 10 cm khi úp, giống hai nhân vật kia.

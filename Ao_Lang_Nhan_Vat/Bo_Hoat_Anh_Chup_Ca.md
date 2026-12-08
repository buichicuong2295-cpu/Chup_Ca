# Bộ hoạt ảnh Chụp Cá

Bộ clip dùng chung cho Nam, Nữ và Ông già. Nữ có hai model, tóc bím dài và tóc búi thấp, với cùng tên clip. Tốc độ lội và chạy trong demo lấy theo từng nhân vật.

| Nhóm | Clip |
| --- | --- |
| Di chuyển | `Idle` đứng cầm nơm, `Walk` lội nước, `Run` chạy nhanh |
| Bắt cá | `RaiseTrap` giơ nơm, `SlamTrap` úp nơm, `SearchFish` mò cá, `LiftFish` nhấc cá |
| Phản ứng | `Kick` đá, `KnockBack` bị đá bay, `Dizzy` nằm choáng rồi đứng dậy |
| Chúc mừng | `Kiss` hôn gió, `HighFive` đập tay, `Hug` ôm, `Jump` nhảy, `Like` thả like, `GiveFlower` tặng hoa |

## Trong demo

1. Chọn nhân vật. Nút **Tóc búi** xuất hiện khi chọn Nữ.
2. Mở **Thử hoạt ảnh**, chọn động tác và bấm **Phát**. Chọn lội hoặc chạy để thử nhân vật di chuyển qua mặt ao.
3. Khi thử đập tay, ôm, hôn gió hoặc tặng hoa, demo đặt một bạn diễn quay mặt vào nhân vật chính. Bị đá bay tự nối sang nằm choáng.
4. Chạm hoặc kéo trên mặt ao để chọn đích. Khi thả chuột hoặc nhấc ngón tay, nhân vật tới điểm cuối và tự úp nơm một lần. Có thể đổi đích khi nhân vật đang đi. **Úp nơm**, **Lội nước** và **Mò cá** trong mục **Thao tác dưới ao** chạy trực tiếp trên nhân vật đang được chọn. Gợn, bọt, nước bắn và lực đẩy lá sen phát theo bước chân hoặc mốc tiếp xúc của hoạt ảnh.

## Tích hợp game

- Mở file `.blend` và dùng các mốc trên Timeline để xem từng clip. Tên clip trong file GLB giống cột **Clip**.
- `models/nu` và `models/ong` dùng lưới nhân vật và rig riêng. `dung_lai_nu_va_ong.py` dựng lại hai mẫu rồi chuyển 16 clip sang rig tương ứng. Tên các node tay, chân và nơm tiếp tục dùng chung cho demo.
- Asset dùng 24 fps. Các vòng đứng, lội và chạy lặp tại chỗ. Game điều khiển vị trí nhân vật khi di chuyển. Pha bị đá bay và nhảy có chuyển vị của thân trong phạm vi clip, với xương gốc ở nguyên vị trí.
- Ông già khom phần lưng trên nhẹ trong `Walk` và `Run`, đồng thời ngẩng đầu nhẹ. Nơm bám theo tay cầm qua xương `Prop_Nom`.
- Sau khi úp nơm, Ông già có thể chuyển sang lội hoặc chạy sớm hơn 0,15 giây nếu đã chọn đích kế tiếp. Cả ba dùng chung mốc hồi úp tính từ lúc nơm chạm nước. Gợn lội được vẽ sau bước chân theo hướng di chuyển.
- `models/actions-manifest.json` ghi mốc hiệu ứng theo frame tính từ đầu clip và tên xương để đặt hiệu ứng đúng chỗ. Nơm chạm ao là frame 10 của `SlamTrap`. Cá và hoa hiện theo khoảng frame trong mục `visibility`.
- `capturePreview` đặt mức nở nơm 12% ở nhịp chạm nước và bán kính hiển thị 0,50 đơn vị ao cho cả ba nhân vật. Vòng dưới nước lấy tâm theo vành nơm. Bán kính này phục vụ demo hình ảnh.
- Các node phụ kiện `Ca_Anim` và `Hoa_Anim` có sẵn trong GLB. Ẩn hai node khi khởi tạo, rồi bật chúng theo `visibility`. Demo tạo sao, tim, biểu tượng like và hiệu ứng nước ở thời điểm tương ứng.
- Khi chạy `HighFive` hoặc `Hug` với hai nhân vật, phát cùng clip đồng thời và canh khoảng cách hai nhân vật theo điểm tiếp xúc tay. Preview trong ao dùng bạn diễn đứng đối diện.

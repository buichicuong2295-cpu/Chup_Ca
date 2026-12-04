# T-pose nhân vật Chụp Cá

Concept cho thấy ba nhân vật ở dáng cầm nơm, nhìn từ góc ¾ trên cao. Hàng dưới dùng làm tham chiếu động tác của nhân vật Nam. Bản Nam dùng mesh và rig đã có trong dự án. Tỷ lệ, dáng nghiêng và mặt lưng của Nữ và Ông già được suy ra từ concept trên cùng rig đó.

| Nhân vật | Mặt trước | Góc nghiêng và mặt lưng | Chuyển động |
| --- | --- | --- | --- |
| Nam | Đầu chibi, tóc đen vuốt lệch, áo chàm có khuy ngang, vai tròn. | Ống quần nâu xắn, cẳng chân và bàn chân trần. Tóc tầng rõ ở sau gáy. | Thở và đưa nơm nhẹ khi đứng. Nhịp bước nhanh nhất. |
| Nữ | Vai và thân trên thu gọn. Áo hồng đất, mái rẽ lệch. | Bím tóc dài từ gáy xuống gần ngang eo, lộ dưới vành nón khi nhìn từ sau. Chiều cao bằng 96% bản Nam. | Nhịp và tốc độ lội chậm hơn nhẹ. |
| Ông già | Thân áo xanh rêu nở nhẹ, tóc mai bạc, ria và râu cằm trắng. | Râu nhô ở mặt nghiêng. Bắp chân trần, ống quần xắn và cổ áo nhìn rõ ở mặt lưng. Chiều cao bằng 95% bản Nam. | Nhịp bước chậm nhất và thời gian một chu kỳ dài hơn. |

## Dáng nghỉ và phụ kiện

- T-pose trong bảng hình cho thấy vai, khuỷu, cổ tay và độ rộng chân. Hai tay dang ngang. Nón lá, giỏ và nơm được ẩn trong ảnh kiểm dáng để xem rõ đầu và bàn tay.
- Nón lá theo xương đầu, giỏ và dây đeo theo thân, nơm theo socket tay phải. Trong demo, vị trí gợn chân lấy từ hai xương bàn chân của clip lội.
- Mỗi file Blender mở ở dáng `Idle`. Timeline có mốc `Idle` tại frame 1, `Walk` tại frame 72 và `Run` tại frame 144. Trong Armature Data, chuyển từ Pose Position sang Rest Position để kiểm T-pose.

## Tệp và demo

- `models/nam`, `models/nu`, `models/ong` và `models/nu_toc_bui` có bản `.blend` để chỉnh và bản `.glb` với 16 clip, gồm `Idle`, `Walk` và `Run`. Xem danh sách clip trong `Bo_Hoat_Anh_Chup_Ca.md`.
- Demo Ao Làng ghép nhân vật 3D cùng mặt nước 3D vào phối cảnh của phông 2D. Bật **Chạm ao để đi**, rồi chạm hoặc kéo trên mặt nước để đổi đích. Khi focus vào mặt ao, có thể dùng các phím mũi tên.
- Bật **Chạy nhanh** để chuyển sang clip `Run` khi di chuyển. Chạm đích mới hoặc kéo trên ao để đổi hướng. Nhân vật về `Idle` khi tới đích.
- `Run` chạy tại chỗ và lặp liền mạch. Engine điều khiển vị trí, với tốc độ chạy trong demo bằng khoảng 1,8 lần tốc độ lội. Chu kỳ Nam và Nữ dài 20 frame. Ông già dài 22 frame, với bước ngắn hơn. Các tệp dùng 24 fps.
- Trong clip `Run`, chân phải tiếp nước ở đầu chu kỳ, chân trái tiếp nước giữa chu kỳ. Demo lấy vị trí xương chân tương ứng để tạo gợn và vệt nước bắn về phía sau.

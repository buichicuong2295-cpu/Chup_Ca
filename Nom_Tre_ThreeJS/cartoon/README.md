# Nơm tre — bản cartoon (Three.js thủ tục)

Bản chốt ngày 2026-12-03: màu trơn kiểu đất sét, dừng ở pass `form-refinement` của img2threejs.

## Dùng
```ts
import { createNomTreCartoonModel } from './src/createObjectModel';
const nom = createNomTreCartoonModel({ castShadow: true });
scene.add(nom);
// socket gắn tay nhân vật: nom.userData.sculptRuntime.sockets['hand-grip']
```
- Đơn vị mét, trục Y hướng lên, cao khoảng 0,85 m, đường kính đáy khoảng 0,72 m, khoảng 72k tam giác.
- `dist/createObjectModel.js`: bản JS đã bỏ kiểu TypeScript, dùng cho `preview.html` (nạp three@0.170.0 từ CDN).

## Chỉnh
Sửa `PARAMS` trong `build_cartoon.py` (số nan, độ dày, dáng, cổ, quai, màu), rồi chạy:
1. `python build_cartoon.py --patch` (giữ nguyên lịch sử review trong spec)
2. `generate_threejs_factory.py object-sculpt-spec.json --out src/createObjectModel.ts --pass-id form-refinement --force`
3. `node ../tools_strip.mjs src/createObjectModel.ts dist/createObjectModel.js`

## Giới hạn đã biết
- Gate Tier 1 so với ảnh gốc FAIL (IoU khoảng 0,59). Đây là chủ ý theo `analysis/stylization-contract.md`.
- Các pass material, surface, lighting, interaction và optimization chưa chạy. Gate của material-pass đòi texture lấy từ ảnh, mâu thuẫn với khai báo `textureless` mà màu trơn cartoon bắt buộc. Lý do dừng được ghi trong `reviewHistory` (action `stop`).

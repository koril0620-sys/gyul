// 카톡 주문 읽기 규칙 점검: node scripts/check-kakao-parse.mjs
// 예시는 실제 카톡 형식을 본뜬 가짜 이름·번호·주소
import assert from 'node:assert/strict';
import { parseKakaoOrder } from '../lib/kakaoOrderParse.js';

const P = [
  { id: 1, name: '감귤', weight_kg: 5, price: 20000 },
  { id: 2, name: '감귤', weight_kg: 10, price: 30000 },
  { id: 3, name: '한라봉', weight_kg: 3, price: 30000 },
];
const one = (t) => { const r = parseKakaoOrder(t, P); assert.equal(r.recipients.length, 1, t); return { r, x: r.recipients[0] }; };

// 1) 이름 / 띄어 쓴 번호 / 주소, 수량 없음 → 10kg 1박스
let { x } = one('정가나\n010 2222 3333\n경북 경산시 진량읍 북리1길 142-5');
assert.deepEqual([x.name, x.phone, x.address1, x.address2], ['정가나', '010-2222-3333', '경북 경산시 진량읍 북리1길 142-5', '']);
assert.deepEqual(x.qty, { 2: 1 });

// 2) 빈 줄 섞임, 이름→주소→10키로→번호→금액
let r;
({ r, x } = one('구나다\n\n\n경기도 수원시 장안구 만석로 210번길 78-1 동일빌라 D동 301호\n\n10키로\n\n\n01044445555\n\n\n30000'));
assert.deepEqual([x.name, x.phone, x.address1, x.address2], ['구나다', '010-4444-5555', '경기도 수원시 장안구 만석로 210번길 78-1', '동일빌라 D동 301호']);
assert.deepEqual(x.qty, { 2: 1 });
assert.equal(r.amount, 30000);

// 3) 번호 머리 + "칸 : 값" + 한글 숫자
({ x } = one('85.\n수량 : 한박스\n성함 : 김다라\n연락처 : 010-6666-7777\n주소 : 경기 안양시 동안구 벌말로 38-2 1층 맛있는밥상'));
assert.deepEqual([x.name, x.phone, x.address1, x.address2], ['김다라', '010-6666-7777', '경기 안양시 동안구 벌말로 38-2', '1층 맛있는밥상']);
assert.deepEqual(x.qty, { 2: 1 });

// 4) 한 줄에 다, 상품 이름 + 무게
({ r, x } = one('받는사람 정수진 / 010-9999-0000 / 대전광역시 유성구 대학로 99 (궁동) 연구동 101호 / 한라봉 3kg x 2\n입금자 박철수'));
assert.equal(x.name, '정수진'); assert.deepEqual(x.qty, { 3: 2 }); assert.equal(r.payer, '박철수');

// 5) 받는 분 둘, 카톡 복사 머리말, 공통 수량 "씩"
r = parseKakaoOrder('[김철수] [오후 3:21] 귤 10kg 두 박스씩 보내주세요\n[김철수] [오후 3:22] 1. 이민수 010-1111-2222 부산 해운대구 해운대로 570 103동 1101호\n[김철수] [오후 3:22] 2. 최지우 010 3333 4444 대구 수성구 달구벌대로 2450', P);
assert.deepEqual(r.recipients.map((v) => [v.name, v.qty[2]]), [['이민수', 2], ['최지우', 2]]);

console.log('카톡 주문 읽기 점검 통과');

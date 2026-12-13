export const config = {
  farmName: process.env.NEXT_PUBLIC_FARM_NAME || '우리 농장',
  bankInfo: process.env.NEXT_PUBLIC_BANK_INFO || '[은행] [계좌번호] ([예금주])',
  retention: process.env.NEXT_PUBLIC_PRIVACY_RETENTION || '발송 완료 후 6개월',
  senderAddress: process.env.NEXT_PUBLIC_SENDER_ADDRESS || '',
};

// 고객에게 보이는 배송 단계 (입금 여부는 고객 화면에 절대 보이지 않음)
// 배송완료 = 롯데택배에서 '배달완료' (매일 저녁 크론이 자동으로 바꿈, 관리자도 직접 바꿀 수 있음)
export const STATUSES = ['접수', '발송중', '발송완료', '배송완료'];
export const STATUS_LABELS = { 접수: '주문접수', 발송중: '발송중', 발송완료: '발송완료', 배송완료: '배송완료' };
export const LOTTE_TRACKING_URL = 'https://www.lotteglogis.com/home/reservation/tracking/index';
// 송장번호 하나의 배송 위치를 롯데택배 화면에서 바로 보는 주소 (2026-12 실제 확인).
// 휴대폰으로 열면 롯데택배가 알아서 모바일 화면(/mobile/...)으로 넘겨 줌
export const lotteLink = (no) => `https://www.lotteglogis.com/home/reservation/tracking/linkView?InvNo=${encodeURIComponent(no)}`;
// 농장 연락처 (배송 조회 화면의 "농장에 전화하기". 비우면 버튼을 숨김)
export const FARM_PHONE = process.env.NEXT_PUBLIC_FARM_PHONE || '';
// 카톡 주문 넣기(관리자)의 주문자. 카톡으로 받은 주문은 늘 이 이름·번호로 넣음 (사용자 요청 2026-12-13).
// 관리자 화면 '기본 주문자로 저장'을 누르면 DB settings(kakao_buyer_name/kakao_buyer_phone)에 저장되고 그 값이 우선
export const KAKAO_BUYER = {
  name: process.env.NEXT_PUBLIC_KAKAO_BUYER_NAME || '고복녀',
  phone: process.env.NEXT_PUBLIC_KAKAO_BUYER_PHONE || FARM_PHONE || '01066769923',
};

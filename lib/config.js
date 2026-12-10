export const config = {
  farmName: process.env.NEXT_PUBLIC_FARM_NAME || '우리 농장',
  bankInfo: process.env.NEXT_PUBLIC_BANK_INFO || '[은행] [계좌번호] ([예금주])',
  retention: process.env.NEXT_PUBLIC_PRIVACY_RETENTION || '발송 완료 후 6개월',
  senderAddress: process.env.NEXT_PUBLIC_SENDER_ADDRESS || '',
};

// 고객에게 보이는 배송 단계 (입금 여부는 고객 화면에 절대 보이지 않음)
export const STATUSES = ['접수', '발송중', '발송완료'];
export const STATUS_LABELS = { 접수: '주문접수', 발송중: '발송중', 발송완료: '발송완료' };
export const LOTTE_TRACKING_URL = 'https://www.lotteglogis.com/home/reservation/tracking/index';
// 송장번호 하나의 배송 위치를 롯데택배 화면에서 바로 보는 주소 (2026-12 실제 확인).
// 휴대폰이면 롯데택배 모바일 화면(/mobile/...)으로: 글씨가 커서 휴대폰에서 보기 쉬움
export const lotteLink = (no, mobile = false) =>
  `https://www.lotteglogis.com/${mobile ? 'mobile' : 'home'}/reservation/tracking/linkView?InvNo=${encodeURIComponent(no)}`;
// User-Agent 로 휴대폰인지 (iPad 는 PC 화면으로 충분)
export const isMobileUA = (ua) => /Android|iPhone|iPod|Mobile|KAKAOTALK/i.test(String(ua || ''));
// 농장 연락처 (배송 조회 화면의 "농장에 전화하기". 비우면 버튼을 숨김)
export const FARM_PHONE = process.env.NEXT_PUBLIC_FARM_PHONE || '';

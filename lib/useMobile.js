'use client';

import { useEffect, useState } from 'react';

// 휴대폰 화면(가로 767px 이하)인지. 관리자 화면은 휴대폰이면 표 대신 카드·아래 메뉴로 그림
export const MOBILE_QUERY = '(max-width: 767px)';

export function useMobile() {
  const [mobile, setMobile] = useState(false);
  useEffect(() => {
    const mq = window.matchMedia(MOBILE_QUERY);
    const on = () => setMobile(mq.matches);
    on();
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, []);
  return mobile;
}

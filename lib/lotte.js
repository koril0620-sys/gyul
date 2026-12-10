// 롯데택배 배송 조회 화면(서버가 그려서 보내는 HTML)에서 송장번호의 '배달결과' 글자를 읽음.
// 공개 API가 아니라 화면을 읽는 방식이라 롯데택배가 화면을 바꾸면 못 읽을 수 있음 → 그때는 null (아무것도 안 바꿈)
// 2026-12 확인한 모양: <table class="tblH ..."> ... <td>송장번호</td><td>발송지</td><td>도착지</td><td>배달완료</td>
import { lotteLink } from '@/lib/config';

export async function lotteResult(no) {
  try {
    const res = await fetch(lotteLink(no), {
      cache: 'no-store',
      headers: { 'User-Agent': 'Mozilla/5.0 (compatible; gyul-delivery-check)', 'Accept-Language': 'ko' },
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) return null;
    return parseLotteResult(await res.text(), no);
  } catch {
    return null;
  }
}

export function parseLotteResult(html, no) {
  const strip = (s) => s.replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim();
  for (const row of String(html).match(/<tr[\s\S]*?<\/tr>/g) || []) {
    const cells = (row.match(/<td[^>]*>[\s\S]*?<\/td>/g) || []).map(strip);
    if (cells.length >= 4 && cells[0].replace(/\D/g, '') === String(no)) return cells[3];
  }
  return null;
}

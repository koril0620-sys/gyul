export const won = (n) => `${Number(n || 0).toLocaleString('ko-KR')}원`;

export const phone = (p) => {
  const d = String(p || '').replace(/\D/g, '');
  if (d.length === 11) return `${d.slice(0, 3)}-${d.slice(3, 7)}-${d.slice(7)}`;
  if (d.length === 10) return `${d.slice(0, 3)}-${d.slice(3, 6)}-${d.slice(6)}`;
  return d;
};

// 입력하는 동안 연락처에 하이픈을 자동으로 넣음 (010-1234-5678). 숫자가 아닌 글자는 뺌
export const typePhone = (v) => {
  const d = String(v || '').replace(/\D/g, '').slice(0, 11);
  if (d.startsWith('02')) {
    if (d.length <= 2) return d;
    if (d.length <= 5) return `${d.slice(0, 2)}-${d.slice(2)}`;
    if (d.length <= 9) return `${d.slice(0, 2)}-${d.slice(2, d.length - 4)}-${d.slice(-4)}`;
    return `${d.slice(0, 2)}-${d.slice(2, 6)}-${d.slice(6, 10)}`;
  }
  if (d.length <= 3) return d;
  if (d.length <= 7) return `${d.slice(0, 3)}-${d.slice(3)}`;
  if (d.length <= 10) return `${d.slice(0, 3)}-${d.slice(3, 6)}-${d.slice(6)}`;
  return `${d.slice(0, 3)}-${d.slice(3, 7)}-${d.slice(7)}`;
};

// 관리자 목록용 짧은 날짜: 오늘이면 "오늘 17:32", 어제면 "어제 09:05", 그 밖에는 "12/8 14:20" (한국시간)
export const shortDate = (s) => {
  if (!s) return '';
  const d = kstDate(s);
  const hm = new Date(new Date(s).getTime() + KST).toISOString().slice(11, 16);
  const today = kstToday();
  if (d === today) return `오늘 ${hm}`;
  if (d === addDays(today, -1)) return `어제 ${hm}`;
  return `${Number(d.slice(5, 7))}/${Number(d.slice(8, 10))} ${hm}`;
};

export const productLabel = (p) => `${p.name} ${Number(p.weight_kg)}kg`;

export const date = (s) =>
  s ? new Date(s).toLocaleString('ko-KR', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '';

// ---------- 한국시간 날짜 (YYYY-MM-DD). 한국은 서머타임이 없어서 +9시간이면 정확 ----------
const KST = 9 * 60 * 60 * 1000;
export const kstDate = (s) => new Date(new Date(s).getTime() + KST).toISOString().slice(0, 10);
export const kstToday = () => kstDate(Date.now());
export const addDays = (ymd, n) => new Date(Date.parse(`${ymd}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);

// 송장 칸 글자("260177521111, 260177521122")를 송장번호 배열로. 하이픈은 무시하고
// 쉼표·공백·줄바꿈 등 숫자가 아닌 글자로 나눔, 중복은 뺌
export const trackingList = (t) => [...new Set(String(t || '').replace(/-/g, '').split(/[^0-9]+/).filter(Boolean))];

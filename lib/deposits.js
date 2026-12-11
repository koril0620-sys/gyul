import * as XLSX from 'xlsx';

// ---------- 은행 입금 내역 읽기 ----------
// 은행마다 엑셀 모양이 달라서 열 제목으로 찾음 (농협·KB·신한·우리·카카오뱅크·토스 등의 거래내역 엑셀/CSV).
// 붙여넣기도 받음: 엑셀에서 복사한 표(탭으로 구분) 또는 입금 알림 문자.
// 결과: [{ key, at(ISO|''), amount, name, text }]  (입금만, 출금은 버림)

const squash = (v) => String(v ?? '').replace(/\s/g, '');
const num = (v) => {
  const s = String(v ?? '').replace(/[,\s원]/g, '');
  if (!/^-?\d+(\.\d+)?$/.test(s)) return 0;
  return Math.round(Number(s));
};

// 날짜·시간 글자 → ISO (한국시간 기준). 못 읽으면 ''
export function parseWhen(dateStr, timeStr = '') {
  const s = `${dateStr ?? ''} ${timeStr ?? ''}`.trim();
  if (!s) return '';
  let y, mo, d, h = 0, mi = 0, se = 0;
  let m = s.match(/(\d{4})[.\-/년\s]+(\d{1,2})[.\-/월\s]+(\d{1,2})/);
  if (m) [, y, mo, d] = m.map(Number);
  else {
    m = s.match(/(?:^|\D)(\d{1,2})[./-](\d{1,2})(?!\d)/); // 문자 알림의 12/10
    if (!m) return '';
    y = new Date(Date.now() + 9 * 3600e3).getUTCFullYear();
    mo = Number(m[1]); d = Number(m[2]);
  }
  const t = s.match(/(\d{1,2}):(\d{2})(?::(\d{2}))?/);
  if (t) { h = Number(t[1]); mi = Number(t[2]); se = Number(t[3] || 0); }
  if (!(mo >= 1 && mo <= 12 && d >= 1 && d <= 31)) return '';
  return new Date(Date.UTC(y, mo - 1, d, h - 9, mi, se)).toISOString();
}

// 제목 줄 찾기 + 열 고르기
const IN_RE = /^(입금|입금액|입금금액|맡기신금액|입금\(원\)|입금금액\(원\)|입금액\(원\)|찾으신금액|받은금액)$/;
const OUT_RE = /^(출금|출금액|출금금액|지급|지급액|찾으신금액|출금\(원\)|출금금액\(원\)|지급\(원\))$/;
// 입금한 사람 이름이 들어 있을 만한 열 (앞에 있을수록 이름일 가능성이 큼)
const NAME_COLS = ['입금자', '입금자명', '보낸분', '보낸분/받는분', '받는분/보낸분', '의뢰인', '기재내용', '거래기록사항', '기록사항', '내용', '거래내용', '적요', '메모', '송금메모', '통장표시내용', '상대계좌예금주명', '상대예금주', '거래처'];

function findHeader(grid) {
  for (let r = 0; r < Math.min(grid.length, 30); r++) {
    const h = grid[r].map(squash);
    const hasMoney = h.some((c) => IN_RE.test(c) || /^거래금액/.test(c));
    const hasText = h.some((c) => NAME_COLS.includes(c));
    if (hasMoney && hasText) return r;
  }
  return -1;
}

function fromGrid(grid) {
  const hi = findHeader(grid);
  if (hi < 0) return null;
  const head = grid[hi].map(squash);
  const idx = (re) => head.findIndex((c) => re.test(c));
  const inCol = head.findIndex((c) => IN_RE.test(c) && c !== '찾으신금액');
  const outCol = idx(OUT_RE);
  const amtCol = idx(/^거래금액/);
  const kindCol = idx(/^(구분|거래구분|입출금구분|거래유형|거래 유형)$/);
  const dateCol = idx(/(거래일시|거래일자|거래일|일시|일자|날짜)/);
  const timeCol = idx(/^(거래시간|시간|시각)$/);
  const textCols = NAME_COLS.map((n) => head.indexOf(n)).filter((i) => i >= 0);

  const out = [];
  grid.slice(hi + 1).forEach((r, i) => {
    let amount = 0;
    if (inCol >= 0) amount = num(r[inCol]);
    else if (amtCol >= 0) {
      const a = num(r[amtCol]);
      const kind = kindCol >= 0 ? String(r[kindCol] || '') : '';
      if (/출금|지급|결제/.test(kind)) amount = 0;
      else if (/입금/.test(kind)) amount = Math.abs(a);
      else amount = a > 0 ? a : 0; // 토스처럼 출금이 음수인 경우
    }
    if (outCol >= 0 && num(r[outCol]) > 0 && inCol < 0) amount = 0;
    if (amount <= 0) return;
    const texts = textCols.map((c) => String(r[c] ?? '').trim()).filter(Boolean);
    // 표시용 이름: 은행 거래 종류(타행이체 등)가 아닌 첫 글자
    const name = texts.find((t) => !/^(타행|인터넷|모바일|스마트|폰뱅킹|자동|대체|입금|이체|오픈뱅킹|CMS|펌뱅킹|창구|ATM|전자금융|체크|카드)/i.test(t)) || texts[0] || '';
    out.push({
      key: `r${hi + 2 + i}`,
      row: hi + 2 + i,
      at: dateCol >= 0 ? parseWhen(r[dateCol], timeCol >= 0 ? r[timeCol] : '') : '',
      amount,
      name,
      text: texts.join(' '),
    });
  });
  return out;
}

// 입금 알림 문자 (예: "[Web발신] 농협 입금50,000원 12/10 14:32 351-****-1234 홍길동 잔액1,234,000")
const STOP = new Set(['보냈어요', '보냈습니다', '입금되었습니다', '입금됐어요', '알림', '님이', '입금', '출금', '잔액', '농협', '국민', '신한', '우리', '하나', '기업', '카카오뱅크', '토스', '토스뱅크', '케이뱅크', '새마을', '우체국', '수협', '신협', '웹발신', 'Web발신', '이체', '타행', '타행이체', '모바일', '인터넷', '스마트', '오픈뱅킹', '원', '누적', '입금액', '계좌']);
const BANK_RE = /(은행|뱅크|국민|농협|신한|우리|하나|기업|씨티|수협|신협|새마을|우체국|저축|증권|^KB|^NH|^IBK|^SC|발신)/i;
const AMT_IN = /입금\s*:?\s*([\d,]+)\s*원?|([\d,]{3,})\s*원\s*(?:이\s*)?입금|([\d,]{3,})\s*원\s*을?\s*(?:보냈|보내셨|입금)/;
const BANK_START = /^(\[Web발신\]|\[국외발신\]|\[(?:[^\]]*?(?:은행|뱅크|농협|국민|신한|우리|하나|기업|수협|신협|새마을|우체국|KB|NH|IBK)[^\]]*)\]|(?:NH|KB|IBK|SC)?\s*(?:농협|국민|신한|우리|하나|기업|카카오뱅크|토스뱅크|토스|케이뱅크|새마을|우체국|수협|신협|씨티|SC제일|부산|대구|경남|광주|전북|제주)(?:은행|뱅크)?(?=[\s\d:]|입금|$))/;

// 여러 문자를 한 번에 붙여넣어도 한 통씩 나눔.
// 빈 줄, [Web발신], 은행 이름으로 시작하는 줄, 또는 금액이 이미 있는데 새 입금 금액이 나오면 새 문자로 봄.
export function splitMessages(text) {
  const lines = String(text || '').replace(/\r/g, '').split('\n');
  const out = [];
  let cur = [];
  const hasAmt = (ls) => ls.some((l) => AMT_IN.test(l) || /[\d,]{4,}\s*원/.test(l.replace(/잔액\s*:?\s*[\d,]+\s*원?/g, '')));
  const flush = () => { const b = cur.join(' ').replace(/\s+/g, ' ').trim(); if (b) out.push(b); cur = []; };
  for (const raw of lines) {
    const l = raw.trim();
    if (!l) { flush(); continue; }
    const startsNew = BANK_START.test(l) || (AMT_IN.test(l) && hasAmt(cur));
    if (startsNew && cur.length && !(cur.length === 1 && /^\[(Web|국외)발신\]$/.test(cur[0]))) flush();
    cur.push(l);
  }
  flush();
  return out;
}

function fromMessages(text) {
  const seen = new Set();
  const list = splitMessages(text).filter((b) => (seen.has(b) ? false : seen.add(b))); // 같은 문자 두 번 붙여넣기 방지
  const out = [];
  list.forEach((b, i) => {
    if (/출금|지급|결제|승인/.test(b) && !/입금|보냈|보내셨/.test(b)) return;
    const m = b.match(AMT_IN) || b.replace(/잔액\s*:?\s*[\d,]+\s*원?/g, ' ').match(/([\d,]{4,})\s*원/);
    const amount = m ? num(m[1] || m[2] || m[3]) : 0;
    if (amount <= 0) return;
    // "홍길동님이 50,000원을 보냈어요" 같은 알림은 '님' 앞이 이름
    const nim = b.match(/([가-힣A-Za-z]{2,10})\s*님\s*(?:이|께서)?\s*[\d,]*\s*원?\s*을?\s*(?:보냈|보내셨|입금)/);
    // 이름 후보: 금액·날짜·계좌·잔액을 지우고 남은 한글 낱말
    const rest = b
      .replace(/잔액\s*:?\s*[\d,]+\s*원?/g, ' ')
      .replace(/[\d,]+\s*원/g, ' ')
      .replace(/\[[^\]]*\]/g, ' ')
      .replace(/[\d*\-/:.]+/g, ' ');
    const words = rest.split(/[\s|,()]+/).map((w) => w.replace(/입금$/, ''))
      .filter((w) => /^[가-힣A-Za-z]{2,10}$/.test(w) && !STOP.has(w) && !BANK_RE.test(w));
    out.push({ key: `m${i}`, row: i + 1, at: parseWhen(b), amount, name: nim ? nim[1] : words[0] || '', text: b });
  });
  return out;
}

const gridOf = (wb) => {
  const sheet = wb.Sheets[wb.SheetNames[0]];
  return XLSX.utils.sheet_to_json(sheet, { header: 1, raw: false, defval: '' }).map((r) => r.map((c) => String(c ?? '').trim()));
};

export async function parseDepositFile(file) {
  const buf = await file.arrayBuffer();
  let wb;
  // CSV 는 한국 은행이 EUC-KR(cp949)로 주는 경우가 많아서 글자가 깨지면 다시 읽음
  if (/\.(csv|txt)$/i.test(file.name)) {
    let text = new TextDecoder('utf-8').decode(buf);
    if (text.includes('�')) {
      try { text = new TextDecoder('euc-kr').decode(buf); } catch { /* 브라우저가 euc-kr 을 모르면 그대로 */ }
    }
    return parseDepositText(text);
  }
  wb = XLSX.read(buf, { type: 'array' });
  // 시트가 여러 개면 입금 줄이 가장 많은 시트
  let best = null;
  for (const n of wb.SheetNames) {
    const rows = fromGrid(gridOf({ Sheets: wb.Sheets, SheetNames: [n] }));
    if (rows && (!best || rows.length > best.length)) best = rows;
  }
  if (!best) throw new Error('입금 금액 열(입금·입금액·맡기신금액·거래금액)과 내용 열(적요·내용·보낸분 등)을 찾지 못했어요.');
  return best;
}

export function parseDepositText(text) {
  const t = String(text || '').replace(/\r/g, '');
  if (!t.trim()) return [];
  // 탭이나 쉼표로 나뉜 표면 표로 먼저 시도
  const sep = t.includes('\t') ? '\t' : null;
  if (sep || /,/.test(t.split('\n')[0] || '')) {
    const grid = t.split('\n').map((l) => (sep ? l.split('\t') : splitCsv(l)).map((c) => c.trim()));
    const rows = fromGrid(grid);
    if (rows) return rows;
  }
  return fromMessages(t);
}

function splitCsv(line) {
  const out = [];
  let cur = '', q = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') { if (q && line[i + 1] === '"') { cur += '"'; i++; } else q = !q; }
    else if (ch === ',' && !q) { out.push(cur); cur = ''; }
    else cur += ch;
  }
  out.push(cur);
  return out;
}

// ---------- 주문과 맞춰 보기 ----------
// 돈은 주문자, 받는 분, 주문서에 쓴 입금자, 또는 전혀 다른 사람(제3자)이 보낼 수 있음.
// 그래서 입금 이름을 주문의 세 이름(입금자명·주문자·받는 분들)과 모두 대조하고 금액도 봄.
// 확실 = 세 이름 중 하나가 맞고 금액도 주문 금액과 같음 → 자동 입금확인
// 확인 필요 = 이름만 맞거나(금액 다름), 금액만 맞거나(제3자가 보냈을 수 있음), 같은 사람 주문 여러 건 합계와 같음
//            → 후보 주문을 보여 주고 한 번 눌러 확인
// 이미 확인 = 이미 입금확인된 주문과 이름·금액이 같거나, 이 입금 시각으로 확인된 주문 (같은 내역을 다시 올린 경우)
// 못 찾음 = 이름도 금액도 맞는 주문이 없음
const norm = (s) => squash(s).toLowerCase().replace(/[()（）[\]·.]/g, '');
const ROLE_RANK = { 입금자명: 0, 주문자: 1, '받는 분': 2 };

// 주문의 이름들: [{ n(정리한 이름), raw, role }]
export function namesOf(o) {
  const list = [
    { raw: o.payer_name, role: '입금자명' },
    { raw: o.buyer_name, role: '주문자' },
    ...(o.shipments || []).map((s) => ({ raw: s.recipient_name, role: '받는 분' })),
  ];
  const seen = new Set();
  return list
    .map((x) => ({ ...x, n: norm(x.raw) }))
    .filter((x) => x.n.length >= 2 && !seen.has(x.n) && seen.add(x.n));
}

// 입금 이름이 주문의 누구와 맞는지 → { role, raw } 또는 null
export function nameHit(o, d) {
  const text = norm(d.text) + ' ' + norm(d.name);
  const dn = norm(d.name);
  // 은행이 이름을 잘라서 보여 주는 경우(박민수 → 박민)도 앞 글자가 같으면 맞는 걸로 봄
  const hit = namesOf(o).find((x) => text.includes(x.n) || (dn.length >= 2 && x.n.startsWith(dn)));
  return hit ? { role: hit.role, raw: String(hit.raw || '').trim() } : null;
}

const tms = (s) => (s ? new Date(s).getTime() : NaN);
// 입금 시각과 가까운 주문 먼저 (입금보다 먼저 들어온 주문 우선). 시각을 모르면 오래된 주문부터
function byCloseness(d) {
  const t = tms(d.at);
  return (a, b) => {
    if (Number.isNaN(t)) return tms(a.created_at) - tms(b.created_at) || a.id - b.id;
    const da = t - tms(a.created_at), db = t - tms(b.created_at);
    const pa = da >= 0 ? 0 : 1, pb = db >= 0 ? 0 : 1;
    return pa - pb || Math.abs(da) - Math.abs(db) || a.id - b.id;
  };
}

export function matchDeposits(deposits, orders) {
  const live = orders.filter((o) => o.status !== '취소');
  const unpaid = live.filter((o) => !o.paid_at).sort((a, b) => tms(a.created_at) - tms(b.created_at) || a.id - b.id);
  const paid = live.filter((o) => o.paid_at);
  const claimed = new Set();
  const suggested = new Set();
  const certain = [], unsure = [], already = [], none = [];

  // 시간 순서대로 (먼저 들어온 입금이 먼저 주문을 가져감)
  const list = [...deposits].sort((a, b) => (a.at || '').localeCompare(b.at || ''));
  for (const d of list) {
    const open = unpaid.filter((o) => !claimed.has(o.id));
    const named = open.map((o) => ({ o, hit: nameHit(o, d) })).filter((x) => x.hit);
    const exact = named.filter((x) => x.o.total_price === d.amount)
      .sort((a, b) => ROLE_RANK[a.hit.role] - ROLE_RANK[b.hit.role]); // 입금자명 > 주문자 > 받는 분, 같으면 오래된 주문
    if (exact.length) {
      const { o, hit } = exact[0];
      claimed.add(o.id);
      certain.push({ d, o, hit });
      continue;
    }
    // 이미 입금확인된 주문: 이 입금 시각 그대로 확인됐거나(제3자 입금을 손으로 확인한 경우 포함), 이름·금액이 같음
    const done = paid.find((o) => o.total_price === d.amount && ((d.at && o.paid_at && tms(o.paid_at) === tms(d.at)) || nameHit(o, d)));
    if (done) { already.push({ d, o: done }); continue; }

    // 같은 사람(이름이 맞는) 미입금 주문 여러 건 합계와 같음
    const byName = named.map((x) => x.o);
    if (byName.length > 1 && byName.reduce((n, o) => n + o.total_price, 0) === d.amount) {
      byName.forEach((o) => suggested.add(o.id));
      unsure.push({ d, reason: `이름이 맞는 주문 ${byName.length}건의 합계와 같아요`, cands: named.map(({ o, hit }) => ({ o, hit, amountOk: false })), together: true });
      continue;
    }
    // 후보: 금액이 같은 주문(이름 달라도 = 제3자 입금일 수 있음) + 이름이 맞는 주문(금액 다름)
    const byAmount = open.filter((o) => o.total_price === d.amount).sort(byCloseness(d));
    const cands = [
      ...byAmount.map((o) => ({ o, hit: null, amountOk: true })),
      ...named.sort((a, b) => byCloseness(d)(a.o, b.o)).map(({ o, hit }) => ({ o, hit, amountOk: false })),
    ];
    if (cands.length) {
      cands.forEach((c) => suggested.add(c.o.id));
      const parts = [];
      if (byAmount.length) parts.push(byAmount.length > 1 ? `금액이 같은 주문 ${byAmount.length}건 (이름은 달라요 · 다른 사람이 대신 보냈을 수 있어요)` : '금액은 같은데 이름이 달라요 (다른 사람이 대신 보냈을 수 있어요)');
      if (named.length) parts.push(named.length > 1 ? `이름이 맞는 주문 ${named.length}건 (금액은 달라요)` : '이름은 맞는데 금액이 달라요');
      unsure.push({ d, reason: parts.join(' · '), cands, thirdParty: !named.length });
      continue;
    }
    none.push({ d });
  }
  const waiting = unpaid.filter((o) => !claimed.has(o.id) && !suggested.has(o.id));
  return { certain, unsure, already, none, waiting };
}

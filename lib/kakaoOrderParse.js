// 카톡으로 받은 주문 글을 읽어 주문서 칸(주문자·받는 분·주소·수량)을 채울 값으로 바꿈.
// AI 없이 글자 규칙(정규식)만 씀. 완벽하지 않으므로 채운 뒤 사람이 꼭 확인하고 저장함.
//
// parseKakaoOrder(text, products) →
//   { buyer: { name, phone }, payer, amount(카톡에 쓴 금액, 없으면 null), recipients: [{ name, phone, address1, address2, memo, qty: { [product_id]: n }, unknownItems: [] }], notes: [] }

const PHONE_RE = /(?<!\d)(01[016789]|0[2-6]\d?|070)[\s.\-)]*(\d{3,4})[\s.\-]*(\d{4})(?!\d)/g;

const SIDO = '서울|부산|대구|인천|광주|대전|울산|세종|경기|강원|충북|충남|충청북도|충청남도|전북|전남|전라북도|전라남도|경북|경남|경상북도|경상남도|제주';
const SIDO_RE = new RegExp(`(^|\\s)(${SIDO})(특별시|광역시|특별자치시|특별자치도|도|시)?(\\s|$)`);
// 시·군·구 다음에 길·동 이름이 오면 주소로 봄 ("강남구 테헤란로", "서귀포시 남원읍")
const ADDR_RE = /[가-힣]+(시|군|구)\s+[가-힣0-9]+(로|길|동|읍|면|리|가)(\s|\d|$)/;
const ROAD_RE = /[가-힣0-9]+(로|길)\s*\d+(-\d+)?/;
// 주소 중 '여기까지가 기본 주소': 도로명+건물번호 또는 동·리+번지
const MAIN_END_RE = /([가-힣0-9.]+(로|길)\s*\d+(-\d+)?(번길\s*\d+(-\d+)?)?|[가-힣0-9]+(동|리|가)\s+\d+(-\d+)?(번지)?)/;

const NUM_WORDS = { 한: 1, 하나: 1, 두: 2, 둘: 2, 세: 3, 셋: 3, 석: 3, 네: 4, 넷: 4, 다섯: 5, 여섯: 6, 일곱: 7, 여덟: 8, 아홉: 9, 열: 10 };
const UNIT = '박스|상자|box|BOX|Box|개|짝|박';
const KG = 'kg|KG|Kg|키로|킬로|k|K';

// 이름으로 보면 안 되는 흔한 말
const NOT_NAME = new Set(('안녕하세요 안녕하십니까 감사합니다 고맙습니다 부탁드립니다 부탁드려요 부탁해요 주문 주문이요 주문합니다 주문할게요 ' +
  '귤 감귤 한라봉 천혜향 레드향 황금향 입금 입금했어요 입금완료 송금 계좌 배송 택배 보내주세요 보내 주세요 수고하세요 사장님 ' +
  '네 예 넵 감사 문의 확인 받는분 보내는분 주문자 주소 연락처 전화 이름 수량 메모 요청 요청사항 경비실 문앞 부재시 사진 이모티콘 동영상').split(' '));

const LABEL_RE = /^(이\s*름|성\s*함|성\s*명|연\s*락\s*처|전\s*화(번호)?|핸드폰|휴대폰|폰|H\.?P|주\s*소|배송지|수\s*량|품\s*목|상\s*품|주문\s*내용|메\s*모|요청(사항)?|배송\s*메모|비\s*고)\s*[:：=\-]?\s*/i;
const BUYER_LABEL_RE = /^(주문자|주문하신\s*분|주문인|보내는\s*(분|사람|이)|발송인|발송자|보내시는\s*분)\s*(\d+)?\s*[:：=\-]?\s*/;
const RECIP_LABEL_RE = /^(받는\s*(분|사람|이)|받으시는\s*분|수령인|수령자|수취인|수신인|배송지)\s*(\d+)?\s*[:：=\-]?\s*/;
const PAYER_RE = /(입금자(명)?|입금\s*이름|예금주)\s*[:：=\-]?\s*([가-힣a-zA-Z]{2,10})/;
const MEMO_RE = /^(메\s*모|요청(사항)?|배송\s*메모|비\s*고)\s*[:：=\-]?\s*/;
const MEMO_HINT_RE = /(부재\s*시|경비실|문\s*앞|현관|택배함|무인함|전화\s*(주시|부탁|후)|연락\s*(주시|부탁|후))/;

const emptyRecipient = () => ({ name: '', phone: '', address1: '', address2: '', memo: '', qty: {}, unknownItems: [], _items: false });

// 카톡 대화 복사 때 붙는 군더더기 지우기: "[홍길동] [오후 3:21] ", "2026년 12월 13일 토요일", "홍길동 : " (PC 내보내기)
function cleanLine(line) {
  let s = line.replace(/\u200b|\ufeff/g, '').trim();
  if (/^-*\s*\d{4}년\s*\d{1,2}월\s*\d{1,2}일.*-*$/.test(s)) return '';
  s = s.replace(/^\[[^\]]{1,20}\]\s*\[(오전|오후)\s*\d{1,2}:\d{2}\]\s*/, '');
  s = s.replace(/^\d{4}[.\-/]\s*\d{1,2}[.\-/]\s*\d{1,2}\.?\s*(오전|오후)?\s*\d{1,2}:\d{2},?\s*[^:]{1,20}\s:\s/, '');
  s = s.replace(/^(사진|이모티콘|동영상)$/, '');
  return s.trim();
}

const toPhone = (a, b, c) => `${a}-${b}-${c}`;

function numFrom(word) {
  if (!word) return 1;
  if (/^\d+$/.test(word)) return Number(word);
  return NUM_WORDS[word] || 1;
}

// 한 줄에서 상품 수량 찾기 → [{ kg, name, qty, text }]
function findItems(line, products) {
  const found = [];
  const numW = `(\\d+|${Object.keys(NUM_WORDS).sort((a, b) => b.length - a.length).join('|')})`;
  // 상품 이름 목록 (긴 이름 먼저)
  const names = [...new Set(products.map((p) => p.name).filter(Boolean))].sort((a, b) => b.length - a.length);
  const nameAlt = names.map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
  const re = new RegExp(
    `(${nameAlt ? `(${nameAlt})\\s*` : '()'})?` +                 // 상품 이름 (선택)
    `(?:(\\d+(?:\\.\\d+)?)\\s*(?:${KG})(?![가-힣a-zA-Z]))?\\s*` +   // 무게 (선택)
    `(?:[x×X*]\\s*)?` +
    `(?:${numW}\\s*(?:${UNIT})|[x×X*]\\s*(\\d+))`,                 // 수량 + 단위, 또는 x2
    'g'
  );
  let m;
  while ((m = re.exec(line))) {
    const name = m[2] || '';
    const kg = m[3] ? Number(m[3]) : null;
    const qty = m[5] ? Number(m[5]) : numFrom(m[4]);
    if (!kg && !name && !/박스|상자|box|짝/i.test(m[0]) && !/[x×X*]/.test(m[0])) continue; // "2개" 만 있으면 다른 말일 수 있음
    found.push({ kg, name, qty, text: m[0].trim() });
  }
  // "10kg" 만 있고 수량이 없으면 1박스로 봄 ("10키로 보내주세요")
  if (!found.length) {
    const re2 = new RegExp(`(${nameAlt ? `(${nameAlt})\\s*` : '()'})?(\\d+(?:\\.\\d+)?)\\s*(?:${KG})(?![가-힣a-zA-Z0-9])`, 'g');
    while ((m = re2.exec(line))) found.push({ kg: Number(m[3]), name: m[2] || '', qty: 1, text: m[0].trim() });
  }
  return found;
}

// 무게·이름으로 상품 고르기. 못 고르면 null
function matchProduct(item, products) {
  let list = products;
  if (item.name) list = list.filter((p) => p.name === item.name);
  if (item.kg != null) list = list.filter((p) => Number(p.weight_kg) === item.kg);
  if (list.length === 1) return list[0];
  if (!item.name && item.kg == null) return defaultProduct(products);
  return null;
}

// 무게를 안 쓰면 보통 10kg (사용자 확인 2026-12-13). 10kg 상품이 여럿이면 목록 맨 앞 것
export function defaultProduct(products) {
  if (products.length === 1) return products[0];
  return products.find((p) => Number(p.weight_kg) === DEFAULT_KG) || null;
}
const DEFAULT_KG = 10;

// 주소를 기본 주소(검색용)와 상세 주소(동·호수)로 나눔
export function splitAddress(addr) {
  const s = addr.replace(/\s+/g, ' ').trim();
  const m = MAIN_END_RE.exec(s);
  if (!m) return { address1: s, address2: '' };
  const end = m.index + m[0].length;
  return { address1: s.slice(0, end).trim(), address2: s.slice(end).replace(/^[\s,]+/, '').trim() };
}

const isAddressLike = (s) => SIDO_RE.test(s) || ADDR_RE.test(s) || ROAD_RE.test(s);
const isDetailOnly = (s) => /^[가-힣a-zA-Z0-9\s\-()]*\d+\s*(동|호|층)(\s*\d+\s*(호|층))?\s*\)?$/.test(s) || /^[가-힣a-zA-Z0-9\s]*(아파트|빌라|오피스텔|맨션|타운|하이츠)[가-힣a-zA-Z0-9\s\-]*$/.test(s);

function nameFrom(s) {
  const t = s.replace(/[!?.~,]+$/g, '').replace(/님$/, '').trim();
  if (!/^[가-힣]{2,5}$|^[a-zA-Z][a-zA-Z ]{1,20}$/.test(t)) return '';
  if (NOT_NAME.has(t) || /(요|다|까|죠|네요|세요|니다|해|줘|용|함|임)$/.test(t) && t.length > 3) return '';
  if (NOT_NAME.has(t)) return '';
  return t;
}

export function parseKakaoOrder(text, products = []) {
  const out = { buyer: { name: '', phone: '' }, payer: '', amount: null, recipients: [], notes: [] };
  const lines = String(text || '').split(/\r?\n/).map(cleanLine);

  let cur = emptyRecipient();
  let role = 'recipient'; // 'buyer' 이면 이름·번호를 주문자 칸으로
  const loose = []; // 사람 정보 없이 나온 수량 (예: 맨 위 "10kg 2박스씩 두 곳")
  const all = [];

  const hasPerson = (r) => !!(r.name || r.phone || r.address1);
  const flush = () => {
    if (hasPerson(cur) || cur._items) all.push(cur);
    cur = emptyRecipient();
  };

  const addItems = (items, line) => {
    for (const it of items) {
      const p = matchProduct(it, products);
      if (p) cur.qty[p.id] = (cur.qty[p.id] || 0) + it.qty;
      else cur.unknownItems.push(it.text);
      cur._items = true;
    }
    if (/각|씩/.test(line)) cur._each = true;
  };

  for (let raw of lines) {
    if (!raw) { if (cur.phone && cur.address1) flush(); continue; }
    let line = raw;

    // 입금자명
    const pm = PAYER_RE.exec(line);
    if (pm) { out.payer = pm[3]; line = line.replace(pm[0], '').trim(); if (!line) continue; }
    // "입금은 아들 이름 김준호로 했어요" 처럼 이름 뒤에 '로'
    const pm2 = /입금|송금/.test(line) && /([가-힣]{2,4}?)(?:으로|로)\s*(입금|송금|했|보냈|넣었)/.exec(line);
    if (pm2 && nameFrom(pm2[1])) { out.payer = pm2[1]; continue; }

    // 금액만 있는 줄 ("30000", "35,000원") → 맞춰 보기용
    const am = /^(\d{1,3}(,\d{3})+|\d{4,7})\s*(원)?$/.exec(line.replace(/\s/g, ''));
    if (am && !(am[1].startsWith('0') && am[1].length >= 9)) { out.amount = Number(am[1].replace(/,/g, '')); continue; }

    // 번호 머리 "1." "2)" "①"
    const num = /^(\d{1,2}[.)]|[①②③④⑤⑥⑦⑧⑨⑩])\s*/.exec(line);
    if (num && !PHONE_RE.test(line.slice(0, 4))) { if (hasPerson(cur)) flush(); line = line.slice(num[0].length); role = 'recipient'; }
    PHONE_RE.lastIndex = 0;

    // 주문자/받는 분 머리말
    const bl = BUYER_LABEL_RE.exec(line);
    if (bl) { if (role !== 'buyer' && hasPerson(cur)) flush(); role = 'buyer'; line = line.slice(bl[0].length); }
    const rl = !bl && RECIP_LABEL_RE.exec(line);
    if (rl) {
      if (role === 'buyer' || hasPerson(cur)) { if (role !== 'buyer') flush(); }
      role = 'recipient'; line = line.slice(rl[0].length);
    }

    // 메모
    const mm = MEMO_RE.exec(line);
    if (mm) { const v = line.slice(mm[0].length).trim(); if (v) cur.memo = cur.memo ? `${cur.memo} ${v}` : v; continue; }

    // 칸 이름 지우기 ("이름:", "주소:")
    let label = '';
    for (let i = 0; i < 3; i++) {
      const lm = LABEL_RE.exec(line);
      if (!lm) break;
      label = lm[1].replace(/\s/g, ''); line = line.slice(lm[0].length);
    }
    line = line.trim();
    if (!line) continue;

    // 전화번호
    const phones = [];
    line = line.replace(PHONE_RE, (_m, a, b, c) => { phones.push(toPhone(a, b, c)); return ' \u0000 '; });
    PHONE_RE.lastIndex = 0;

    // 수량
    const items = role === 'buyer' ? [] : findItems(line, products);
    let rest = line;
    for (const it of items) rest = rest.replace(it.text, ' ');

    // 한 줄에 "이름 번호 주소" 가 같이 있으면 번호 앞뒤로 나눔
    const parts = rest.split('\u0000').map((s) => s.replace(/[,/|]+/g, ' ').replace(/\s+/g, ' ').trim());

    if (role === 'buyer') {
      for (const p of parts) { const n = nameFrom(p); if (n && !out.buyer.name) out.buyer.name = n; }
      if (phones[0] && !out.buyer.phone) out.buyer.phone = phones[0];
      if (phones.length || out.buyer.name) {
        // 주문자 줄 다음은 보통 받는 분이므로 번호까지 나오면 받는 분으로 돌아감
        if (out.buyer.phone) role = 'recipient';
      }
      continue;
    }

    // 사람 칸 채우기 (이미 찬 칸이 또 나오면 다음 받는 분으로)
    const setField = (k, v) => { if (cur[k] && k !== 'memo') flush(); cur[k] = v; };

    const segs = [];
    parts.forEach((p, i) => { if (p) segs.push(p); if (i < phones.length) segs.push({ phone: phones[i] }); });

    for (const seg of segs) {
      if (typeof seg === 'object') { setField('phone', seg.phone); continue; }
      let s = seg;
      if (label === '이름' || label === '성함' || label === '성명') { const n = nameFrom(s) || s; setField('name', n); continue; }
      if (label === '주소' || label === '배송지' || isAddressLike(s)) {
        // "홍길동 서울시 ..." 처럼 이름이 주소 앞에 붙은 경우
        const lead = /^([가-힣]{2,4})\s+(.+)$/.exec(s);
        if (lead && nameFrom(lead[1]) && !SIDO_RE.test(`${lead[1]} `) && !/(시|군|구|도)$/.test(lead[1]) && isAddressLike(lead[2])) {
          setField('name', lead[1]); s = lead[2];
        }
        const { address1, address2 } = splitAddress(s);
        setField('address1', address1); cur.address2 = address2;
        continue;
      }
      if (cur.address1 && isDetailOnly(s)) { cur.address2 = cur.address2 ? `${cur.address2} ${s}` : s; continue; }
      if (MEMO_HINT_RE.test(s)) { cur.memo = cur.memo ? `${cur.memo} ${s}` : s; continue; }
      let n = nameFrom(s);
      // "2박스요 김민지" 처럼 짧은 덩어리 안의 이름 하나
      if (!n) {
        const toks = s.split(' ');
        const cands = toks.map(nameFrom).filter((t) => t && t.length <= 4);
        if (toks.length <= 3 && cands.length === 1) n = cands[0];
      }
      if (n) {
        // 이름 줄이 새로 나오면: 지금 사람이 이미 번호나 주소까지 있으면 다음 받는 분
        if (cur.name || (cur.phone && cur.address1)) flush();
        cur.name = n;
      }
    }

    if (items.length) {
      // 수량만 있는 줄: 사람 정보 없이 맨 처음 나오면 '공통 수량' 후보
      if (!hasPerson(cur) && !cur._items && all.length === 0 && !phones.length) {
        const tmp = cur; addItems(items, line); loose.push(tmp); cur = emptyRecipient(); continue;
      }
      addItems(items, line);
    }
  }
  flush();

  // 사람 없이 수량만 있는 묶음 → 바로 앞 받는 분(수량 없는)에게 붙임
  const people = [];
  for (const r of all) {
    if (!hasPerson(r)) {
      const prev = [...people].reverse().find((p) => !p._items) || people[people.length - 1];
      if (prev) { mergeItems(prev, r); continue; }
      loose.push(r); continue;
    }
    people.push(r);
  }
  // 맨 위 공통 수량: 받는 분이 하나면 그분 것, 여럿이면 "각/씩"일 때만 모두에게
  for (const l of loose) {
    const empty = people.filter((p) => !p._items);
    if (people.length === 1 && empty.length === 1) mergeItems(people[0], l);
    else if (l._each) empty.forEach((p) => mergeItems(p, l));
    else if (empty.length === 1) mergeItems(empty[0], l);
    else out.notes.push(`수량 "${l.unknownItems.join(', ') || describe(l, products)}" 을 어느 받는 분에게 넣을지 몰라서 비워 뒀어요.`);
  }

  // 수량을 아예 안 쓴 받는 분 → 기본 10kg 1박스
  const def = defaultProduct(products);
  const ambiguous = out.notes.length > 0;
  for (const p of people) {
    if (!p._items && def && !ambiguous) { p.qty[def.id] = 1; p._default = true; }
  }

  // 받는 분이 없고 주문자만 있으면 주문자가 받는 분
  if (!people.length && (out.buyer.name || out.buyer.phone)) {
    const r = emptyRecipient(); r.name = out.buyer.name; r.phone = out.buyer.phone; people.push(r);
  }

  out.recipients = people.map((r) => ({
    name: r.name, phone: r.phone, address1: r.address1, address2: r.address2, memo: r.memo,
    qty: r.qty, unknownItems: r.unknownItems, defaulted: !!r._default,
  }));
  out.recipients.forEach((r, i) => {
    const who = out.recipients.length > 1 ? `받는 분 ${i + 1}: ` : '';
    const miss = [!r.name && '이름', !r.phone && '연락처', !r.address1 && '주소', !Object.keys(r.qty).length && '수량'].filter(Boolean);
    if (r.unknownItems.length) out.notes.push(`${who}"${r.unknownItems.join(', ')}" 은 어떤 상품인지 몰라서 수량을 비워 뒀어요.`);
    else if (miss.length) out.notes.push(`${who}${miss.join('·')}을(를) 못 찾았어요.`);
    if (r.defaulted && def) out.notes.push(`${who}수량이 없어서 ${def.name} ${Number(def.weight_kg)}kg 1박스로 넣었어요.`);
  });
  return out;
}

function mergeItems(to, from) {
  for (const [id, q] of Object.entries(from.qty)) to.qty[id] = (to.qty[id] || 0) + q;
  to.unknownItems.push(...from.unknownItems);
  to._items = to._items || from._items;
}

function describe(r, products) {
  return Object.entries(r.qty).map(([id, q]) => {
    const p = products.find((x) => x.id === Number(id));
    return p ? `${p.name} ${Number(p.weight_kg)}kg ${q}박스` : '';
  }).filter(Boolean).join(', ');
}

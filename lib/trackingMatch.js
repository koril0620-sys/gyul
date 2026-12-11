import { trackingList } from './format';

// 송장 엑셀(parseTrackingFile 결과)의 받는 사람 묶음을 주문 배송지와 짝지음.
// 돌려주는 값: { picked: [{ o, s, nos: Set, mismatch }], missed: [{ name, row, reason }] }
//
// 짝 찾기 순서 (앞 단계에서 후보가 나오면 그 후보로 고름)
//   1) 이름 + 전화번호   2) 전화번호만   3) 이름 + 주소   4) 이름만 (그런 배송지가 한 곳일 때만)
// 후보가 여럿이면: 이미 같은 송장이 든 곳 → 주소 → 상품·수량 → 송장이 아직 없는 곳 중 주문번호가 가장 작은 곳
//
// 대상 주문: 취소·개인정보 파기가 아닌 모든 주문 (접수·발송중·발송완료·배송완료).
// 송장을 넣기 전에 '발송완료'로 먼저 바꿔 두는 경우가 있어서 발송완료·배송완료도 포함.
// 단, 발송완료·배송완료인데 이미 다른 송장이 들어 있는 배송지는 지난 주문이라 보고 빼 둠.

const name0 = (v) => String(v || '').replace(/\s/g, '');
const tel0 = (v) => String(v || '').replace(/\D/g, '');
const addr0 = (v) => String(v || '').replace(/[\s,.()\-]/g, '');
const itemLabel = (it) => it.products?.ship_name?.trim() || `${it.products?.name}${Number(it.products?.weight_kg)}k`;
const sameAddr = (a, b) => a && b && (a === b || a.includes(b) || b.includes(a));

export function matchTracking(groups, orders) {
  const all = [];
  for (const o of orders || []) {
    if (o.purged_at || o.status === '취소') continue;
    for (const s of o.shipments || []) {
      all.push({
        o, s,
        name: name0(s.recipient_name),
        tel: tel0(s.recipient_phone),
        addr: addr0(`${s.address1 || ''}${s.address2 || ''}`),
        nos: trackingList(s.tracking_no),
        done: ['발송완료', '배송완료'].includes(o.status),
      });
    }
  }

  const picked = {}; // 배송지 id → { o, s, nos: Set, mismatch }
  const missed = [];
  for (const g of groups) {
    const gn = name0(g.name), gt = tel0(g.phone), ga = addr0(g.address);
    const has = (c) => c.nos.some((no) => g.trackings.includes(no));
    // 발송완료·배송완료 + 다른 송장이 이미 있음 → 지난 주문, 후보에서 뺌 (이 송장이 이미 들어 있으면 남김)
    const usable = (c) => has(c) || !(c.done && c.nos.length);
    const steps = [
      (c) => c.name === gn && gt && c.tel === gt,
      (c) => gt.length >= 9 && c.tel === gt,
      (c) => c.name === gn && sameAddr(c.addr, ga),
      (c) => c.name === gn,
    ];
    let cands = [];
    let found = false;
    let step = -1;
    for (const [i, f] of steps.entries()) {
      const hit = all.filter(f);
      if (!hit.length) continue;
      found = true;
      cands = hit.filter(usable);
      step = i;
      if (cands.length) break;
    }
    // 이름만 같은 경우는 동명이인일 수 있어서, 그런 배송지가 딱 한 곳일 때만 넣음
    if (step === 3 && cands.length > 1 && !cands.some(has)) cands = [];

    if (cands.length > 1) {
      const already = cands.filter(has);
      if (already.length) cands = already;
    }
    if (cands.length > 1) {
      const a = cands.filter((c) => sameAddr(c.addr, ga));
      if (a.length) cands = a;
    }
    if (cands.length > 1) {
      const b = cands.filter((c) => {
        const qty = (c.s.shipment_items || []).filter((it) => itemLabel(it) === g.product).reduce((n, it) => n + it.qty, 0);
        return qty > 0 && qty === g.qty;
      });
      if (b.length) cands = b;
    }
    if (cands.length > 1) {
      const empty = cands.filter((c) => !c.nos.length && !picked[c.s.id]).sort((x, y) => x.o.id - y.o.id || x.s.seq - y.s.seq);
      cands = empty.slice(0, 1);
    }
    if (cands.length !== 1) {
      missed.push({
        name: g.name, row: g.row, trackings: g.trackings,
        reason: !found ? '주문 없음' : '같은 분 배송지가 여러 곳이라 못 고름',
      });
      continue;
    }
    const { o, s } = cands[0];
    const p = (picked[s.id] ||= { o, s, nos: new Set(), mismatch: false });
    g.trackings.forEach((no) => p.nos.add(no));
    if (g.mismatch) p.mismatch = true;
  }
  return { picked: Object.values(picked), missed };
}

'use client';

import { useEffect, useMemo, useState } from 'react';
import Script from 'next/script';
import { supabase } from '@/lib/supabase';
import { won, productLabel, phone } from '@/lib/format';

const digits = (v) => String(v || '').replace(/\D/g, '');
const qtyOf = (s) => {
  const q = {};
  for (const it of s.shipment_items || []) q[it.product_id] = (q[it.product_id] || 0) + it.qty;
  return q;
};

// 주문 고치기: 주문자·입금자·추천인, 받는 분별 이름·연락처·주소·메모·상품 수량.
// 이미 있던 상품은 주문할 때 단가를 그대로 쓰고, 새로 넣은 상품만 지금 가격으로 계산.
// 주문 금액(total_price)은 저장할 때 다시 계산.
export default function OrderEdit({ order, products, onClose, onSaved, notify }) {
  const [buyer, setBuyer] = useState({
    buyer_name: order.buyer_name || '', buyer_phone: phone(order.buyer_phone),
    payer_name: order.payer_name || '', referrer_name: order.referrer_name || '',
  });
  const [ships, setShips] = useState(() =>
    [...(order.shipments || [])].sort((a, b) => a.seq - b.seq).map((s) => ({
      id: s.id, seq: s.seq,
      recipient_name: s.recipient_name || '', recipient_phone: phone(s.recipient_phone),
      zipcode: s.zipcode || '', address1: s.address1 || '', address2: s.address2 || '', memo: s.memo || '',
      qty: qtyOf(s), orig: s,
    }))
  );
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    const esc = (e) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', esc);
    return () => window.removeEventListener('keydown', esc);
  }, [onClose]);

  // 상품 칸: 판매 중인 상품 + 이 주문에 이미 들어 있는 상품
  const used = useMemo(() => new Set((order.shipments || []).flatMap((s) => (s.shipment_items || []).map((it) => it.product_id))), [order]);
  const prodList = products.filter((p) => p.is_active || used.has(p.id));
  // 단가: 이미 있던 상품은 주문 당시 단가, 새 상품은 현재 가격
  const unitOf = (s, pid) => s.orig.shipment_items?.find((it) => it.product_id === pid)?.unit_price ?? products.find((p) => p.id === pid)?.price ?? 0;
  const total = ships.reduce((n, s) => n + Object.entries(s.qty).reduce((m, [pid, q]) => m + (Number(q) || 0) * unitOf(s, Number(pid)), 0), 0);

  const setShip = (i, patch) => setShips((xs) => xs.map((s, j) => (j === i ? { ...s, ...patch } : s)));
  const setQty = (i, pid, v) => setShips((xs) => xs.map((s, j) => (j === i ? { ...s, qty: { ...s.qty, [pid]: Math.max(0, Number(v) || 0) } } : s)));

  function openPostcode(i) {
    const Postcode = window.kakao?.Postcode || window.daum?.Postcode;
    if (!Postcode) { setError('주소 검색을 불러오는 중이에요. 잠시 후 다시 눌러 주세요.'); return; }
    new Postcode({ oncomplete: (d) => setShip(i, { zipcode: d.zonecode, address1: d.roadAddress || d.jibunAddress, address2: '' }) }).open();
  }

  async function save() {
    setError('');
    if (!buyer.buyer_name.trim() || digits(buyer.buyer_phone).length < 9) return setError('주문자 이름과 연락처를 확인해 주세요.');
    for (const s of ships) {
      if (!s.recipient_name.trim() || !s.address1.trim()) return setError(`받는 분 ${s.seq}의 이름과 주소를 확인해 주세요.`);
      if (!Object.values(s.qty).some((q) => q > 0)) return setError(`받는 분 ${s.seq}에게 보낼 상품이 하나 이상 있어야 해요.`);
    }
    setSaving(true);
    const fail = (msg) => { setSaving(false); setError(msg); };

    for (const s of ships) {
      const { error: e1 } = await supabase.from('shipments').update({
        recipient_name: s.recipient_name.trim(),
        recipient_phone: digits(s.recipient_phone),
        zipcode: s.zipcode.trim() || null,
        address1: s.address1.trim(),
        address2: s.address2.trim() || null,
        memo: s.memo.trim() || null,
      }).eq('id', s.id);
      if (e1) return fail('받는 분 저장 실패: ' + e1.message);

      // 상품 수량: 같은 상품 줄이 여러 개면 첫 줄에 합치고 나머지는 지움
      const items = s.orig.shipment_items || [];
      const orig = qtyOf(s.orig);
      for (const [k, q] of Object.entries(s.qty)) {
        const pid = Number(k);
        if ((orig[pid] || 0) === q) continue;
        const rows = items.filter((it) => it.product_id === pid);
        if (q === 0) {
          if (rows.length) {
            const { error } = await supabase.from('shipment_items').delete().in('id', rows.map((r) => r.id));
            if (error) return fail('상품 저장 실패: ' + error.message);
          }
        } else if (rows.length) {
          const { error } = await supabase.from('shipment_items').update({ qty: q }).eq('id', rows[0].id);
          if (error) return fail('상품 저장 실패: ' + error.message);
          if (rows.length > 1) await supabase.from('shipment_items').delete().in('id', rows.slice(1).map((r) => r.id));
        } else {
          const price = products.find((p) => p.id === pid)?.price ?? 0;
          const { error } = await supabase.from('shipment_items').insert({ shipment_id: s.id, product_id: pid, qty: q, unit_price: price });
          if (error) return fail('상품 저장 실패: ' + error.message);
        }
      }
    }

    const { error: e2 } = await supabase.from('orders').update({
      buyer_name: buyer.buyer_name.trim(),
      buyer_phone: digits(buyer.buyer_phone),
      payer_name: buyer.payer_name.trim() || null,
      referrer_name: buyer.referrer_name.trim() || null,
      total_price: total,
    }).eq('id', order.id);
    if (e2) return fail('주문 저장 실패: ' + e2.message);

    setSaving(false);
    notify(`주문 ${order.id}번을 고쳤어요`);
    onSaved();
  }

  const shipped = order.status !== '접수';
  return (
    <div className="modal-back" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <Script src="https://t1.kakaocdn.net/mapjsapi/bundle/postcode/prod/postcode.v2.js" strategy="lazyOnload" />
      <div className="modal" role="dialog" aria-modal="true" aria-label={`주문 ${order.id}번 고치기`}>
        <div className="modal-head">
          <h2>주문 {order.id}번 고치기</h2>
          <button className="btn-text" onClick={onClose}>닫기</button>
        </div>
        <div className="modal-body">
          {shipped && <div className="error">이미 {order.status} 상태인 주문이에요. 택배를 이미 접수했다면 택배사에도 따로 바꿔 주세요.</div>}
          <div className="edit-grid">
            <div className="field"><label>주문자</label><input className="input" value={buyer.buyer_name} onChange={(e) => setBuyer({ ...buyer, buyer_name: e.target.value })} /></div>
            <div className="field"><label>주문자 연락처</label><input className="input" inputMode="tel" type="tel" value={buyer.buyer_phone} onChange={(e) => setBuyer({ ...buyer, buyer_phone: e.target.value })} /></div>
            <div className="field"><label>입금자 <span>(주문자와 다를 때)</span></label><input className="input" value={buyer.payer_name} onChange={(e) => setBuyer({ ...buyer, payer_name: e.target.value })} /></div>
            <div className="field"><label>추천인</label><input className="input" value={buyer.referrer_name} onChange={(e) => setBuyer({ ...buyer, referrer_name: e.target.value })} /></div>
          </div>

          {ships.map((s, i) => (
            <fieldset key={s.id} className="edit-ship">
              <legend>받는 분 {s.seq}</legend>
              <div className="edit-grid">
                <div className="field"><label>이름</label><input className="input" value={s.recipient_name} onChange={(e) => setShip(i, { recipient_name: e.target.value })} /></div>
                <div className="field"><label>연락처</label><input className="input" inputMode="tel" type="tel" value={s.recipient_phone} onChange={(e) => setShip(i, { recipient_phone: e.target.value })} /></div>
              </div>
              <div className="field">
                <label>주소</label>
                <div style={{ display: 'flex', gap: 8 }}>
                  <input className="input" style={{ width: 110 }} inputMode="numeric" aria-label="우편번호" value={s.zipcode} onChange={(e) => setShip(i, { zipcode: e.target.value })} placeholder="우편번호" />
                  <button type="button" className="btn" onClick={() => openPostcode(i)}>주소 검색</button>
                </div>
                <input className="input" aria-label="기본주소" value={s.address1} onChange={(e) => setShip(i, { address1: e.target.value })} placeholder="도로명 주소" />
                <input className="input" aria-label="상세주소" value={s.address2} onChange={(e) => setShip(i, { address2: e.target.value })} placeholder="상세주소" />
              </div>
              <div className="field"><label>배송 메모</label><input className="input" value={s.memo} onChange={(e) => setShip(i, { memo: e.target.value })} /></div>
              <div className="field">
                <label>상품 (박스)</label>
                <div className="edit-qty">
                  {prodList.map((p) => (
                    <div key={p.id} className={`edit-qty-row${s.qty[p.id] ? ' on' : ''}`}>
                      <span>{productLabel(p)} <span className="muted">{won(unitOf(s, p.id))}</span></span>
                      {/* − 숫자 + : 휴대폰에서 손가락으로 누르기 쉽게. 숫자 칸에 직접 써도 됨 */}
                      <div className="stepper">
                        <button type="button" aria-label={`${productLabel(p)} 한 박스 빼기`} disabled={!s.qty[p.id]} onClick={() => setQty(i, p.id, (s.qty[p.id] || 0) - 1)}>−</button>
                        <input
                          className="qty-input" inputMode="numeric" aria-label={`${productLabel(p)} 박스 수`}
                          value={s.qty[p.id] || 0} onChange={(e) => setQty(i, p.id, e.target.value.replace(/\D/g, ''))}
                          onFocus={(e) => e.target.select()}
                        />
                        <button type="button" aria-label={`${productLabel(p)} 한 박스 더하기`} onClick={() => setQty(i, p.id, (s.qty[p.id] || 0) + 1)}>+</button>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </fieldset>
          ))}

          {error && <div className="error" role="alert">{error}</div>}
        </div>
        <div className="modal-foot">
          <span className="edit-total">주문 금액 <b>{won(total)}</b>{total !== order.total_price && <span className="muted"> (원래 {won(order.total_price)})</span>}</span>
          <button className="btn" onClick={onClose}>그만두기</button>
          <button className="btn btn-primary" disabled={saving} onClick={save}>{saving ? '저장 중…' : '저장'}</button>
        </div>
      </div>
    </div>
  );
}

'use client';

import { useEffect, useState } from 'react';
import Script from 'next/script';
import { supabase } from '@/lib/supabase';
import { KAKAO_BUYER } from '@/lib/config';
import { won, productLabel, typePhone } from '@/lib/format';
import { parseKakaoOrder } from '@/lib/kakaoOrderParse';

const digits = (v) => String(v || '').replace(/\D/g, '');
const emptyShip = () => ({ recipient_name: '', recipient_phone: '', zipcode: '', address1: '', address2: '', memo: '', qty: {} });

// 카톡으로 받은 주문 넣기: 카톡 글을 붙여넣으면 칸을 채워 주고, 확인·수정한 뒤 저장.
// 저장은 고객 주문서와 같은 place_order 를 씀 (주문 번호·배송 조회 링크도 똑같이 만들어짐)
export default function KakaoOrder({ products, onClose, onSaved, notify }) {
  const [step, setStep] = useState('paste'); // 'paste' → 'check'
  const [text, setText] = useState('');
  // 주문자는 늘 고정 (KAKAO_BUYER 또는 settings 에 저장한 값). 카톡 글의 사람은 모두 받는 분으로 씀
  const [buyer, setBuyer] = useState({ buyer_name: KAKAO_BUYER.name, buyer_phone: typePhone(KAKAO_BUYER.phone), payer_name: '', referrer_name: '' });
  const [savedBuyer, setSavedBuyer] = useState({ name: KAKAO_BUYER.name, phone: typePhone(KAKAO_BUYER.phone) });
  const [ships, setShips] = useState([emptyShip()]);
  const [notes, setNotes] = useState([]);
  const [amount, setAmount] = useState(null); // 카톡에 적힌 금액 (있으면 계산 금액과 맞춰 봄)
  const [saving, setSaving] = useState(false);
  const [split, setSplit] = useState(false); // 받는 분이 여럿일 때 따로따로 주문으로 저장 (서로 다른 손님 주문을 한 번에 붙였을 때)
  const [error, setError] = useState('');

  const active = products.filter((p) => p.is_active);
  const priceOf = (pid) => products.find((p) => p.id === Number(pid))?.price || 0;
  const total = ships.reduce((n, s) => n + Object.entries(s.qty).reduce((m, [pid, q]) => m + (q || 0) * priceOf(pid), 0), 0);
  const boxes = ships.reduce((n, s) => n + Object.values(s.qty).reduce((m, q) => m + (q || 0), 0), 0);

  useEffect(() => {
    supabase.from('settings').select('key, value').in('key', ['kakao_buyer_name', 'kakao_buyer_phone']).then(({ data }) => {
      const v = Object.fromEntries((data || []).map((r) => [r.key, r.value]));
      if (!v.kakao_buyer_name && !v.kakao_buyer_phone) return;
      const b = { name: v.kakao_buyer_name || KAKAO_BUYER.name, phone: typePhone(v.kakao_buyer_phone || KAKAO_BUYER.phone) };
      setSavedBuyer(b);
      setBuyer((x) => ({ ...x, buyer_name: b.name, buyer_phone: b.phone }));
    });
  }, []);

  async function saveDefaultBuyer() {
    const { error: e } = await supabase.from('settings').upsert([
      { key: 'kakao_buyer_name', value: buyer.buyer_name.trim() },
      { key: 'kakao_buyer_phone', value: digits(buyer.buyer_phone) },
    ], { onConflict: 'key' });
    if (e) return notify('저장 실패: ' + e.message);
    setSavedBuyer({ name: buyer.buyer_name.trim(), phone: buyer.buyer_phone });
    notify('다음부터 이 주문자로 채워요');
  }

  useEffect(() => {
    const esc = (e) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', esc);
    return () => window.removeEventListener('keydown', esc);
  }, [onClose]);

  async function pasteClipboard() {
    try {
      const t = await navigator.clipboard.readText();
      if (!t.trim()) return notify('복사된 글이 없어요. 카톡 글을 길게 눌러 복사한 뒤 다시 눌러 주세요.');
      setText((p) => (p.trim() ? p.trimEnd() + '\n' : '') + t.trim());
    } catch {
      notify('이 브라우저는 바로 붙여넣기를 막아 두었어요. 아래 칸을 길게 눌러 \'붙여넣기\'를 해 주세요.');
    }
  }

  function read() {
    if (!text.trim()) return setError('카톡 주문 글을 붙여넣어 주세요.');
    setError('');
    const r = parseKakaoOrder(text, active);
    setBuyer((b) => ({ ...b, payer_name: r.payer || '' }));
    // 카톡 글에 '주문자'로 적힌 사람만 있고 받는 분이 따로 없으면 그 사람이 받는 분
    setShips(r.recipients.length
      ? r.recipients.map((x) => ({
        recipient_name: x.name, recipient_phone: typePhone(x.phone), zipcode: '',
        address1: x.address1, address2: x.address2, memo: x.memo, qty: x.qty,
      }))
      : [emptyShip()]);
    setAmount(r.amount);
    setNotes(r.recipients.length ? r.notes : ['받는 분 정보를 찾지 못했어요. 직접 써 주세요.']);
    setStep('check');
  }

  const setShip = (i, patch) => setShips((xs) => xs.map((s, j) => (j === i ? { ...s, ...patch } : s)));
  const changeQty = (i, pid, d) => setShips((xs) => xs.map((s, j) => (j === i ? { ...s, qty: { ...s.qty, [pid]: Math.max(0, Math.min(99, (s.qty[pid] || 0) + d)) } } : s)));

  // 주소 검색: 읽어 낸 주소를 검색창에 미리 넣어 열어 줌 → 맞는 결과를 한 번 누르면 우편번호까지 들어감
  function openPostcode(i) {
    const Postcode = window.kakao?.Postcode || window.daum?.Postcode;
    if (!Postcode) { setError('주소 검색을 불러오는 중이에요. 잠시 후 다시 눌러 주세요.'); return; }
    const q = ships[i].address1.trim();
    new Postcode({
      oncomplete: (d) => setShip(i, { zipcode: d.zonecode, address1: d.roadAddress || d.jibunAddress }),
    }).open(q ? { q } : undefined);
  }

  async function save() {
    setError('');
    if (!buyer.buyer_name.trim() || digits(buyer.buyer_phone).length < 9) return setError('주문자 이름과 연락처를 확인해 주세요.');
    for (const [i, s] of ships.entries()) {
      const n = ships.length > 1 ? `받는 분 ${i + 1}` : '받는 분';
      if (!s.recipient_name.trim()) return setError(`${n} 이름을 써 주세요.`);
      if (digits(s.recipient_phone).length < 9) return setError(`${n} 연락처를 확인해 주세요.`);
      if (!s.address1.trim()) return setError(`${n} 주소를 써 주세요.`);
      if (!Object.values(s.qty).some((q) => q > 0)) return setError(`${n}에게 보낼 상품 수량을 골라 주세요.`);
    }
    setSaving(true);
    const payloadOf = (list) => ({
      buyer_name: buyer.buyer_name.trim(), buyer_phone: buyer.buyer_phone,
      payer_name: buyer.payer_name.trim(), referrer_name: buyer.referrer_name.trim(),
      shipments: list.map((s) => ({
        recipient_name: s.recipient_name.trim(), recipient_phone: s.recipient_phone, zipcode: s.zipcode.trim(),
        address1: s.address1.trim(), address2: s.address2.trim(), memo: s.memo.trim(),
        items: Object.entries(s.qty).filter(([, q]) => q > 0).map(([id, q]) => ({ product_id: Number(id), qty: q })),
      })),
    });
    const groups = split && ships.length > 1 ? ships.map((s) => [s]) : [ships];
    const ids = [];
    for (const [k, g] of groups.entries()) {
      const { data, error: e } = await supabase.rpc('place_order', { payload: payloadOf(g) });
      if (e) {
        setSaving(false);
        // 이미 저장된 앞쪽 주문은 두고, 남은 받는 분만 창에 남김 (다시 눌러도 겹치지 않게)
        if (ids.length) { setShips(groups.slice(k).flat()); onSaved(true); }
        return setError((ids.length ? `주문 ${ids.join(', ')}번은 저장했어요. ` : '') + (e.message || '주문을 저장하지 못했어요.'));
      }
      ids.push(data?.order_id);
    }
    setSaving(false);
    notify(`주문 ${ids.join(', ')}번으로 저장했어요`);
    onSaved();
  }

  const noZip = ships.some((s) => s.address1 && !s.zipcode);

  return (
    <div className="modal-back" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <Script src="https://t1.kakaocdn.net/mapjsapi/bundle/postcode/prod/postcode.v2.js" strategy="lazyOnload" />
      <div className="modal" role="dialog" aria-modal="true" aria-label="카톡 주문 넣기">
        <div className="modal-head">
          <h2>카톡 주문 넣기</h2>
          <button className="btn-text" onClick={onClose}>닫기</button>
        </div>

        {step === 'paste' && (
          <>
            <div className="modal-body">
              <p className="muted" style={{ margin: 0 }}>카톡에서 주문 글을 길게 눌러 복사한 뒤 아래에 붙여넣으세요. 여러 말풍선이면 하나씩 이어서 붙여도 돼요.</p>
              <button type="button" className="btn btn-big" onClick={pasteClipboard}>복사한 글 붙여넣기</button>
              <textarea
                className="input ko-paste" rows={9} value={text} onChange={(e) => setText(e.target.value)}
                placeholder={'예)\n홍길동 010-1234-5678\n서울 강남구 테헤란로 123 101동 202호\n10kg 2박스\n입금자 김철수'}
              />
              {error && <div className="error" role="alert">{error}</div>}
            </div>
            <div className="modal-foot">
              {text && <button className="btn" onClick={() => setText('')}>지우기</button>}
              <button className="btn btn-primary" onClick={read}>읽어서 채우기</button>
            </div>
          </>
        )}

        {step === 'check' && (
          <>
            <div className="modal-body">
              <div className="ko-notice">
                <b>저장 전에 칸을 한 번씩 확인해 주세요.</b>
                {notes.map((n) => <div key={n}>· {n}</div>)}
                {amount != null && (
                  amount === total
                    ? <div>· 카톡에 적힌 금액 {won(amount)}과 계산 금액이 같아요.</div>
                    : <div className="ko-diff">· 카톡에 적힌 금액은 <b>{won(amount)}</b>인데 계산 금액은 <b>{won(total)}</b>이에요. 수량을 확인해 주세요.</div>
                )}
                {noZip && <div>· 주소는 <b>주소 확인</b>을 눌러 검색 결과를 한 번 고르면 정확해져요. (안 해도 저장은 돼요)</div>}
              </div>

              {ships.map((s, i) => (
                <fieldset key={i} className="edit-ship">
                  <legend>받는 분 {i + 1}</legend>
                  {ships.length > 1 && (
                    <button type="button" className="btn-text" style={{ alignSelf: 'flex-end', marginTop: -8 }} onClick={() => setShips((xs) => xs.filter((_, j) => j !== i))}>이 받는 분 빼기</button>
                  )}
                  <div className="edit-grid">
                    <div className="field"><label>이름</label><Input v={s.recipient_name} on={(v) => setShip(i, { recipient_name: v })} /></div>
                    <div className="field"><label>연락처</label><Input tel v={s.recipient_phone} on={(v) => setShip(i, { recipient_phone: typePhone(v) })} /></div>
                  </div>
                  <div className="field">
                    <label>주소</label>
                    <div style={{ display: 'flex', gap: 8 }}>
                      <input className="input" style={{ width: 110 }} aria-label="우편번호" value={s.zipcode} onChange={(e) => setShip(i, { zipcode: e.target.value })} placeholder="우편번호" />
                      <button type="button" className="btn" style={{ flex: 1 }} onClick={() => openPostcode(i)}>{s.address1 ? '주소 확인' : '주소 검색'}</button>
                    </div>
                    <Input v={s.address1} on={(v) => setShip(i, { address1: v, zipcode: '' })} label="기본주소" ph="도로명 주소" />
                    <input className="input" aria-label="상세주소" value={s.address2} onChange={(e) => setShip(i, { address2: e.target.value })} placeholder="상세주소 (동·호수)" />
                  </div>
                  <div className="field"><label>배송 메모</label><input className="input" value={s.memo} onChange={(e) => setShip(i, { memo: e.target.value })} /></div>
                  <div className="field">
                    <label>상품</label>
                    {active.map((p) => (
                      <div className={s.qty[p.id] ? 'product on' : 'product'} key={p.id}>
                        <div className="info">
                          <div className="name">{p.name}</div>
                          <div className="meta num">{Number(p.weight_kg)}kg · {won(p.price)}</div>
                        </div>
                        <div className="stepper">
                          <button type="button" aria-label={`${productLabel(p)} 빼기`} onClick={() => changeQty(i, p.id, -1)} disabled={!s.qty[p.id]}>−</button>
                          <output aria-live="polite">{s.qty[p.id] || 0}</output>
                          <button type="button" aria-label={`${productLabel(p)} 더하기`} onClick={() => changeQty(i, p.id, 1)}>+</button>
                        </div>
                      </div>
                    ))}
                    {!Object.values(s.qty).some((q) => q > 0) && <p className="field-error">수량을 골라 주세요.</p>}
                  </div>
                </fieldset>
              ))}
              <button type="button" className="btn-dashed" onClick={() => setShips((xs) => [...xs, emptyShip()])}>+ 받는 분 추가</button>
              {ships.length > 1 && (
                <label className="consent">
                  <input type="checkbox" checked={split} onChange={(e) => setSplit(e.target.checked)} />
                  <span>받는 분마다 <b>따로 주문</b>으로 저장 (서로 다른 손님 주문을 한꺼번에 붙여넣었을 때). 안 고르면 한 주문에 받는 분 {ships.length}곳으로 저장해요.</span>
                </label>
              )}
              <fieldset className="edit-ship">
                <legend>주문자 · 입금</legend>
                <details>
                  <summary>주문자 <b>{buyer.buyer_name}</b> {buyer.buyer_phone} <span className="muted">(눌러서 바꾸기)</span></summary>
                  <div className="edit-grid" style={{ marginTop: 10 }}>
                    <div className="field"><label>이름</label><Input v={buyer.buyer_name} on={(v) => setBuyer({ ...buyer, buyer_name: v })} /></div>
                    <div className="field"><label>연락처</label><Input tel v={buyer.buyer_phone} on={(v) => setBuyer({ ...buyer, buyer_phone: typePhone(v) })} /></div>
                  </div>
                  {(buyer.buyer_name.trim() !== savedBuyer.name || digits(buyer.buyer_phone) !== digits(savedBuyer.phone)) && (
                    <div className="btn-row" style={{ marginTop: 8 }}>
                      <button type="button" className="chip" onClick={() => setBuyer({ ...buyer, buyer_name: savedBuyer.name, buyer_phone: savedBuyer.phone })}>원래대로</button>
                      <button type="button" className="chip" onClick={saveDefaultBuyer}>다음부터 이 주문자로</button>
                    </div>
                  )}
                </details>
                <div className="edit-grid">
                  <div className="field"><label>입금자 <span>(다를 때)</span></label><input className="input" value={buyer.payer_name} onChange={(e) => setBuyer({ ...buyer, payer_name: e.target.value })} /></div>
                  <div className="field"><label>추천인 <span>(선택)</span></label><input className="input" value={buyer.referrer_name} onChange={(e) => setBuyer({ ...buyer, referrer_name: e.target.value })} /></div>
                </div>
              </fieldset>
              <details>
                <summary className="muted">붙여넣은 카톡 글 보기</summary>
                <pre className="ko-src">{text}</pre>
              </details>
              {error && <div className="error" role="alert">{error}</div>}
            </div>
            <div className="modal-foot">
              <span>{boxes}박스 · <b>{won(total)}</b></span>
              <button className="btn" onClick={() => { setStep('paste'); setError(''); }}>다시 붙여넣기</button>
              <button className="btn btn-primary" disabled={saving} onClick={save}>{saving ? '저장 중…' : '주문 저장'}</button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

// 비어 있으면 노란 테두리로 '확인 필요' 표시
function Input({ v, on, tel, label, ph }) {
  return (
    <input
      className={v ? 'input' : 'input ko-empty'} value={v} aria-label={label} placeholder={ph || '못 찾았어요. 써 주세요'}
      inputMode={tel ? 'tel' : undefined} onChange={(e) => on(e.target.value)}
    />
  );
}

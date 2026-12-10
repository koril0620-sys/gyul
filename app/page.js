'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import Script from 'next/script';
import Link from 'next/link';
import { supabase } from '@/lib/supabase';
import { config } from '@/lib/config';
import { won, productLabel, typePhone } from '@/lib/format';
import { isFarmPhone } from '@/lib/messages';
import { KakaoSdk, shareText, orderMessage, recipientMessage, trackUrl, siteOrigin, accountNumber } from '@/lib/kakaoShare';
import CopyButton from '@/components/CopyButton';

const emptyShipment = () => ({
  recipient_name: '', recipient_phone: '', zipcode: '', address1: '', address2: '', memo: '', qty: {},
});

export default function OrderPage() {
  const [products, setProducts] = useState([]);
  const [loading, setLoading] = useState(true);
  const [buyer, setBuyer] = useState({ name: '', phone: '', payer: '', referrer: '' });
  const [shipments, setShipments] = useState([emptyShipment()]);
  const [agree, setAgree] = useState(false);
  const [error, setError] = useState('');
  const [errs, setErrs] = useState({}); // 칸별 오류 문구 (칸 id → 문구)
  const [sending, setSending] = useState(false);
  const [done, setDone] = useState(null);

  async function loadProducts() {
    const { data, error } = await supabase.rpc('get_products');
    if (error) setError('상품을 불러오지 못했어요. 잠시 후 다시 시도해 주세요.');
    else setProducts(data || []);
    setLoading(false);
  }
  useEffect(() => { loadProducts(); }, []);

  const priceOf = (id) => products.find((p) => p.id === id)?.price || 0;
  const summary = useMemo(() => {
    let boxes = 0, kg = 0, total = 0;
    shipments.forEach((s) =>
      Object.entries(s.qty).forEach(([id, q]) => {
        const p = products.find((x) => x.id === Number(id));
        if (!p || !q) return;
        boxes += q; kg += q * Number(p.weight_kg); total += q * p.price;
      })
    );
    return { boxes, kg, total };
  }, [shipments, products]);

  const clearErr = (...keys) => setErrs((e) => {
    if (!keys.some((k) => e[k])) return e;
    const n = { ...e }; keys.forEach((k) => delete n[k]); return n;
  });
  const updateShip = (i, patch) =>
    setShipments((arr) => arr.map((s, idx) => (idx === i ? { ...s, ...patch } : s)));
  const changeQty = (i, pid, d) => {
    clearErr(`items${i}`);
    setShipments((arr) =>
      arr.map((s, idx) => {
        if (idx !== i) return s;
        const q = Math.max(0, Math.min(99, (s.qty[pid] || 0) + d));
        return { ...s, qty: { ...s.qty, [pid]: q } };
      })
    );
  };

  function openPostcode(i) {
    // 새 주소(kakaocdn)는 window.kakao.Postcode, 예전 이름 window.daum.Postcode 도 대비
    const Postcode = window.kakao?.Postcode || window.daum?.Postcode;
    if (!Postcode) { setError('주소 검색을 불러오는 중이에요. 잠시 후 다시 눌러 주세요.'); return; }
    new Postcode({
      oncomplete: (d) => { clearErr(`addr${i}`); updateShip(i, { zipcode: d.zonecode, address1: d.roadAddress || d.jibunAddress }); },
    }).open();
  }

  async function submit(e) {
    e.preventDefault();
    setError('');
    // 비어 있거나 잘못된 칸을 모두 찾아 칸 바로 아래에 알려 주고, 첫 칸으로 화면을 옮김
    const bad = {};
    if (!buyer.name.trim()) bad.buyer = '주문하시는 분 이름을 써 주세요.';
    if (buyer.phone.replace(/\D/g, '').length < 9) bad.phone = '연락처를 끝까지 써 주세요.';
    shipments.forEach((s, i) => {
      if (!s.recipient_name.trim()) bad[`rn${i}`] = '받는 분 이름을 써 주세요.';
      if (s.recipient_phone.replace(/\D/g, '').length < 9) bad[`rp${i}`] = '받는 분 연락처를 끝까지 써 주세요.';
      if (!s.address1) bad[`addr${i}`] = '주소 검색 버튼을 눌러 주소를 골라 주세요.';
      if (!Object.values(s.qty).some((q) => q > 0)) bad[`items${i}`] = '보낼 상품의 수량을 + 버튼으로 골라 주세요.';
    });
    if (!agree) bad.agree = '개인정보 수집에 동의해 주세요.';
    setErrs(bad);
    const first = Object.keys(bad)[0];
    if (first) {
      setError('빨간 글씨로 표시한 칸을 확인해 주세요.');
      const el = document.getElementById(first);
      el?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      if (el?.tagName === 'INPUT' && !el.readOnly) el.focus({ preventScroll: true });
      return;
    }

    setSending(true);
    const payload = {
      buyer_name: buyer.name, buyer_phone: buyer.phone, payer_name: buyer.payer, referrer_name: buyer.referrer,
      shipments: shipments.map((s) => ({
        recipient_name: s.recipient_name, recipient_phone: s.recipient_phone, zipcode: s.zipcode,
        address1: s.address1, address2: s.address2, memo: s.memo,
        items: Object.entries(s.qty).filter(([, q]) => q > 0).map(([id, q]) => ({ product_id: Number(id), qty: q })),
      })),
    };
    const { data, error } = await supabase.rpc('place_order', { payload });
    setSending(false);
    if (error) {
      setError(error.message || '주문을 저장하지 못했어요.');
      loadProducts(); // 판매 종료 등 바뀐 상품 목록 다시 반영
      return;
    }
    // 새 주문 카톡 알림 (기다리지 않음. 실패해도 고객 화면에는 아무 영향 없음)
    try {
      fetch('/api/notify-order', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ order_id: data?.order_id }),
        keepalive: true,
      }).catch(() => {});
    } catch {}
    setDone({ ...data, name: buyer.name, phone: buyer.phone });
    window.scrollTo(0, 0);
  }

  if (done) return <OrderDone done={done} />;

  return (
    <main className="shop">
      <Script src="https://t1.kakaocdn.net/mapjsapi/bundle/postcode/prod/postcode.v2.js" strategy="lazyOnload" />
      <KakaoSdk />{/* 주문 완료 화면의 카톡 버튼이 바로 되게 미리 불러 둠 */}
      <header className="hero">
        <small>{config.farmName} · 제주</small>
        <h1>감귤 주문서</h1>
        <p>작성하시면 바로 접수돼요. 카톡으로 따로 보내지 않으셔도 됩니다.</p>
        <nav><Link href="/lookup">이미 주문하셨나요? 주문 조회 →</Link></nav>
      </header>

      <form className="wrap" style={{ paddingBottom: 0 }} onSubmit={submit} noValidate>
        <section className="card">
          <h2>주문하시는 분</h2>
          <div className="field">
            <label htmlFor="buyer">이름</label>
            <input id="buyer" className="input" value={buyer.name} aria-invalid={!!errs.buyer} onChange={(e) => { clearErr('buyer'); setBuyer({ ...buyer, name: e.target.value }); }} placeholder="홍길동" autoComplete="name" />
            <FieldError msg={errs.buyer} />
          </div>
          <div className="field">
            <label htmlFor="phone">연락처</label>
            <input id="phone" className="input num" inputMode="tel" value={buyer.phone} aria-invalid={!!errs.phone} onChange={(e) => { clearErr('phone'); setBuyer({ ...buyer, phone: typePhone(e.target.value) }); }} placeholder="010-0000-0000" autoComplete="tel" />
            <FieldError msg={errs.phone} />
          </div>
          <div className="field">
            <label htmlFor="payer">입금자명 <span>(주문자와 다를 때)</span></label>
            <input id="payer" className="input" value={buyer.payer} onChange={(e) => setBuyer({ ...buyer, payer: e.target.value })} placeholder="입금하실 이름" />
          </div>
          <ReferrerField value={buyer.referrer} onChange={(v) => setBuyer({ ...buyer, referrer: v })} />
        </section>

        {shipments.map((s, i) => (
          <section className="card" key={i}>
            <div className="row-between">
              <h2>받는 분 {i + 1}</h2>
              <div>
                {i === 0 && (
                  <button type="button" className="btn-same" onClick={() => { clearErr('rn0', 'rp0'); updateShip(0, { recipient_name: buyer.name, recipient_phone: buyer.phone }); }}>
                    주문자와 같아요
                  </button>
                )}
                {i > 0 && (
                  <button type="button" className="btn-text" onClick={() => setShipments((arr) => arr.filter((_, idx) => idx !== i))}>
                    삭제
                  </button>
                )}
              </div>
            </div>
            <div className="field">
              <label htmlFor={`rn${i}`}>이름</label>
              <input id={`rn${i}`} className="input" value={s.recipient_name} aria-invalid={!!errs[`rn${i}`]} onChange={(e) => { clearErr(`rn${i}`); updateShip(i, { recipient_name: e.target.value }); }} placeholder="받는 분" />
              <FieldError msg={errs[`rn${i}`]} />
            </div>
            <div className="field">
              <label htmlFor={`rp${i}`}>연락처</label>
              <input id={`rp${i}`} className="input num" inputMode="tel" value={s.recipient_phone} aria-invalid={!!errs[`rp${i}`]} onChange={(e) => { clearErr(`rp${i}`); updateShip(i, { recipient_phone: typePhone(e.target.value) }); }} placeholder="010-0000-0000" />
              <FieldError msg={errs[`rp${i}`]} />
            </div>
            <div className="field">
              <span className="label">주소</span>
              <div className="addr-row">
                <input aria-label="우편번호" className="input" value={s.zipcode} readOnly placeholder="우편번호" />
                <button type="button" id={`addr${i}`} className="btn" style={{ flex: 1 }} onClick={() => openPostcode(i)}>주소 검색</button>
              </div>
              <input aria-label="기본주소" className="input" value={s.address1} aria-invalid={!!errs[`addr${i}`]} readOnly placeholder="도로명 주소 (검색하면 자동 입력)" onClick={() => !s.address1 && openPostcode(i)} />
              <input aria-label="상세주소" className="input" value={s.address2} onChange={(e) => updateShip(i, { address2: e.target.value })} placeholder="상세주소 (동·호수)" />
              <FieldError msg={errs[`addr${i}`]} />
            </div>
            <div className="field">
              <span className="label" id={`items${i}`}>상품 선택</span>
              {loading && <div className="muted">상품 불러오는 중…</div>}
              {!loading && products.length === 0 && <div className="muted">지금은 판매 중인 상품이 없어요.</div>}
              {products.map((p) => (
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
              <FieldError msg={errs[`items${i}`]} />
            </div>
            <div className="field">
              <label htmlFor={`memo${i}`}>배송 메모</label>
              <input id={`memo${i}`} className="input" value={s.memo} onChange={(e) => updateShip(i, { memo: e.target.value })} placeholder="예: 부재 시 경비실" />
            </div>
          </section>
        ))}

        <button type="button" className="btn-dashed" onClick={() => setShipments((arr) => [...arr, emptyShipment()])}>
          + 받는 분 추가 (선물 보내기)
        </button>

        <section className="card">
          <h2>주문 요약</h2>
          <div className="sum-line"><span>받는 분</span><span>{shipments.length}곳</span></div>
          <div className="sum-line"><span>박스 / 중량</span><span>{summary.boxes}박스 · {summary.kg}kg</span></div>
          <div className="hr" />
          <div className="total"><span style={{ fontWeight: 700 }}>총 금액</span><strong>{won(summary.total)}</strong></div>
          <div className="note">{`입금 계좌: ${config.bankInfo}\n주문 순서대로 발송해요.`}</div>
        </section>

        <div className="field">
          <label className="consent" style={errs.agree ? { border: '2px solid var(--danger)' } : undefined}>
            <input id="agree" type="checkbox" checked={agree} onChange={(e) => { clearErr('agree'); setAgree(e.target.checked); }} />
            <span>배송을 위해 이름·연락처·주소를 수집하고, {config.retention} 뒤 파기하는 데 동의합니다. (필수)</span>
          </label>
          <FieldError msg={errs.agree} />
        </div>

        {/* 화면 아래에 붙어 따라오는 합계 + 주문 버튼 */}
        <div className="order-bar">
          {error && <div className="error" role="alert">{error}</div>}
          <div className="bar-sum"><span>{summary.boxes}박스 · 받는 분 {shipments.length}곳</span><strong className="num">{won(summary.total)}</strong></div>
          <button type="submit" className="btn btn-primary btn-big" disabled={sending}>
            {sending ? '접수 중…' : '주문하기'}
          </button>
        </div>
      </form>
    </main>
  );
}

// ---------- 주문 완료 화면 ----------
function OrderDone({ done }) {
  const ships = done.shipments || []; // 006_tracking_links.sql 실행 전 DB면 비어 있음
  // 공유 문구용 (주문자가 농장 번호 NEXT_PUBLIC_FARM_PHONE 이면 받는 분 문구를 농장 버전으로)
  const order = { id: done.order_id, buyer_name: done.name, total_price: done.total_price, farm: isFarmPhone(done.phone), shipments: ships };

  function saveToKakao() {
    shareText({
      text: orderMessage(order),
      url: `${siteOrigin()}/lookup`,
      buttonTitle: '주문 조회',
    });
  }

  return (
    <main className="shop">
      <KakaoSdk />
      <header className="hero">
        <small>{config.farmName} · 제주</small>
        <h1>주문이 접수됐어요</h1>
        <p>{done.name}님, 감사합니다.</p>
      </header>
      <div className="wrap">
        <section className="card">
          <h2 className="todo-step"><span className="no">1</span>입금해 주세요</h2>
          <div className="total done-big"><span>주문번호</span><strong>{done.order_id}</strong></div>
          <div className="total done-big"><span>입금하실 금액</span><strong>{won(done.total_price)}</strong></div>
          <div className="hr" />
          <div className="label">입금 계좌</div>
          <div className="done-acct">{config.bankInfo}</div>
          <CopyButton text={accountNumber()} label="계좌번호 복사" className="btn btn-big" />
          <div className="muted">주문 순서대로 발송해요.</div>
        </section>

        <section className="card">
          <button type="button" className="btn btn-big btn-kakao" onClick={saveToKakao}>카톡으로 저장하기</button>
          <p className="muted" style={{ margin: 0, textAlign: 'center' }}>나와의 채팅에 보내 두면 계좌번호를 다시 찾기 쉬워요</p>
        </section>

        {ships.length > 0 && (
          <h2 className="todo-step" style={{ fontSize: 'var(--fs-title)' }}><span className="no">2</span>받는 분께 배송 조회 링크를 보내 주세요</h2>
        )}
        {ships.map((s) => <RecipientCard key={s.seq} s={s} order={order} />)}

        <Link href="/lookup" className="btn btn-primary btn-big" style={{ display: 'grid', placeItems: 'center', textDecoration: 'none' }}>
          주문 상태 확인하기
        </Link>
        <p className="muted" style={{ textAlign: 'center', margin: 0 }}>주문하신 분 이름과 연락처로 언제든 조회할 수 있어요.</p>
      </div>
    </main>
  );
}

function RecipientCard({ s, order }) {
  const url = trackUrl(s.track_token);
  return (
    <section className="card">
      <h2>{s.recipient_name}님께</h2>
      <div>{(s.items || []).map((it) => `${it.name} ${Number(it.weight_kg)}kg × ${it.qty}`).join(', ')}</div>
      <div className="btn-row">
        <button
          type="button" className="btn btn-kakao"
          onClick={() => shareText({ text: recipientMessage(order, s), url, buttonTitle: '배송 조회' })}
        >
          카톡으로 보내기
        </button>
        <CopyButton text={url} label="링크 복사" />
      </div>
      <p className="muted" style={{ margin: 0 }}>받는 분이 이 링크를 누르면 발송 후 배송 위치를 볼 수 있어요.</p>
    </section>
  );
}

function ReferrerField({ value, onChange }) {
  const [list, setList] = useState([]);
  const [open, setOpen] = useState(false);
  const timer = useRef();

  useEffect(() => {
    clearTimeout(timer.current);
    if (!value.trim()) { setList([]); return; }
    timer.current = setTimeout(async () => {
      const { data } = await supabase.rpc('get_referrer_names', { q: value.trim() });
      setList((data || []).filter((n) => n !== value.trim()));
    }, 250);
  }, [value]);

  return (
    <div className="field">
      <label htmlFor="ref">추천인 이름 <span>(선택)</span></label>
      <input
        id="ref" className="input" value={value} autoComplete="off" placeholder="추천해 주신 분"
        onChange={(e) => { onChange(e.target.value); setOpen(true); }}
        onBlur={() => setTimeout(() => setOpen(false), 150)}
      />
      {open && list.length > 0 && (
        <div className="suggest">
          {list.map((n) => (
            <button type="button" key={n} onMouseDown={() => { onChange(n); setOpen(false); }}>{n}</button>
          ))}
        </div>
      )}
    </div>
  );
}

// 칸 바로 아래 빨간 오류 문구
function FieldError({ msg }) {
  return msg ? <p className="field-error" role="alert">{msg}</p> : null;
}

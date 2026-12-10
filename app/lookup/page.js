'use client';

import { useState } from 'react';
import Link from 'next/link';
import { supabase } from '@/lib/supabase';
import { config, lotteLink, FARM_PHONE } from '@/lib/config';
import { won, date, trackingList, typePhone } from '@/lib/format';
import StatusSteps, { StatusPill } from '@/components/StatusSteps';
import CopyButton from '@/components/CopyButton';
import { KakaoSdk, shareText, recipientMessage, trackUrl } from '@/lib/kakaoShare';
import { isFarmPhone } from '@/lib/messages';

export default function LookupPage() {
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [orders, setOrders] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState('');

  async function search(e) {
    e.preventDefault();
    setError('');
    if (!name.trim() || phone.replace(/\D/g, '').length < 9) return setError('주문하실 때 쓴 이름과 연락처를 입력해 주세요.');
    setBusy(true);
    const { data, error } = await supabase.rpc('lookup_orders', { p_name: name, p_phone: phone });
    setBusy(false);
    if (error) return setError('조회하지 못했어요. 잠시 후 다시 시도해 주세요.');
    setOrders(data || []);
  }

  async function copy(no) {
    try { await navigator.clipboard.writeText(no); setCopied(no); setTimeout(() => setCopied(''), 1500); } catch {}
  }

  return (
    <main className="shop">
      <KakaoSdk />
      <header className="hero">
        <small>{config.farmName} · 제주</small>
        <h1>주문 조회</h1>
        <p>주문접수부터 배송까지 지금 어디쯤인지 볼 수 있어요.</p>
        <nav><Link href="/">← 주문서로 가기</Link></nav>
      </header>

      <div className="wrap">
        <form className="card" onSubmit={search} noValidate>
          <div className="field">
            <label htmlFor="lname">주문하신 분 이름</label>
            <input id="lname" className="input" value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" />
          </div>
          <div className="field">
            <label htmlFor="lphone">연락처</label>
            <input id="lphone" className="input num" inputMode="tel" value={phone} onChange={(e) => setPhone(typePhone(e.target.value))} placeholder="010-0000-0000" autoComplete="tel" />
          </div>
          {error && <div className="error" role="alert">{error}</div>}
          <button className="btn btn-primary btn-big" disabled={busy}>{busy ? '조회 중…' : '조회하기'}</button>
        </form>

        {orders && orders.length === 0 && (
          <div className="card">
            <p style={{ margin: 0 }}>이 이름과 연락처로 된 주문이 없어요.</p>
            <p className="muted" style={{ margin: 0 }}>입금하신 분 이름이 아니라, 주문서에 쓴 <b>주문하신 분</b> 이름과 연락처로 찾아 주세요.</p>
            {FARM_PHONE && <a className="btn btn-big" style={{ display: 'grid', placeItems: 'center', textDecoration: 'none', color: 'var(--text)' }} href={`tel:${FARM_PHONE.replace(/[^0-9+]/g, '')}`}>농장에 전화하기</a>}
          </div>
        )}

        {orders?.map((o) => (
          <section className="card" key={o.id}>
            <div className="row-between">
              <h2>주문 {o.id}</h2>
              <StatusPill status={o.status} />
            </div>
            <div className="muted num">{date(o.created_at)} 주문 · {won(o.total_price)}</div>
            <StatusSteps status={o.status} />
            {(o.shipments || []).map((s) => (
              <div key={s.seq} className="lk-ship">
                <div className="who">{s.recipient_name}님께</div>
                <div className="sub">{s.address1}</div>
                <div>{(s.items || []).map((it) => `${it.name} ${Number(it.weight_kg)}kg × ${it.qty}`).join(', ')}</div>
                {trackingList(s.tracking_no).length ? (
                  // 박스마다 송장이 하나라 여러 개일 수 있음: 송장마다 "배송 위치 보기" 버튼 + 번호·복사
                  <div style={{ marginTop: 8, display: 'flex', flexDirection: 'column', gap: 8 }}>
                    {trackingList(s.tracking_no).map((no, i, all) => (
                      <div key={no} style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                        <a
                          className="btn btn-primary btn-big"
                          style={{ display: 'grid', placeItems: 'center', textDecoration: 'none' }}
                          href={lotteLink(no)} target="_blank" rel="noopener noreferrer"
                        >
                          {all.length > 1 ? `${i + 1}번 상자 배송 위치 보기` : '배송 위치 보기'}
                        </a>
                        <div className="lk-no">
                          <span>롯데택배 <b className="num">{no}</b></span>
                          <button type="button" className="btn" onClick={() => copy(no)}>
                            {copied === no ? '복사됨' : '복사'}
                          </button>
                        </div>
                      </div>
                    ))}
                    <div className="sub">버튼을 누르면 롯데택배 화면에서 지금 어디쯤인지 보여요.</div>
                  </div>
                ) : (
                  <div className="sub">송장번호는 발송하면 여기에 나와요.</div>
                )}
                {s.track_token && (
                  // 받는 분께 보낼 배송 조회 링크 (주문자는 위 '배송 위치 보기'로 충분해서 화면 열기 버튼은 뺌)
                  <div style={{ marginTop: 10, display: 'flex', flexDirection: 'column', gap: 8 }}>
                    <div className="btn-row">
                      <button
                        type="button" className="btn btn-kakao"
                        onClick={() => shareText({ text: recipientMessage({ buyer_name: name.trim(), farm: isFarmPhone(phone) }, s), url: trackUrl(s.track_token), buttonTitle: '배송 조회' })}
                      >
                        카톡으로 보내기
                      </button>
                      <CopyButton text={trackUrl(s.track_token)} label="링크 복사" />
                    </div>
                  </div>
                )}
              </div>
            ))}
          </section>
        ))}
      </div>
    </main>
  );
}

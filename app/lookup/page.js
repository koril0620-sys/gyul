'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { supabase } from '@/lib/supabase';
import { config, lotteLink, isMobileUA } from '@/lib/config';
import { won, date, trackingList } from '@/lib/format';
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
  const [mobile, setMobile] = useState(false);
  useEffect(() => setMobile(isMobileUA(navigator.userAgent)), []);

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
            <input id="lphone" className="input" inputMode="tel" value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="010-0000-0000" autoComplete="tel" />
          </div>
          {error && <div className="error" role="alert">{error}</div>}
          <button className="btn btn-primary btn-big" disabled={busy}>{busy ? '조회 중…' : '조회하기'}</button>
        </form>

        {orders && orders.length === 0 && (
          <div className="card"><p style={{ margin: 0 }}>이 이름과 연락처로 된 주문이 없어요. 주문하실 때 입력한 그대로인지 확인해 주세요.</p></div>
        )}

        {orders?.map((o) => (
          <section className="card" key={o.id}>
            <div className="row-between">
              <h2>주문 {o.id}</h2>
              <StatusPill status={o.status} />
            </div>
            <div className="muted">{date(o.created_at)} 주문 · {won(o.total_price)}</div>
            <StatusSteps status={o.status} />
            {(o.shipments || []).map((s) => (
              <div key={s.seq} className="note" style={{ background: '#fff', border: '1px solid var(--line)', whiteSpace: 'normal' }}>
                <div style={{ fontWeight: 700, color: 'var(--text)' }}>{s.recipient_name}님께</div>
                <div>{s.address1}</div>
                <div>{(s.items || []).map((it) => `${it.name} ${Number(it.weight_kg)}kg × ${it.qty}`).join(', ')}</div>
                {trackingList(s.tracking_no).length ? (
                  // 박스마다 송장이 하나라 여러 개일 수 있음: 송장마다 "배송 위치 보기" 버튼 + 번호·복사
                  <div style={{ marginTop: 8, display: 'flex', flexDirection: 'column', gap: 8 }}>
                    {trackingList(s.tracking_no).map((no, i, all) => (
                      <div key={no} style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                        <a
                          className="btn btn-primary btn-big"
                          style={{ display: 'grid', placeItems: 'center', textDecoration: 'none' }}
                          href={lotteLink(no, mobile)} target="_blank" rel="noopener noreferrer"
                        >
                          {all.length > 1 ? `${i + 1}번 상자 배송 위치 보기` : '배송 위치 보기'}
                        </a>
                        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                          <span>롯데택배 <b>{no}</b></span>
                          <button type="button" className="btn" style={{ height: 36, fontSize: 13 }} onClick={() => copy(no)}>
                            {copied === no ? '복사됨' : '복사'}
                          </button>
                        </div>
                      </div>
                    ))}
                    <div>버튼을 누르면 롯데택배 화면에서 지금 어디쯤인지 보여요.</div>
                  </div>
                ) : (
                  <div style={{ marginTop: 6 }}>송장번호는 발송하면 여기에 나와요.</div>
                )}
                {s.track_token && (
                  // 받는 분께 보낼 배송 조회 링크
                  <div style={{ marginTop: 10, display: 'flex', flexDirection: 'column', gap: 8 }}>
                    <a href={`/t/${s.track_token}`} target="_blank" rel="noopener" className="btn" style={{ display: 'grid', placeItems: 'center', textDecoration: 'none', color: 'var(--text)' }}>
                      배송 조회 화면 열기
                    </a>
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

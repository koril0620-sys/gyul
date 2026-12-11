'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { supabase } from '@/lib/supabase';
import { config } from '@/lib/config';
import { kstDate, kstToday } from '@/lib/format';
import Orders from '@/components/admin/Orders';
import Referrals from '@/components/admin/Referrals';
import Products from '@/components/admin/Products';

const ORDER_SELECT =
  '*, shipments(*, shipment_items(id, qty, unit_price, product_id, products(name, weight_kg, ship_name, price, sort_order)))';

export default function AdminPage() {
  const [session, setSession] = useState(undefined);
  const [tab, setTab] = useState('orders');
  const [orders, setOrders] = useState([]);
  const [products, setProducts] = useState([]);
  const [seasonStart, setSeasonStart] = useState('');
  const [showPast, setShowPast] = useState(false);
  const [flash, setFlash] = useState('');
  const [dirty, setDirty] = useState(false); // 상품 설정에 저장하지 않은 변경이 있는지
  const [loadedAt, setLoadedAt] = useState(null); // 마지막으로 불러온 시각
  const [menu, setMenu] = useState(false);         // 위쪽 '설정' 메뉴 펼침
  const [kakaoWarn, setKakaoWarn] = useState(false); // 카톡 알림이 끊겼거나 곧 만료 → 설정 버튼에 표시

  useEffect(() => {
    supabase.auth.getSession().then(({ data }) => setSession(data.session));
    const { data: sub } = supabase.auth.onAuthStateChange((_e, s) => setSession(s));
    return () => sub.subscription.unsubscribe();
  }, []);

  const notify = useCallback((msg) => { setFlash(msg); setTimeout(() => setFlash(''), 2500); }, []);

  const reload = useCallback(async () => {
    const [o, p, st] = await Promise.all([
      supabase.from('orders').select(ORDER_SELECT).order('id', { ascending: false }).limit(2000),
      supabase.from('products').select('*').order('sort_order').order('id'),
      supabase.from('settings').select('value').eq('key', 'season_start').maybeSingle(),
    ]);
    if (o.error || p.error) { notify('불러오기 실패: ' + (o.error || p.error).message); return; }
    setOrders(o.data || []);
    setProducts(p.data || []);
    setSeasonStart(st.data?.value || '');
    setLoadedAt(new Date());
  }, [notify]);

  useEffect(() => { if (session) reload(); }, [session, reload]);

  // 자동 새로고침: 화면을 보고 있을 때 1분마다, 다른 앱에 갔다 돌아오면 바로.
  // 상품 설정을 고치는 중(저장 안 함)이거나 입력칸에 쓰는 중이면 건너뜀 (쓰던 값이 날아가지 않게)
  const busyRef = useRef(false);
  busyRef.current = dirty;
  useEffect(() => {
    if (!session) return;
    const typing = () => {
      const el = document.activeElement;
      return el && (el.tagName === 'TEXTAREA' || (el.tagName === 'INPUT' && !['checkbox', 'radio', 'button', 'file'].includes(el.type)));
    };
    const tick = () => {
      if (document.hidden || busyRef.current || typing() || document.querySelector('.modal')) return;
      reload();
    };
    const id = setInterval(tick, 60000);
    const onVisible = () => { if (!document.hidden) tick(); };
    document.addEventListener('visibilitychange', onVisible);
    return () => { clearInterval(id); document.removeEventListener('visibilitychange', onVisible); };
  }, [session, reload]);

  // 카카오 로그인에서 돌아왔을 때 (/admin?kakao=connected|error) 알림 띄우고 주소 정리
  useEffect(() => {
    const k = new URLSearchParams(window.location.search).get('kakao');
    if (!k) return;
    if (k === 'connected') alert('카톡 알림이 연결됐어요');
    else alert('카톡 알림을 연결하지 못했어요. 다시 시도해 주세요.');
    window.history.replaceState(null, '', '/admin');
  }, []);

  // 이번 시즌 주문만 (한국시간 주문일 >= 시즌 시작일). 지난 시즌 주문은 지우지 않고 숨기기만 함
  const seasonOrders = useMemo(
    () => (showPast || !seasonStart ? orders : orders.filter((o) => kstDate(o.created_at) >= seasonStart)),
    [orders, seasonStart, showPast]
  );

  // 저장하지 않은 변경이 있으면 페이지를 떠날 때 브라우저 경고
  useEffect(() => {
    if (!dirty) return;
    const warn = (e) => { e.preventDefault(); e.returnValue = ''; };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  function goTab(k) {
    if (k === tab) return;
    if (dirty && !confirm('저장하지 않은 변경이 있어요. 이동할까요?')) return;
    setTab(k);
  }

  async function startSeason() {
    const today = kstToday();
    const ask = seasonStart
      ? `오늘(${today})부터 새 시즌을 시작할까요?\n지난 주문은 지워지지 않고, "지난 시즌 보기"를 켜면 다시 볼 수 있어요.`
      : `오늘(${today})을 시즌 시작일로 정할까요?\n이전 주문은 지워지지 않고, "지난 시즌 보기"를 켜면 다시 볼 수 있어요.`;
    if (!confirm(ask)) return;
    // settings 에 season_start 행이 없어도 upsert 로 새로 만들어짐
    const { error } = await supabase.from('settings').upsert({ key: 'season_start', value: today }, { onConflict: 'key' });
    if (error) return notify('시즌 저장 실패: ' + error.message);
    notify(`${today}부터 시즌을 시작했어요`);
    setShowPast(false);
    reload();
  }

  // 보관 기간 지난 개인정보 지금 정리 (가끔 쓰는 기능이라 설정 메뉴로 옮김)
  async function purgeNow() {
    if (!confirm('보관 기간(6개월)이 지난 발송완료·배송완료·취소 주문의 이름·연락처·주소를 지금 지울까요?\n지운 개인정보는 되돌릴 수 없어요. (주문번호·금액·상품·추천인 집계는 남아요)')) return;
    const { data, error } = await supabase.rpc('purge_personal_data', { p_months: 6 });
    if (error) return notify('정리 실패: ' + error.message);
    notify(data ? `개인정보 ${data}건 파기했어요` : '정리할 주문이 없어요');
    reload();
  }

  if (session === undefined) return null;
  if (!session) return <Login />;

  return (
    <div className="admin">
      <header className="topbar">
        <div className="brand">{config.farmName} <b>관리자</b></div>
        <nav className="tabs hide-sm">
          {[['orders', '주문'], ['referrals', '추천인'], ['products', '상품·판매']].map(([k, l]) => (
            <button key={k} aria-current={tab === k ? 'page' : undefined} onClick={() => goTab(k)}>{l}</button>
          ))}
        </nav>
        <div className="right">
          {!seasonStart && <span style={{ color: 'var(--accent-text)', fontWeight: 700 }}>시즌 시작일을 정해 주세요</span>}
          {loadedAt && <span className="muted hide-sm" title="화면을 보고 있으면 1분마다 자동으로 새로 불러와요">{loadedAt.toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit' })} 기준</span>}
          <button className="btn topbar-reload" style={{ height: 36 }} onClick={reload}>새로고침</button>
          <button className="btn hide-sm" style={{ height: 36 }} aria-expanded={menu} onClick={() => setMenu((v) => !v)}>
            {kakaoWarn && <span title="카톡 알림을 확인해 주세요" style={{ color: '#C4320A' }}>● </span>}설정 {menu ? '▴' : '▾'}
          </button>
        </div>
        {/* 카톡 상태는 메뉴를 닫아 둬도 확인해야 해서 항상 그려 두고 숨김 */}
        {(
          <div className="topmenu" hidden={!menu}>
            <div className="topmenu-head show-sm">
              <b>설정</b>
              <button type="button" className="btn" onClick={() => setMenu(false)}>닫기</button>
            </div>
            <div className="topmenu-row">
              <b>카톡 새 주문 알림</b>
              <KakaoStatus token={session.access_token} notify={notify} onWarn={setKakaoWarn} />
            </div>
            <div className="topmenu-row">
              <b>시즌</b>
              <span>{seasonStart ? `이번 시즌: ${seasonStart}부터` : '시즌 시작일이 없어요'}</span>
              <label style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                <input type="checkbox" checked={showPast} onChange={(e) => setShowPast(e.target.checked)} /> 지난 시즌 주문도 보기
              </label>
              <button className="btn" style={{ height: 36 }} onClick={startSeason}>{seasonStart ? '새 시즌 시작' : '시즌 시작'}</button>
            </div>
            <div className="topmenu-row">
              <b>개인정보</b>
              <span className="muted">{config.retention} 지난 주문은 매일 새벽 3시에 자동으로 정리돼요.</span>
              <button className="btn" style={{ height: 36 }} onClick={purgeNow}>지금 정리</button>
            </div>
            <div className="topmenu-row">
              <button className="btn-text" onClick={() => supabase.auth.signOut()}>로그아웃</button>
            </div>
          </div>
        )}
      </header>
      {kakaoWarn && !menu && (
        <button type="button" className="warn-bar" onClick={() => setMenu(true)}>카톡 새 주문 알림을 확인해 주세요 (눌러서 설정 열기)</button>
      )}
      <main className="container" data-tab={tab}>
        {tab === 'orders' && <Orders orders={seasonOrders} products={products} reload={reload} notify={notify} />}
        {tab === 'referrals' && <Referrals orders={seasonOrders} products={products} reload={reload} notify={notify} />}
        {tab === 'products' && <Products products={products} orders={seasonOrders} reload={reload} notify={notify} onDirtyChange={setDirty} />}
      </main>
      {menu && <div className="menu-back show-sm" onClick={() => setMenu(false)} />}
      {/* 휴대폰: 엄지로 누르기 쉬운 아래 메뉴 (위쪽 탭은 숨김) */}
      <nav className="bnav show-sm" aria-label="관리자 메뉴">
        {[['orders', '주문', '📦'], ['referrals', '추천인', '🤝'], ['products', '상품·판매', '🍊']].map(([k, l, i]) => (
          <button key={k} type="button" aria-current={tab === k && !menu ? 'page' : undefined} onClick={() => { setMenu(false); goTab(k); }}>
            <span aria-hidden="true">{i}</span>{l}
          </button>
        ))}
        <button type="button" aria-current={menu ? 'page' : undefined} aria-expanded={menu} onClick={() => setMenu((v) => !v)}>
          <span aria-hidden="true">{kakaoWarn ? '🔴' : '⚙️'}</span>설정
        </button>
      </nav>
      {flash && <div className="flash" role="status">{flash}</div>}
    </div>
  );
}

// 상단 바의 카톡 알림 상태. 서버(/api/kakao/status)는 연결 여부와 만료일만 줌 (토큰 값은 안 줌)
function KakaoStatus({ token, notify, onWarn }) {
  const [st, setSt] = useState(null); // null = 확인 중, { connected, refresh_expires_at } 또는 { failed: true }
  const [sending, setSending] = useState(false);

  useEffect(() => {
    if (!token) return;
    let alive = true;
    fetch('/api/kakao/status', { headers: { Authorization: `Bearer ${token}` }, cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : Promise.reject()))
      .then((d) => alive && setSt(d))
      .catch(() => alive && setSt({ failed: true }));
    return () => { alive = false; };
  }, [token]);

  const connect = () => { window.location.href = `/api/kakao/login?token=${encodeURIComponent(token)}`; };

  async function test() {
    setSending(true);
    try {
      const r = await fetch('/api/kakao/test', { method: 'POST', headers: { Authorization: `Bearer ${token}` } });
      notify(r.ok ? '테스트 알림을 보냈어요. 카톡을 확인해 보세요.' : '테스트 알림을 보내지 못했어요. 다시 연결해 보세요.');
    } catch {
      notify('테스트 알림을 보내지 못했어요.');
    }
    setSending(false);
  }

  const small = { height: 32, fontSize: 13, padding: '0 10px' };
  const warn = !!st && (st.failed || !st.connected || (st.refresh_expires_at && new Date(st.refresh_expires_at).getTime() - Date.now() < 14 * 86400000));
  useEffect(() => { onWarn?.(warn); }, [warn, onWarn]);
  if (!st) return <span>카톡 알림 확인 중…</span>;
  if (st.failed) return <span title="서버 환경 변수(SUPABASE_SERVICE_ROLE_KEY 등)를 확인해 주세요">카톡 알림 상태를 못 읽었어요</span>;
  if (!st.connected) {
    return <button className="btn" style={{ height: 36 }} onClick={connect}>카톡 알림 연결</button>;
  }
  const until = st.refresh_expires_at ? kstDate(st.refresh_expires_at) : '';
  const soon = st.refresh_expires_at && new Date(st.refresh_expires_at).getTime() - Date.now() < 14 * 86400000;
  return (
    <span style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
      <span style={soon ? { color: '#C4320A', fontWeight: 700 } : { color: 'var(--text)' }}>
        카톡 알림 켜짐{until && ` (${until}까지)`}
      </span>
      <button className="btn" style={small} onClick={connect}>다시 연결</button>
      <button className="btn" style={small} onClick={test} disabled={sending}>{sending ? '보내는 중…' : '테스트 알림 보내기'}</button>
    </span>
  );
}

function Login() {
  const [email, setEmail] = useState('');
  const [pw, setPw] = useState('');
  const [error, setError] = useState('');
  async function submit(e) {
    e.preventDefault();
    const { error } = await supabase.auth.signInWithPassword({ email, password: pw });
    if (error) setError('이메일 또는 비밀번호가 맞지 않아요.');
  }
  return (
    <form className="card login" onSubmit={submit}>
      <h2>관리자 로그인</h2>
      <div className="field"><label htmlFor="em">이메일</label><input id="em" className="input" type="email" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="username" /></div>
      <div className="field"><label htmlFor="pw">비밀번호</label><input id="pw" className="input" type="password" value={pw} onChange={(e) => setPw(e.target.value)} autoComplete="current-password" /></div>
      {error && <div className="error" role="alert">{error}</div>}
      <button className="btn btn-primary btn-big">로그인</button>
    </form>
  );
}

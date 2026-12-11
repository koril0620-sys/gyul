'use client';

import { useMemo, useRef, useState } from 'react';
import { supabase } from '@/lib/supabase';
import { won, phone, date, shortDate, kstDate, kstToday, addDays, trackingList, productLabel } from '@/lib/format';
import { StatusPill } from '@/components/StatusSteps';
import { downloadLotteExcel, parseTrackingFile } from '@/lib/excel';
import { matchTracking } from '@/lib/trackingMatch';
import { config } from '@/lib/config';
import { isFarmPhone } from '@/lib/messages';
import { KakaoSdk, shareText, copyText, orderMessage, shippedMessage, trackUrl, siteOrigin } from '@/lib/kakaoShare';
import Deposits from '@/components/admin/Deposits';
import OrderEdit from '@/components/admin/OrderEdit';
import { useMobile } from '@/lib/useMobile';

const FILTERS = ['전체', '접수', '발송중', '발송완료', '배송완료', '취소'];
const UNPAID = '미입금'; // 상태와 별개인 필터: 입금 안 됐고 취소가 아닌 주문
const DUP = '중복 의심'; // 이름·전화번호·주소·주문 내용이 모두 같은 배송지가 2번 이상 들어간 주문
const NOSHARE = '배송 안내 안 보냄'; // 송장이 있는데 배송 안내 카톡 버튼을 아직 안 누른 배송지가 있는 주문
const NEXT = { 접수: '발송중', 발송중: '발송완료', 발송완료: '배송완료' };
// 공유 창은 실제로 보냈는지 알 수 없음
const SHARE_TIP = '카톡 공유 창에서 실제로 보냈는지는 알 수 없어서, 버튼을 누른 시각으로 기록해요';
const STAMP = { 발송중: 'shipped_at', 발송완료: 'delivered_at', 배송완료: 'arrived_at' };

const isUnpaid = (o) => !o.paid_at && o.status !== '취소';
// 주문 카드 왼쪽 색 띠: 미입금(빨강) > 상태별 (접수 주황, 발송중·발송완료 파랑, 배송완료 초록, 취소 회색)
const rowTone = (o) => {
  if (o.status === '취소') return 'st-cancel';
  if (isUnpaid(o)) return 'st-unpaid';
  return { 접수: 'st-ready', 발송중: 'st-ship', 발송완료: 'st-ship', 배송완료: 'st-done' }[o.status] || '';
};
const canShare = (o) => o.status !== '취소' && !o.purged_at;
const needsShare = (o) => canShare(o) && (o.shipments || []).some((s) => trackingList(s.tracking_no).length && !s.share_sent_at);
const bySeq = (o) => [...(o.shipments || [])].sort((a, b) => a.seq - b.seq);
// 공유 문구(lib/messages.js)용 주문 모양. farm: 농장 주문이면 받는 분 문구를 농장 버전으로
const msgOrder = (o, farm) => ({
  id: o.id,
  buyer_name: o.buyer_name,
  total_price: o.total_price,
  farm,
  shipments: bySeq(o).map((s) => ({
    seq: s.seq,
    recipient_name: s.recipient_name,
    track_token: s.track_token,
    tracking_nos: trackingList(s.tracking_no),
    items: (s.shipment_items || []).map((it) => ({ name: it.products?.name, weight_kg: it.products?.weight_kg, ship_name: it.products?.ship_name, qty: it.qty })),
  })),
});

// 농장 주문 = 주문자 번호(숫자만)가 NEXT_PUBLIC_FARM_PHONE 과 같은 주문 (어머니가 카톡으로 받아 직접 입력한 주문)
const isFarm = (o) => isFarmPhone(o.buyer_phone);

const boxesOf = (o) => (o.shipments || []).reduce((n, s) => n + (s.shipment_items || []).reduce((m, it) => m + it.qty, 0), 0);
// 금액 = 박스 수 × 상품의 현재 가격 (상품·판매 탭과 같은 방식)
const wonOf = (o) => (o.shipments || []).reduce((n, s) => n + (s.shipment_items || []).reduce((m, it) => m + it.qty * (it.products?.price || 0), 0), 0);
// 엑셀 버튼·파일 이름용 날짜 표시
const md = (ymd) => (ymd ? `${Number(ymd.slice(5, 7))}/${Number(ymd.slice(8, 10))}` : '');

// 송장 업로드 짝 맞추기용
const personKey = (name, tel) => `${String(name || '').replace(/\s/g, '')}|${String(tel || '').replace(/\D/g, '')}`;
const addrKey = (v) => String(v || '').replace(/[\s,.()\-]/g, '');
// 중복 의심용 주문 내용: 같은 상품은 수량을 합친 뒤 "product_id:수량"을 product_id 순으로 이어 붙임
const itemsKey = (s) => {
  const qty = {};
  for (const it of s.shipment_items || []) qty[it.product_id] = (qty[it.product_id] || 0) + it.qty;
  return Object.keys(qty).map(Number).sort((a, b) => a - b).map((id) => `${id}:${qty[id]}`).join(',');
};

export default function Orders({ orders, products = [], reload, notify }) {
  const orderText = (o) => orderMessage(msgOrder(o, isFarm(o)));
  const shipText = (o, s) => shippedMessage(msgOrder(o, isFarm(o)), {
    recipient_name: s.recipient_name, track_token: s.track_token, tracking_nos: trackingList(s.tracking_no),
  });
  const [filter, setFilter] = useState('접수');
  const [q, setQ] = useState('');
  const [sel, setSel] = useState(new Set());
  const [from, setFrom] = useState(''); // 엑셀 주문일 시작 (한국시간, 비우면 제한 없음)
  const [to, setTo] = useState('');     // 엑셀 주문일 끝 (그날 포함)
  const [withShipped, setWithShipped] = useState(false);
  const [upload, setUpload] = useState(null);   // 송장 엑셀 업로드 결과 (닫기 전까지 보임)
  const [editing, setEditing] = useState(null); // 송장이 여러 개인 배송지를 고치는 중이면 그 배송지 id
  const [sort, setSort] = useState('new');      // new = 최신 주문 먼저, old = 오래된 주문 먼저 (포장 순서)
  const [editOrder, setEditOrder] = useState(null); // 고치는 중인 주문 id
  const [showDeposits, setShowDeposits] = useState(false);
  const [saved, setSaved] = useState(null); // 방금 송장을 저장한 배송지 id ("저장됨 ✓" 잠깐 표시)
  const fileRef = useRef();
  const mobile = useMobile();
  const [selecting, setSelecting] = useState(false); // 휴대폰: '여러 건 고르기'를 켰을 때만 카드에 체크칸

  // 중복 의심: 취소·파기가 아닌 주문의 배송지를
  // "받는 사람 이름(공백 제거) + 전화(숫자만) + 주소(공백·쉼표·마침표·괄호·하이픈 제거) + 주문 내용"으로 묶어
  // 같은 키가 2번 이상(다른 주문이든 같은 주문 안이든) 나오면 표시. 화면 계산만 함
  const dup = useMemo(() => {
    const byKey = {};
    for (const o of orders) {
      if (o.status === '취소' || o.purged_at) continue;
      for (const s of o.shipments || []) {
        const key = [
          personKey(s.recipient_name, s.recipient_phone),
          addrKey(`${s.address1 || ''}${s.address2 || ''}`),
          itemsKey(s),
        ].join('|');
        (byKey[key] ||= []).push({ oid: o.id, sid: s.id });
      }
    }
    const ships = {}; // 배송지 id → 마우스 올렸을 때 보일 글
    const orderIds = new Set();
    for (const list of Object.values(byKey)) {
      if (list.length < 2) continue;
      const ids = [...new Set(list.map((x) => x.oid))].sort((a, b) => a - b);
      for (const x of list) {
        const sameOrder = list.filter((y) => y.oid === x.oid).length > 1;
        ships[x.sid] = [
          `겹치는 주문: ${ids.map((id) => `${id}번`).join(', ')}`,
          sameOrder && '(같은 주문 안에 똑같은 배송이 2번 이상 있어요)',
        ].filter(Boolean).join('\n');
        orderIds.add(x.oid);
      }
    }
    return { ships, orderIds };
  }, [orders]);

  const shown = useMemo(() => {
    // 띄어쓰기·하이픈은 무시하고 찾음 (주소 "테헤란로 100" = "테헤란로100", 전화 010-1234 = 0101234)
    const k = q.replace(/[\s-]/g, '').toLowerCase();
    const list = orders.filter((o) => {
      if (filter === UNPAID) { if (!isUnpaid(o)) return false; }
      else if (filter === DUP) { if (!dup.orderIds.has(o.id)) return false; }
      else if (filter === NOSHARE) { if (!needsShare(o)) return false; }
      else if (filter !== '전체' && o.status !== filter) return false;
      if (!k) return true;
      const hay = [
        o.id, o.buyer_name, o.buyer_phone, o.payer_name, o.referrer_name,
        ...(o.shipments || []).flatMap((s) => [s.recipient_name, s.recipient_phone, s.address1, s.address2, s.memo, s.tracking_no]),
      ].join('|').replace(/[\s-]/g, '').toLowerCase();
      return hay.includes(k);
    });
    // 주문 목록 순서: 최신 먼저(기본) 또는 오래된 먼저
    return sort === 'old' ? [...list].sort((a, b) => a.id - b.id) : list;
  }, [orders, filter, q, dup, sort]);

  const stats = useMemo(() => {
    const ready = orders.filter((o) => o.status === '접수');
    const unpaid = orders.filter(isUnpaid);
    // 포장할 박스를 상품별로 (접수 주문 기준, 상품 순서대로)
    const byProd = {};
    for (const o of ready) for (const s of o.shipments || []) for (const it of s.shipment_items || []) {
      const b = (byProd[it.product_id] ||= { label: it.products ? productLabel(it.products) : `상품 ${it.product_id}`, sort: it.products?.sort_order ?? 999, qty: 0 });
      b.qty += it.qty;
    }
    return {
      ready: ready.length,
      boxes: ready.reduce((n, o) => n + boxesOf(o), 0),
      byProd: Object.values(byProd).sort((a, b) => a.sort - b.sort || a.label.localeCompare(b.label, 'ko')),
      unpaid: unpaid.length,
      unpaidWon: unpaid.reduce((n, o) => n + wonOf(o), 0),
    };
  }, [orders]);

  // 롯데택배 엑셀 대상
  // - 선택한 주문이 있으면 그것만 (기간·상태 무시)
  // - 없으면 주문일(한국시간)이 기간 안이고 '접수'인 주문 (+ 체크 시 '발송중'·'발송완료'·'배송완료')
  // - 취소·개인정보 파기된 주문은 항상 제외
  const excel = useMemo(() => {
    const ok = (o) => o.status !== '취소' && !o.purged_at;
    if (sel.size) {
      const picked = orders.filter((o) => sel.has(o.id));
      const target = picked.filter(ok);
      return { target, skipped: picked.length - target.length, label: `선택 ${sel.size}건` };
    }
    const statuses = withShipped ? ['접수', '발송중', '발송완료', '배송완료'] : ['접수'];
    const target = orders.filter((o) => {
      if (!ok(o) || !statuses.includes(o.status)) return false;
      const d = kstDate(o.created_at);
      return (!from || d >= from) && (!to || d <= to);
    });
    const what = withShipped ? '접수·발송' : '접수';
    const range = from || to ? `${md(from)}~${md(to)} ${what}` : `${what} 전체`;
    return { target, skipped: 0, label: `${range} ${target.length}건` };
  }, [orders, sel, from, to, withShipped]);

  const quick = (a, b) => { setFrom(a); setTo(b); };
  const pick = (f) => { setFilter(f); setSel(new Set()); };

  const toggle = (id) => setSel((s) => { const n = new Set(s); n.has(id) ? n.delete(id) : n.add(id); return n; });
  const allOn = shown.length > 0 && shown.every((o) => sel.has(o.id));
  const toggleAll = () => setSel(allOn ? new Set() : new Set(shown.map((o) => o.id)));

  async function setStatus(picked, status) {
    if (!picked.length) return;
    // 개인정보가 파기된 주문은 상태를 바꾸지 않음 (DB 트리거에서도 거부)
    const purged = new Set(orders.filter((o) => o.purged_at).map((o) => o.id));
    const ids = picked.filter((id) => !purged.has(id));
    const skipped = picked.length - ids.length;
    if (!ids.length) return notify(`파기된 주문 ${skipped}건은 상태를 바꿀 수 없어요.`);
    if (status === '취소' && !confirm(`${ids.length}건을 취소할까요?`)) return;
    const patch = { status };
    if (STAMP[status]) patch[STAMP[status]] = new Date().toISOString();
    const { error } = await supabase.from('orders').update(patch).in('id', ids);
    if (error) return notify('변경 실패: ' + error.message);
    notify(`${ids.length}건 → ${status}${skipped ? ` · 파기된 주문 ${skipped}건 제외` : ''}`);
    setSel(new Set());
    reload();
  }

  // 입금 여부는 배송 상태와 따로 저장 (파기된 주문도 가능)
  async function setPaid(ids, paid) {
    if (!ids.length) return;
    const { error } = await supabase.from('orders').update({ paid_at: paid ? new Date().toISOString() : null }).in('id', ids);
    if (error) return notify('입금 저장 실패: ' + error.message);
    notify(`${ids.length}건 입금확인 ${paid ? '체크' : '해제'}`);
    reload();
  }

  async function saveTracking(order, s, value) {
    setEditing(null);
    if (order.purged_at) return; // 파기된 주문은 송장 수정 안 함
    // 쉼표로 구분해 입력 → 숫자 묶음만 남겨 ", " 로 정리
    const v = trackingList(value).join(', ');
    if ((s.tracking_no || '') === v) return;
    const { error } = await supabase.from('shipments').update({ tracking_no: v || null }).eq('id', s.id);
    if (error) return notify('송장 저장 실패: ' + error.message);
    setSaved(s.id);
    setTimeout(() => setSaved((x) => (x === s.id ? null : x)), 2500);
    if (v && order.status === '접수') await setStatus([order.id], '발송중');
    else { notify('송장번호 저장'); reload(); }
  }

  function exportExcel() {
    const { target, skipped } = excel;
    if (!target.length) {
      return notify(skipped ? '선택한 주문은 모두 취소됐거나 개인정보가 파기되어 내보낼 수 없어요.' : '내보낼 주문이 없어요. 기간과 상태를 확인하거나 주문을 선택해 주세요.');
    }
    // 선택했을 때는 기간을 무시하므로 파일 이름에도 기간을 넣지 않음
    const range = sel.size ? {} : { from, to };
    const n = downloadLotteExcel(target, range);
    notify(`${target.length}건 · ${n}줄 다운로드${skipped ? ` · 취소·파기된 주문 ${skipped}건 제외` : ''}`);
  }

  async function deleteSelected() {
    const ids = [...sel];
    if (!ids.length) return;
    const names = orders.filter((o) => sel.has(o.id)).map((o) => `${o.id}번 ${o.buyer_name}`);
    const list = names.slice(0, 10).join(', ') + (names.length > 10 ? ` 외 ${names.length - 10}건` : '');
    if (!confirm(`선택한 ${ids.length}건을 완전히 삭제할까요? 되돌릴 수 없어요.\n(${list})\n\n주문을 안 받는 거라면 삭제 대신 '취소'를 눌러 주세요.`)) return;
    // 배송지·상품은 DB에서 함께 지워짐 (on delete cascade)
    const { data, error } = await supabase.from('orders').delete().in('id', ids).select('id');
    if (error) return notify('삭제 실패: ' + error.message);
    notify(`${data?.length ?? ids.length}건 삭제했어요`);
    setSel(new Set());
    reload();
  }

  // 주문 합치기: 가장 작은 주문번호로 배송지를 모으고 나머지 주문은 지움 (DB 함수 merge_orders)
  async function mergeSelected() {
    const picked = orders.filter((o) => sel.has(o.id)).sort((a, b) => a.id - b.id);
    if (picked.length < 2) return;
    const target = picked[0];
    const phones = new Set(picked.map((o) => String(o.buyer_phone || '').replace(/\D/g, '')));
    const refs = [...new Set(picked.map((o) => o.referrer_name?.trim()).filter(Boolean))];
    const keptRef = target.referrer_name?.trim() || refs[0];
    const refNote = refs.length > 1 ? `\n추천인은 ${keptRef}로 남아요.` : '';
    const ask = phones.size > 1
      ? `주문자가 다른 주문이 섞여 있어요. 그래도 합칠까요?\n(${picked.length}건 → 주문 ${target.id}번, 주문자는 ${target.buyer_name}로 남아요)${refNote}`
      : `${picked.length}건을 주문 ${target.id}번으로 합칠까요?${refNote}`;
    if (!confirm(ask)) return;
    const { data, error } = await supabase.rpc('merge_orders', { p_ids: picked.map((o) => o.id) });
    if (error) return notify('합치기 실패: ' + error.message);
    notify(`${picked.length}건을 주문 ${data}번으로 합쳤어요`);
    setSel(new Set());
    reload();
  }

  // ---------- 카톡 안내 (카카오톡 공유하기) ----------
  // 공유 창은 실제로 보냈는지 알 수 없으므로 버튼을 누른 시각을 저장
  async function stamp(table, id, col) {
    const { error } = await supabase.from(table).update({ [col]: new Date().toISOString() }).eq('id', id);
    if (error) notify('보낸 시각 저장 실패: ' + error.message);
    reload();
  }

  async function shareOrder(o) {
    const r = await shareText({ text: orderText(o), url: `${siteOrigin()}/lookup`, buttonTitle: '주문 조회', onMessage: notify });
    if (r !== 'fail' && r !== 'cancel') stamp('orders', o.id, 'order_shared_at');
  }

  async function shareShip(o, s) {
    const r = await shareText({ text: shipText(o, s), url: trackUrl(s.track_token), buttonTitle: '배송 조회', onMessage: notify });
    if (r !== 'fail' && r !== 'cancel') stamp('shipments', s.id, 'share_sent_at');
  }

  async function copyMsg(text) {
    notify((await copyText(text)) ? '문구를 복사했어요. 카톡에 붙여넣어 주세요' : '복사하지 못했어요');
  }

  // 배송지가 여러 곳인 주문: 받는 분별 조회 링크를 한 줄씩 모아 복사 (공유 템플릿은 200자 제한이라 복사로)
  function copyRecipientLinks(o) {
    const lines = bySeq(o).map((s) => `· ${s.recipient_name}님: ${trackUrl(s.track_token)}`);
    copyMsg([`[${config.farmName}] 주문 ${o.id}번 받는 분별 배송 조회`, ...lines, '받는 분께 각자 링크를 보내 주세요.'].join('\n'));
  }

  // 택배사에서 받은 송장 엑셀 → 받는 사람으로 배송지를 찾아 송장번호 입력 (짝 찾기는 lib/trackingMatch.js)
  async function uploadTracking(e) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    let groups;
    try { groups = await parseTrackingFile(file); } catch (err) { return notify(err.message); }
    if (!groups.length) return notify('받는 사람과 송장번호가 함께 있는 줄이 없어요.');

    // 받는 사람 이름·전화번호·주소로 배송지 찾기 (lib/trackingMatch.js)
    const { picked: list, missed } = matchTracking(groups, orders);

    // 저장: 이미 있던 송장과 합치고 중복은 뺌. 바뀐 게 없으면 저장하지 않음
    const failed = [];
    await Promise.all(list.map(async (p) => {
      const merged = [...new Set([...trackingList(p.s.tracking_no), ...p.nos])].join(', ');
      if (merged === (p.s.tracking_no || '')) return;
      const { error } = await supabase.from('shipments').update({ tracking_no: merged }).eq('id', p.s.id);
      if (error) { failed.push(p.s.recipient_name); p.failed = true; }
    }));
    const ok = list.filter((p) => !p.failed);
    const toShip = [...new Set(ok.filter((p) => p.o.status === '접수').map((p) => p.o.id))];
    let shipped = 0;
    if (toShip.length) {
      const { data, error } = await supabase.from('orders')
        .update({ status: '발송중', shipped_at: new Date().toISOString() })
        .in('id', toShip).eq('status', '접수').select('id');
      if (error) failed.push('발송중으로 바꾸기 실패: ' + error.message);
      else shipped = data?.length ?? toShip.length;
    }

    setUpload({
      file: file.name,
      trackings: ok.reduce((n, p) => n + p.nos.size, 0),
      places: ok.length,
      shipped,
      missed,
      mismatch: ok.filter((p) => p.mismatch).map((p) => p.s.recipient_name),
      failed,
    });
    reload();
  }

  const ids = [...sel];
  const stopSelecting = () => { setSelecting(false); setSel(new Set()); };
  // 카드의 버튼이 부르는 처리들
  const act = {
    setStatus, setPaid, saveTracking, shareOrder, shareShip, copyRecipientLinks,
    edit: setEditOrder,
    copyOrder: (o) => copyMsg(`${orderText(o)}\n주문 조회: ${siteOrigin()}/lookup`),
    copyShip: (o, s) => copyMsg(`${shipText(o, s)}\n배송 조회: ${trackUrl(s.track_token)}`),
  };

  return (
    <>
      <KakaoSdk />
      {/* 오늘 할 일: 누르면 그 주문만 목록에 남음 */}
      <div className="todo">
        <button type="button" className="todo-tile t-unpaid" aria-pressed={filter === UNPAID} onClick={() => pick(UNPAID)}>
          <span>입금 확인 대기</span><strong className="num">{stats.unpaid}건</strong><small className="num">{won(stats.unpaidWon)}</small>
        </button>
        <button type="button" className="todo-tile t-ready" aria-pressed={filter === '접수'} onClick={() => pick('접수')}>
          <span>발송 대기 (접수)</span><strong className="num">{stats.ready}건</strong><small className="num">포장 {stats.boxes}박스</small>
        </button>
        <button type="button" className="todo-tile t-ship" aria-pressed={filter === '발송중'} onClick={() => pick('발송중')}>
          <span>발송중</span><strong className="num">{orders.filter((o) => o.status === '발송중').length}건</strong>
        </button>
        <button type="button" className="todo-tile t-share" aria-pressed={filter === NOSHARE} title={SHARE_TIP} onClick={() => pick(NOSHARE)}>
          <span>배송 안내 안 보냄</span><strong className="num">{orders.filter(needsShare).length}건</strong>
        </button>
      </div>
      {stats.byProd.length > 0 && (
        <details className="boxes">
          <summary>포장할 박스 상품별 보기 ({stats.boxes}박스)</summary>
          <ul className="stat-list">
            {stats.byProd.map((b) => <li key={b.label}><span>{b.label}</span><b className="num">{b.qty}박스</b></li>)}
          </ul>
        </details>
      )}

      {showDeposits && <Deposits orders={orders} reload={reload} notify={notify} onClose={() => setShowDeposits(false)} />}

      {upload && (
        <section className="panel" role="status" style={{ padding: '14px 18px', marginBottom: 12, background: 'var(--accent-soft)', display: 'flex', flexDirection: 'column', gap: 6, fontSize: 14 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
            <b>송장 {upload.trackings}개 · 배송지 {upload.places}곳 입력 · 발송중으로 바뀐 주문 {upload.shipped}건</b>
            <button className="btn-text" onClick={() => setUpload(null)}>닫기</button>
          </div>
          <div className="muted">{upload.file}</div>
          {upload.missed.length > 0 && (
            <div>
              <b>못 찾음 {upload.missed.length}줄</b>:{' '}
              <ul style={{ margin: '4px 0 0', paddingLeft: 18 }}>
                {upload.missed.slice(0, 30).map((m) => (
                  <li key={m.row}>{m.name} ({m.row}행, {m.reason}): <span className="num">{m.trackings.join(', ')}</span></li>
                ))}
              </ul>
              {upload.missed.length > 30 && ` 외 ${upload.missed.length - 30}줄`}
            </div>
          )}
          {upload.mismatch.length > 0 && (
            <div><b>박스 수와 송장 수가 다름 {upload.mismatch.length}곳</b>: {upload.mismatch.join(', ')}</div>
          )}
          {upload.failed.length > 0 && (
            <div style={{ color: '#B42318' }}><b>저장 실패</b>: {upload.failed.join(', ')}</div>
          )}
          <div className="muted">못 찾은 송장은 주문 표의 송장 칸에 직접 넣을 수 있어요. 여러 개면 쉼표로 구분해요.</div>
        </section>
      )}

      <section className="panel">
        <div className="panel-head">
          <div className="ph-row">
            <h2>주문 목록 <span className="muted num">{shown.length}건</span></h2>
            <input aria-label="검색" type="search" className="small-input ph-search" placeholder="이름·연락처·주소·송장·추천인 검색" value={q} onChange={(e) => setQ(e.target.value)} />
            <select aria-label="정렬" className="small-input" value={sort} onChange={(e) => setSort(e.target.value)}>
              <option value="new">최신 주문 먼저</option>
              <option value="old">오래된 주문 먼저</option>
            </select>
          </div>
          <div className="chips chips-scroll">
            {FILTERS.map((f) => (
              <button key={f} className="chip" aria-pressed={filter === f} onClick={() => pick(f)}>
                {f}{f !== '전체' && ` ${orders.filter((o) => o.status === f).length}`}
              </button>
            ))}
            <button className="chip" aria-pressed={filter === UNPAID} onClick={() => pick(UNPAID)}>
              {UNPAID} {orders.filter(isUnpaid).length}
            </button>
            <button className="chip" aria-pressed={filter === DUP} onClick={() => pick(DUP)}>
              {DUP} {dup.orderIds.size}
            </button>
            <button className="chip" aria-pressed={filter === NOSHARE} title={SHARE_TIP} onClick={() => pick(NOSHARE)}>
              {NOSHARE} {orders.filter(needsShare).length}
            </button>
          </div>
          <div className="ph-tools">
            <button className="btn" onClick={() => setShowDeposits((v) => !v)}>{mobile ? '입금 내역 확인' : '입금 내역으로 입금확인'}</button>
            <button className="btn" onClick={() => fileRef.current?.click()}>{mobile ? '송장 엑셀 올리기' : '송장 엑셀 업로드'}</button>
            {mobile && (
              <button className="btn" aria-pressed={selecting} onClick={() => (selecting ? stopSelecting() : setSelecting(true))}>
                {selecting ? '고르기 끝내기' : '여러 건 고르기'}
              </button>
            )}
            <input ref={fileRef} type="file" accept=".xlsx,.xls,.csv" hidden onChange={uploadTracking} />
            <button className="btn btn-primary" onClick={exportExcel}>
              롯데택배 엑셀 ({excel.label})
            </button>
            <details className="ph-range" open={!!(from || to || withShipped) || undefined}>
              <summary>엑셀 기간 정하기</summary>
              <div className="ph-range-body">
                <input className="small-input" type="date" aria-label="엑셀 주문일 시작" value={from} onChange={(e) => setFrom(e.target.value)} />
                <span>~</span>
                <input className="small-input" type="date" aria-label="엑셀 주문일 끝" value={to} onChange={(e) => setTo(e.target.value)} />
                <button className="chip" onClick={() => quick(kstToday(), kstToday())}>오늘</button>
                <button className="chip" onClick={() => quick(addDays(kstToday(), -1), addDays(kstToday(), -1))}>어제</button>
                <button className="chip" onClick={() => quick(addDays(kstToday(), -6), kstToday())}>최근 7일</button>
                {(from || to) && <button className="btn-text" onClick={() => quick('', '')}>기간 지우기</button>}
                <label className="muted" style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                  <input type="checkbox" checked={withShipped} onChange={(e) => setWithShipped(e.target.checked)} /> 이미 발송한 주문도 포함
                </label>
              </div>
            </details>
          </div>
        </div>

        {mobile ? (
          <div className="ocards">
            {selecting && shown.length > 0 && (
              <button type="button" className="btn oc-all" onClick={toggleAll}>{allOn ? '모두 풀기' : `보이는 ${shown.length}건 모두 고르기`}</button>
            )}
            {shown.map((o) => (
              <OrderCard
                key={o.id} o={o} dup={dup} act={act} saved={saved}
                selecting={selecting} selected={sel.has(o.id)} onToggle={() => toggle(o.id)}
              />
            ))}
            {shown.length === 0 && <div className="muted oc-empty">해당하는 주문이 없어요.</div>}
          </div>
        ) : (
        <div className="scroll">
          <table className="grid orders">
            <thead>
              <tr>
                <th><input type="checkbox" aria-label="전체 선택" checked={allOn} onChange={toggleAll} /></th>
                <th>주문</th>
                <th>주문자</th>
                <th>받는 분 · 주소 · 상품</th>
                <th>금액</th>
                <th>상태</th>
                <th>입금확인</th>
                <th>송장번호</th>
              </tr>
            </thead>
            <tbody>
              {shown.map((o) => (
                <tr key={o.id} className={rowTone(o)}>
                  <td><input type="checkbox" aria-label={`${o.id} 선택`} checked={sel.has(o.id)} onChange={() => toggle(o.id)} /></td>
                  <td className="nowrap o-id">
                    <b className="num">{o.id}</b><div className="muted num" title={date(o.created_at)}>{shortDate(o.created_at)}</div>
                    {!o.purged_at && <button type="button" className="btn btn-sm o-edit" onClick={() => setEditOrder(o.id)}>고치기</button>}
                  </td>
                  <td className="nowrap o-buyer">
                    {o.purged_at ? (
                      <div className="muted">개인정보 파기됨 ({date(o.purged_at)})</div>
                    ) : (
                      <>
                        <b>{o.buyer_name}</b>
                        {isFarm(o) && (
                          <span
                            title="주문자가 농장 번호(NEXT_PUBLIC_FARM_PHONE)예요. 받는 분 카톡 문구가 농장 이름으로 나가요"
                            style={{ marginLeft: 6, padding: '0 6px', borderRadius: 4, background: 'var(--accent-soft)', color: 'var(--accent-text)', fontSize: 12, fontWeight: 700 }}
                          >
                            농장 주문
                          </span>
                        )}
                        <div className="muted">{phone(o.buyer_phone)}</div>
                        {o.payer_name && <div className="muted">입금자 {o.payer_name}</div>}
                      </>
                    )}
                    {canShare(o) && (
                      // 주문 안내 카톡은 아직 안 보냈을 때만 크게, 보낸 뒤에는 '더보기' 안으로
                      <div className="o-share">
                        {o.order_shared_at
                          ? <span className="muted sent" title={SHARE_TIP}>✓ 주문 안내 보냄 {md(kstDate(o.order_shared_at))}</span>
                          : <button type="button" className="btn btn-sm btn-kakao" title={SHARE_TIP} onClick={() => shareOrder(o)}>주문 안내 카톡</button>}
                        <details className="more">
                          <summary>더보기</summary>
                          <div className="more-menu">
                            {o.order_shared_at && <button type="button" className="btn btn-sm btn-kakao" onClick={() => shareOrder(o)}>주문 안내 다시 보내기</button>}
                            <button type="button" className="btn btn-sm" onClick={() => copyMsg(`${orderText(o)}\n주문 조회: ${siteOrigin()}/lookup`)}>주문 안내 문구 복사</button>
                            {(o.shipments || []).length > 1 && (
                              <button type="button" className="btn btn-sm" title="받는 분별 이름과 배송 조회 링크를 한 줄씩 모아 복사해요" onClick={() => copyRecipientLinks(o)}>
                                주문자에게 받는 분별 링크 복사
                              </button>
                            )}
                          </div>
                        </details>
                      </div>
                    )}
                  </td>
                  <td className="o-ships">
                    {[...(o.shipments || [])].sort((a, b) => a.seq - b.seq).map((s) => (
                      <div className="ship-line" key={s.id}>
                        {o.purged_at ? (
                          <div className="muted">받는 분 {s.seq} · 개인정보 파기됨 ({date(o.purged_at)})</div>
                        ) : (
                          <>
                            <div>
                              <b>{s.recipient_name}</b> <span className="muted">{phone(s.recipient_phone)}</span>
                              {dup.ships[s.id] && (
                                <span
                                  title={dup.ships[s.id]}
                                  style={{ marginLeft: 6, padding: '0 6px', border: '1px solid #D92D20', borderRadius: 4, color: '#B42318', fontSize: 12, fontWeight: 700, whiteSpace: 'nowrap', cursor: 'help' }}
                                >
                                  중복 의심
                                </span>
                              )}
                            </div>
                            <div className="muted">({s.zipcode}) {s.address1} {s.address2}</div>
                          </>
                        )}
                        <div>{(s.shipment_items || []).map((it) => `${it.products.name} ${Number(it.products.weight_kg)}kg×${it.qty}`).join(', ')}</div>
                        {!o.purged_at && s.memo && <div className="muted">메모: {s.memo}</div>}
                      </div>
                    ))}
                  </td>
                  <td className="nowrap o-amt num" data-label="금액"><b>{won(o.total_price)}</b><div className="muted">{boxesOf(o)}박스</div></td>
                  <td className="nowrap o-st" data-label="상태">
                    <StatusPill status={o.status} />
                    {NEXT[o.status] && !o.purged_at && (
                      <div style={{ marginTop: 6 }}>
                        <button className="btn btn-sm" onClick={() => setStatus([o.id], NEXT[o.status])}>
                          → {NEXT[o.status]}
                        </button>
                      </div>
                    )}
                  </td>
                  <td className="nowrap o-paid" data-label="입금확인">
                    <label className={o.paid_at ? 'paid-box on' : isUnpaid(o) ? 'paid-box unpaid' : 'paid-box'}>
                      <input
                        type="checkbox" aria-label={`${o.id} 입금확인`} checked={!!o.paid_at}
                        onChange={(e) => setPaid([o.id], e.target.checked)}
                      />
                      <span>{o.paid_at ? '입금됨' : isUnpaid(o) ? '미입금' : '입금'}</span>
                    </label>
                    {o.paid_at && <div className="muted num" style={{ fontSize: 12 }} title={date(o.paid_at)}>{shortDate(o.paid_at)}</div>}
                  </td>
                  <td className="o-trk" data-label="송장번호">
                    {[...(o.shipments || [])].sort((a, b) => a.seq - b.seq).map((s) => {
                      const nos = trackingList(s.tracking_no);
                      const locked = o.status === '취소' || !!o.purged_at;
                      // 송장이 있는 배송지: 받는 분께 배송 조회 링크 보내기
                      const share = nos.length > 0 && canShare(o) && s.track_token && (
                        <div className="o-share">
                          {s.share_sent_at
                            ? <span className="muted sent" title={SHARE_TIP}>✓ 배송 안내 보냄 {md(kstDate(s.share_sent_at))}</span>
                            : <button type="button" className="btn btn-sm btn-kakao" title={SHARE_TIP} onClick={() => shareShip(o, s)}>배송 안내 카톡</button>}
                          <details className="more">
                            <summary>더보기</summary>
                            <div className="more-menu">
                              {s.share_sent_at && <button type="button" className="btn btn-sm btn-kakao" onClick={() => shareShip(o, s)}>배송 안내 다시 보내기</button>}
                              <button type="button" className="btn btn-sm" onClick={() => copyMsg(`${shipText(o, s)}\n배송 조회: ${trackUrl(s.track_token)}`)}>배송 안내 문구 복사</button>
                            </div>
                          </details>
                        </div>
                      );
                      // 송장이 여러 개면 한 줄에 하나씩 보여주고, "고치기"를 누르면 쉼표로 이은 입력칸
                      if (nos.length > 1 && editing !== s.id) {
                        return (
                          <div className="ship-line" key={s.id}>
                            {nos.map((no) => <span key={no} className="nowrap num" style={{ fontSize: 14 }}>{no}</span>)}
                            {!locked && <button className="btn-text" style={{ alignSelf: 'flex-start', fontSize: 13 }} onClick={() => setEditing(s.id)}>고치기</button>}
                            {share}
                          </div>
                        );
                      }
                      return (
                        <div className="ship-line" key={s.id}>
                          {(o.shipments || []).length > 1 && !o.purged_at && <span className="muted" style={{ fontSize: 12 }}>{s.recipient_name}</span>}
                          <input
                            className="tracking-input" aria-label={o.purged_at ? `${o.id}-${s.seq} 송장번호` : `${s.recipient_name} 송장번호`}
                            defaultValue={nos.join(', ')} placeholder={nos.length ? '' : '쉼표로 여러 개'}
                            key={s.tracking_no || 'empty'}
                            autoFocus={editing === s.id}
                            onBlur={(e) => saveTracking(o, s, e.target.value)}
                            onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
                            disabled={locked}
                          />
                          {saved === s.id && <span className="saved" role="status">저장됨 ✓</span>}
                          {share}
                        </div>
                      );
                    })}
                  </td>
                </tr>
              ))}
              {shown.length === 0 && (
                <tr><td colSpan={8} className="muted o-empty" style={{ padding: 24, textAlign: 'center' }}>해당하는 주문이 없어요.</td></tr>
              )}
            </tbody>
          </table>
        </div>
        )}
        {sel.size > 0 && mobile && (
          // 휴대폰: 고른 주문 처리 버튼을 화면 아래에 두 줄로 크게. 덜 쓰는 것은 '그 밖에'
          <div className="sel-sheet" role="region" aria-label="고른 주문 처리">
            <div className="sel-sheet-head">
              <b>{sel.size}건 고름</b>
              <button type="button" className="btn-text" onClick={stopSelecting}>고르기 끝내기</button>
            </div>
            <div className="sel-sheet-grid">
              <button className="btn" onClick={() => setPaid(ids, true)}>입금확인</button>
              <button className="btn btn-primary" onClick={() => setStatus(ids, '발송중')}>발송중으로</button>
              <button className="btn" onClick={() => setStatus(ids, '발송완료')}>발송완료로</button>
              <button className="btn" onClick={exportExcel}>롯데 엑셀 받기</button>
            </div>
            <details className="sel-sheet-more">
              <summary>그 밖에 (배송완료·되돌리기·합치기·삭제)</summary>
              <div className="sel-sheet-grid">
                <button className="btn" onClick={() => setStatus(ids, '배송완료')}>배송완료로</button>
                <button className="btn" onClick={() => setStatus(ids, '접수')}>접수로 되돌리기</button>
                <button className="btn" onClick={() => setPaid(ids, false)}>입금확인 해제</button>
                <button className="btn" onClick={mergeSelected} disabled={sel.size < 2}>주문 합치기</button>
                <button className="btn" onClick={() => setStatus(ids, '취소')}>주문 취소</button>
                <button type="button" className="btn btn-danger" onClick={deleteSelected}>{sel.size}건 삭제</button>
              </div>
            </details>
          </div>
        )}
        {sel.size > 0 && !mobile && (
          <div className="actions sel-bar" role="region" aria-label="선택한 주문 처리">
            <b>선택 {sel.size}건</b>
            <button className="btn btn-primary" onClick={() => setStatus(ids, '발송중')}>발송중</button>
            <button className="btn" onClick={() => setStatus(ids, '발송완료')}>발송완료</button>
            <button className="btn" onClick={() => setStatus(ids, '배송완료')}>배송완료</button>
            <button className="btn" onClick={() => setStatus(ids, '접수')}>접수로 되돌리기</button>
            <button className="btn" onClick={() => setStatus(ids, '취소')}>취소</button>
            <button className="btn" onClick={() => setPaid(ids, true)}>입금확인 체크</button>
            <button className="btn" onClick={() => setPaid(ids, false)}>입금확인 해제</button>
            <button className="btn" onClick={mergeSelected} disabled={sel.size < 2} title="가장 작은 주문번호로 배송지를 모아요">주문 합치기</button>
            {/* 되돌릴 수 없는 삭제는 다른 버튼과 떨어뜨려 맨 오른쪽에 */}
            <button type="button" className="btn btn-danger" style={{ marginLeft: 'auto' }} onClick={deleteSelected}>선택 {sel.size}건 삭제</button>
          </div>
        )}

        <details className="panel-foot">
          <summary>엑셀·송장 도움말</summary>
          엑셀은 받는 분 한 곳·상품 한 종류당 한 줄이고, A열(주문번호)은 빈칸으로 나가요. 추천인은 엑셀에 포함되지 않아요.
          택배사에서 송장번호를 붙여 돌려준 엑셀을 그대로 &quot;송장 엑셀 업로드&quot;로 올리면 받는 사람 이름·전화번호(안 맞으면 전화번호만, 이름+주소)로 배송지를 찾아 송장이 들어가요. 수량이 2 이상이면 아래 줄 송장까지 한 배송지에 모두 들어가요. 송장을 넣기 전에 발송완료로 바꿔 둔 주문도 찾아요.
          못 찾은 건 표의 송장 칸에 직접 넣으면 되고, 여러 개는 쉼표로 구분해요. 송장이 들어가면 접수 주문이 자동으로 발송중이 돼요. 입금 여부는 배송과 따로 체크해요.
        </details>
      </section>

      {editOrder && orders.find((o) => o.id === editOrder) && (
        <OrderEdit
          order={orders.find((o) => o.id === editOrder)} products={products} notify={notify}
          onClose={() => setEditOrder(null)} onSaved={() => { setEditOrder(null); reload(); }}
        />
      )}
    </>
  );
}

// ---------- 휴대폰용 주문 카드 ----------
// 표를 억지로 접지 않고, 한 주문을 위에서 아래로 읽고 큰 버튼으로 바로 처리하게 그림.
// 순서: 주문번호·상태 → 주문자 → 받는 분마다(주소·상품·송장 입력·배송 안내) → 금액 → 입금·다음 단계 → 주문 안내·고치기
function OrderCard({ o, dup, selecting, selected, onToggle, act, saved }) {
  const ships = bySeq(o);
  const unpaid = isUnpaid(o);
  const locked = o.status === '취소' || !!o.purged_at;
  const next = NEXT[o.status] && !o.purged_at ? NEXT[o.status] : null;

  return (
    <article className={`ocard ${rowTone(o)}${selected ? ' picked' : ''}`} aria-label={`주문 ${o.id}번`}>
      <header className="oc-head">
        {selecting && (
          <label className="oc-check">
            <input type="checkbox" aria-label={`${o.id} 선택`} checked={selected} onChange={onToggle} />
          </label>
        )}
        <div className="oc-title" onClick={selecting ? onToggle : undefined}>
          <b className="oc-no">{o.id}번</b>
          <span className="muted" title={date(o.created_at)}>{shortDate(o.created_at)}</span>
        </div>
        <StatusPill status={o.status} />
      </header>

      {/* 주문자 */}
      <div className="oc-buyer">
        {o.purged_at ? (
          <div className="muted">개인정보 파기됨 ({date(o.purged_at)})</div>
        ) : (
          <>
            <div className="oc-who">
              <span className="oc-label">주문자</span>
              <b>{o.buyer_name}</b>
              {isFarm(o) && <span className="oc-tag farm">농장 주문</span>}
              <a className="oc-tel" href={`tel:${String(o.buyer_phone || '').replace(/\D/g, '')}`}>{phone(o.buyer_phone)}</a>
            </div>
            {o.payer_name && <div className="muted">입금자 {o.payer_name}</div>}
            {o.referrer_name && <div className="muted">추천인 {o.referrer_name}</div>}
          </>
        )}
      </div>

      {/* 받는 분마다 */}
      {ships.map((s) => {
        const nos = trackingList(s.tracking_no);
        return (
          <section className="oc-ship" key={s.id}>
            {o.purged_at ? (
              <div className="muted">받는 분 {s.seq} · 개인정보 파기됨</div>
            ) : (
              <>
                <div className="oc-who">
                  <span className="oc-label">받는 분{ships.length > 1 ? ` ${s.seq}` : ''}</span>
                  <b>{s.recipient_name}</b>
                  {dup.ships[s.id] && <span className="oc-tag dup" title={dup.ships[s.id]}>중복 의심</span>}
                  <a className="oc-tel" href={`tel:${String(s.recipient_phone || '').replace(/\D/g, '')}`}>{phone(s.recipient_phone)}</a>
                </div>
                <div className="oc-addr">({s.zipcode}) {s.address1} {s.address2}</div>
              </>
            )}
            <div className="oc-items">
              {(s.shipment_items || []).map((it) => (
                <span key={it.id}>{it.products?.name} {Number(it.products?.weight_kg)}kg <b>× {it.qty}</b></span>
              ))}
            </div>
            {!o.purged_at && s.memo && <div className="oc-memo">메모: {s.memo}</div>}

            <TrackingField o={o} s={s} nos={nos} locked={locked} saved={saved === s.id} save={act.saveTracking} />

            {nos.length > 0 && canShare(o) && s.track_token && (
              <div className="oc-row">
                {s.share_sent_at ? (
                  <>
                    <span className="oc-sent" title={SHARE_TIP}>✓ 배송 안내 보냄 {md(kstDate(s.share_sent_at))}</span>
                    <button type="button" className="btn oc-btn-sub" onClick={() => act.shareShip(o, s)}>다시 보내기</button>
                  </>
                ) : (
                  <button type="button" className="btn btn-kakao oc-btn-wide" title={SHARE_TIP} onClick={() => act.shareShip(o, s)}>
                    {ships.length > 1 ? `${s.recipient_name}님께 ` : ''}배송 안내 카톡 보내기
                  </button>
                )}
                <button type="button" className="btn oc-btn-sub" onClick={() => act.copyShip(o, s)}>문구 복사</button>
              </div>
            )}
          </section>
        );
      })}

      {/* 금액 + 큰 처리 버튼 */}
      <div className="oc-sum">
        <span>금액</span>
        <b className="num">{won(o.total_price)}</b>
        <span className="muted">{boxesOf(o)}박스</span>
      </div>
      <div className="oc-actions">
        {o.status !== '취소' && (
          <button
            type="button"
            className={`btn oc-paid ${o.paid_at ? 'on' : unpaid ? 'unpaid' : ''}`}
            aria-pressed={!!o.paid_at}
            onClick={() => act.setPaid([o.id], !o.paid_at)}
          >
            {o.paid_at ? <>✓ 입금됨 <small>{shortDate(o.paid_at)}</small></> : '입금 확인하기'}
          </button>
        )}
        {next && (
          <button type="button" className="btn btn-primary oc-next" onClick={() => act.setStatus([o.id], next)}>
            {{ 발송중: '발송중으로', 발송완료: '발송완료로', 배송완료: '배송완료로' }[next]} →
          </button>
        )}
      </div>
      {!o.purged_at && (
        <div className="oc-row oc-foot">
          {canShare(o) && (o.order_shared_at
            ? <span className="oc-sent" title={SHARE_TIP}>✓ 주문 안내 보냄 {md(kstDate(o.order_shared_at))}</span>
            : <button type="button" className="btn btn-kakao oc-btn-wide" title={SHARE_TIP} onClick={() => act.shareOrder(o)}>주문 안내 카톡</button>)}
          <button type="button" className="btn oc-btn-sub" onClick={() => act.edit(o.id)}>고치기</button>
          {canShare(o) && (
            <details className="more oc-more">
              <summary aria-label="더보기">⋯</summary>
              <div className="more-menu">
                {o.order_shared_at && <button type="button" className="btn btn-kakao" onClick={() => act.shareOrder(o)}>주문 안내 다시 보내기</button>}
                <button type="button" className="btn" onClick={() => act.copyOrder(o)}>주문 안내 문구 복사</button>
                {ships.length > 1 && <button type="button" className="btn" onClick={() => act.copyRecipientLinks(o)}>받는 분별 조회 링크 복사</button>}
              </div>
            </details>
          )}
        </div>
      )}
    </article>
  );
}

// 송장번호 칸 (휴대폰): 숫자 자판, 송장 하나에 한 칸. 이미 넣은 송장은 아래에 한 줄씩 + 지우기.
// 저장은 '저장' 버튼(또는 칸을 벗어날 때). 숫자 자판에는 엔터가 없는 폰이 많아서 버튼을 크게 둠
function TrackingField({ o, s, nos, locked, saved, save }) {
  const [v, setV] = useState('');
  const commit = () => {
    const add = trackingList(v);
    if (!add.length) return;
    setV('');
    save(o, s, [...nos, ...add].join(', '));
  };
  const remove = (no) => {
    if (!confirm(`송장번호 ${no}를 지울까요?`)) return;
    save(o, s, nos.filter((x) => x !== no).join(', '));
  };
  return (
    <div className="oc-trk">
      <div className="oc-label">송장번호{nos.length > 1 ? ` ${nos.length}개` : ''}</div>
      {nos.map((no) => (
        <div className="oc-trk-no" key={no}>
          <b className="num">{no}</b>
          {!locked && <button type="button" className="btn-text" onClick={() => remove(no)} aria-label={`${no} 지우기`}>지우기</button>}
        </div>
      ))}
      {!locked && (
        <div className="oc-trk-add">
          <input
            className="tracking-input" inputMode="numeric" enterKeyHint="done" autoComplete="off"
            aria-label={`${s.recipient_name || ''} 송장번호 ${nos.length ? '추가' : '입력'}`}
            placeholder={nos.length ? '송장 더 넣기' : '송장번호 12자리'}
            value={v} onChange={(e) => setV(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
            onBlur={commit}
          />
          {/* 누르면 칸을 벗어나면서 저장됨 (onBlur) */}
          <button type="button" className="btn oc-save" disabled={!v.trim()}>저장</button>
        </div>
      )}
      {saved && <span className="saved" role="status">저장됨 ✓</span>}
    </div>
  );
}

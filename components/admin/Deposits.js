'use client';

import { useMemo, useRef, useState } from 'react';
import { supabase } from '@/lib/supabase';
import { won, date } from '@/lib/format';
import { parseDepositFile, parseDepositText, matchDeposits } from '@/lib/deposits';

const MINI = { height: 32, fontSize: 13, padding: '0 10px', borderRadius: 6 };
const who = (o) => `${o.id}번 ${o.buyer_name}${o.payer_name && o.payer_name !== o.buyer_name ? ` (입금자 ${o.payer_name})` : ''}`;
// 받는 분 이름들 (주문자와 같은 이름은 뺌)
const toWhom = (o) => {
  const names = [...new Set((o.shipments || []).map((s) => (s.recipient_name || '').trim()).filter((n) => n && n !== o.buyer_name))];
  if (!names.length) return '';
  return `→ 받는 분 ${names.slice(0, 3).join(', ')}${names.length > 3 ? ` 외 ${names.length - 3}명` : ''}`;
};
const hitLabel = (h) => (h ? `${h.role} ${h.raw} 이름 맞음` : '');
const when = (d) => (d.at ? date(d.at) : '');
const depLabel = (d) => `${when(d)} ${d.name || '(이름 없음)'} ${won(d.amount)}`.trim();

// 은행 입금 내역(엑셀·CSV·붙여넣기)을 올리면 미입금 주문과 맞춰 봄.
// 확실한 건(이름 + 금액이 맞음)은 바로 입금확인, 나머지는 한 건씩 확인 버튼.
export default function Deposits({ orders, reload, notify, onClose }) {
  const [paste, setPaste] = useState('');
  const [result, setResult] = useState(null); // { source, total, certain, unsure, already, none, waiting }
  const [done, setDone] = useState({}); // 입금 key → 확인한 주문 번호들 (또는 'skip')
  const [busy, setBusy] = useState(false);
  const [drag, setDrag] = useState(false);
  const fileRef = useRef();

  // 붙여넣는 즉시 몇 건이 읽히는지 미리 보여 줌 (확인 버튼 누르기 전)
  const preview = useMemo(() => {
    if (!paste.trim()) return null;
    try { return parseDepositText(paste); } catch { return []; }
  }, [paste]);

  async function markPaid(list) {
    // list: [{ id, at }]  입금 시각을 알면 그 시각으로 저장
    const fails = [];
    await Promise.all(list.map(async ({ id, at }) => {
      const { error } = await supabase.from('orders').update({ paid_at: at || new Date().toISOString() }).eq('id', id).is('paid_at', null);
      if (error) fails.push(id);
    }));
    return fails;
  }

  async function run(deposits, source) {
    if (!deposits.length) return notify('입금 줄을 찾지 못했어요. 입금 금액과 보낸 분이 있는 내역인지 확인해 주세요.');
    setBusy(true);
    const m = matchDeposits(deposits, orders);
    const fails = await markPaid(m.certain.map(({ d, o }) => ({ id: o.id, at: d.at })));
    setBusy(false);
    setDone({});
    setResult({ source, total: deposits.length, ...m, fails });
    notify(`입금 ${deposits.length}건 확인 · 자동 입금확인 ${m.certain.length - fails.length}건 · 확인 필요 ${m.unsure.length}건`);
    reload();
  }

  async function runFile(file) {
    if (!file) return;
    try { await run(await parseDepositFile(file), file.name); } catch (err) { setBusy(false); notify(err.message); }
  }

  async function onFile(e) {
    const file = e.target.files?.[0];
    e.target.value = '';
    await runFile(file);
  }

  // 파일을 이 칸에 끌어다 놓기 (PC)
  function onDrop(e) {
    e.preventDefault();
    setDrag(false);
    const file = e.dataTransfer?.files?.[0];
    if (file) runFile(file);
    else {
      const t = e.dataTransfer?.getData('text');
      if (t) setPaste((p) => (p.trim() ? p.trimEnd() + '\n\n' : '') + t);
    }
  }

  // 휴대폰: 문자 앱에서 '복사' 한 뒤 이 버튼 한 번 → 칸에 이어 붙임 (여러 통을 차례로 복사해 계속 누르면 됨)
  async function pasteClipboard() {
    try {
      const t = await navigator.clipboard.readText();
      if (!t.trim()) return notify('복사된 글이 없어요. 문자를 길게 눌러 복사한 뒤 다시 눌러 주세요.');
      setPaste((p) => {
        if (p.includes(t.trim())) { notify('이미 붙여넣은 문자예요.'); return p; }
        return (p.trim() ? p.trimEnd() + '\n\n' : '') + t.trim();
      });
    } catch {
      notify('이 브라우저는 바로 붙여넣기를 막아 두었어요. 아래 칸을 길게 눌러 \'붙여넣기\'를 해 주세요.');
    }
  }

  async function onPaste() {
    try { await run(parseDepositText(paste), '붙여넣은 내역'); setPaste(''); } catch (err) { setBusy(false); notify(err.message); }
  }

  // cands: [{ o, hit, amountOk }]
  async function confirmOne(u, cands) {
    const ids = cands.map((c) => c.o.id);
    const c0 = cands[0];
    // 이름이 안 맞는 주문(제3자 입금)을 고르고 주문에 입금자명이 비어 있으면, 보낸 사람 이름을 입금자명으로 남김
    const savePayer = !u.together && !c0.hit && u.d.name && !c0.o.payer_name ? u.d.name : '';
    const ask = u.together
      ? `입금 ${won(u.d.amount)}(${u.d.name || '이름 없음'})으로 주문 ${ids.join(', ')}번을 모두 입금확인할까요?`
      : `입금 ${won(u.d.amount)}(${u.d.name || '이름 없음'})을 주문 ${who(c0.o)} (${won(c0.o.total_price)})의 입금으로 확인할까요?`
        + (c0.o.total_price !== u.d.amount ? `\n※ 금액이 ${won(Math.abs(c0.o.total_price - u.d.amount))} ${c0.o.total_price > u.d.amount ? '모자라요' : '많아요'}.` : '')
        + (savePayer ? `\n※ 이 주문의 입금자명을 "${savePayer}"(으)로 적어 둘게요.` : '');
    if (!confirm(ask)) return;
    const fails = await markPaid(ids.map((id) => ({ id, at: u.d.at })));
    if (fails.length) return notify('입금 저장 실패: ' + fails.join(', ') + '번');
    if (savePayer) await supabase.from('orders').update({ payer_name: savePayer }).eq('id', c0.o.id).is('payer_name', null);
    setDone((x) => ({ ...x, [u.d.key]: ids }));
    notify(`주문 ${ids.join(', ')}번 입금확인`);
    reload();
  }

  async function undo(o) {
    const { error } = await supabase.from('orders').update({ paid_at: null }).eq('id', o.id);
    if (error) return notify('되돌리기 실패: ' + error.message);
    notify(`주문 ${o.id}번 입금확인 해제`);
    reload();
  }

  // 표 위쪽의 최신 주문 상태로 다시 보기 (되돌린 주문 표시용)
  const paidNow = (id) => !!orders.find((o) => o.id === id)?.paid_at;

  return (
    <section className="panel deposits">
      <div className="panel-head">
        <h2>입금 내역으로 입금확인</h2>
        <span className="muted">은행 앱·인터넷뱅킹에서 받은 거래내역 엑셀(CSV)을 올리거나, 입금 알림 문자·표를 붙여넣어요.</span>
        <button className="btn-text" style={{ marginLeft: 'auto' }} onClick={onClose}>닫기</button>
      </div>
      <div
        className={`dep-input${drag ? ' dep-drag' : ''}`}
        onDragOver={(e) => { e.preventDefault(); setDrag(true); }}
        onDragLeave={() => setDrag(false)}
        onDrop={onDrop}
      >
        <div className="dep-ways">
          <button className="btn btn-primary" disabled={busy} onClick={pasteClipboard}>📋 복사한 문자 붙여넣기</button>
          <button className="btn" disabled={busy} onClick={() => fileRef.current?.click()}>{busy ? '확인 중…' : '📄 거래내역 파일 올리기'}</button>
          <input ref={fileRef} type="file" accept=".xlsx,.xls,.csv,.txt" hidden onChange={onFile} />
        </div>
        <div className="muted" style={{ fontSize: 13 }}>
          문자 여러 통을 한꺼번에 붙여넣어도 한 통씩 나눠 읽어요. 같은 문자를 두 번 넣어도 한 번만 세요.
          PC에서는 엑셀 파일을 이 칸에 끌어다 놓아도 돼요.
        </div>
        <textarea
          className="dep-paste" value={paste} onChange={(e) => setPaste(e.target.value)} rows={5}
          placeholder={'여기에 입금 알림 문자를 붙여넣어요. 여러 통도 한 번에 돼요.\n예) [Web발신] 농협 입금50,000원 12/10 14:32 351-****-1234 홍길동 잔액1,234,000\n엑셀에서 표를 복사해 붙여넣어도 돼요 (제목 줄 포함).'}
        />
        {preview && (
          <div className="dep-preview">
            {preview.length === 0
              ? <span className="muted">아직 입금 문자를 못 읽었어요. 입금 금액(예: 입금 50,000원)이 들어 있는지 봐 주세요.</span>
              : <>
                  <b>입금 {preview.length}건 읽음</b>
                  <span className="muted"> · 합계 {won(preview.reduce((n, d) => n + d.amount, 0))}</span>
                  <div className="dep-chips">
                    {preview.slice(0, 12).map((d) => <span key={d.key} className="dep-chip">{d.name || '이름 없음'} {won(d.amount)}</span>)}
                    {preview.length > 12 && <span className="muted">외 {preview.length - 12}건</span>}
                  </div>
                </>}
          </div>
        )}
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <button className={`btn${preview?.length ? ' btn-primary' : ''}`} disabled={busy || !preview?.length} onClick={onPaste}>
            {preview?.length ? `${preview.length}건 주문과 맞춰 보기` : '붙여넣은 내역 확인'}
          </button>
          {paste && <button className="btn-text" onClick={() => setPaste('')}>지우기</button>}
        </div>
        <div className="muted" style={{ fontSize: 12 }}>
          보낸 이름을 주문의 <b>입금자명·주문자·받는 분</b> 이름과 모두 대조해요. 셋 중 하나와 이름이 맞고 금액도 같으면 바로 입금확인돼요.
          이름이 아무와도 안 맞아도 금액이 같은 주문이 있으면(다른 사람이 대신 보낸 경우) 후보로 보여 드리니 눌러서 확인해 주세요.
          금액은 주문할 때 금액 기준이에요. 출금 줄은 무시해요.
        </div>
      </div>

      {result && (
        <div className="dep-result">
          <div className="dep-sum">
            <b>{result.source}</b> · 입금 {result.total}건 →
            자동 입금확인 <b>{result.certain.length - result.fails.length}</b> · 확인 필요 <b>{result.unsure.length}</b>
            {' '}· 이미 확인됨 {result.already.length} · 맞는 주문 없음 {result.none.length}
          </div>
          {result.fails.length > 0 && <div className="error">입금 저장 실패: 주문 {result.fails.join(', ')}번. 다시 올려 주세요.</div>}

          {result.unsure.length > 0 && (
            <div className="dep-group">
              <h3>⚠️ 확인이 필요한 입금 {result.unsure.length}건</h3>
              {result.unsure.map((u) => {
                const ok = done[u.d.key];
                return (
                  <div key={u.d.key} className="dep-item" style={ok ? { opacity: 0.55 } : undefined}>
                    <div><b>{depLabel(u.d)}</b> <span className="muted">· {u.reason}</span></div>
                    {u.thirdParty && !ok && <div className="muted" style={{ fontSize: 12 }}>보낸 분 이름이 주문자·받는 분·입금자명 누구와도 안 맞아요. 아는 분이 대신 보낸 게 맞는지 확인하고 눌러 주세요.</div>}
                    {u.d.text && u.d.text !== u.d.name && <div className="muted" style={{ fontSize: 12 }}>내역: {u.d.text}</div>}
                    {ok === 'skip' ? <div className="muted">건너뜀</div> : ok ? <div style={{ color: 'var(--green)', fontWeight: 700 }}>주문 {ok.join(', ')}번 입금확인함</div> : (
                      <div className="dep-cands">
                        {u.together ? (
                          <button className="btn" style={MINI} onClick={() => confirmOne(u, u.cands)}>
                            {u.cands.map((c) => `${c.o.id}번`).join('+')} 모두 입금확인 ({won(u.cands.reduce((n, c) => n + c.o.total_price, 0))})
                          </button>
                        ) : u.cands.slice(0, 6).map((c) => (
                          <button key={c.o.id} className="btn dep-cand" onClick={() => confirmOne(u, [c])}>
                            <span><b>{who(c.o)}</b> {toWhom(c.o)}</span>
                            <span>
                              {won(c.o.total_price)}{' '}
                              {c.amountOk && <span className="dep-tag ok">금액 맞음</span>}
                              {c.hit && <span className="dep-tag">{hitLabel(c.hit)}</span>}
                              {' '}· 주문 {date(c.o.created_at)} <b>→ 이 주문으로 확인</b>
                            </span>
                          </button>
                        ))}
                        {!u.together && u.cands.length > 6 && <span className="muted">외 {u.cands.length - 6}건 (검색해서 표에서 체크해 주세요)</span>}
                        <button className="btn-text" onClick={() => setDone((x) => ({ ...x, [u.d.key]: 'skip' }))}>건너뛰기</button>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}

          {result.none.length > 0 && (
            <div className="dep-group">
              <h3>맞는 주문이 없는 입금 {result.none.length}건</h3>
              <div className="muted" style={{ fontSize: 12 }}>이름도 금액도 맞는 미입금 주문이 없어요. 다른 일로 들어온 돈이거나, 여러 주문을 한 번에 보낸 경우일 수 있어요.</div>
              {result.none.map(({ d }) => (
                <div key={d.key} className="dep-item"><b>{depLabel(d)}</b>{d.text && d.text !== d.name && <span className="muted" style={{ fontSize: 12 }}> · {d.text}</span>}</div>
              ))}
            </div>
          )}

          <div className="dep-group">
            <h3>아직 입금이 안 보이는 주문 {result.waiting.length}건</h3>
            <div className="muted" style={{ fontSize: 12 }}>이번 내역에서 이름이나 금액이 맞는 입금을 못 찾은 미입금 주문이에요 (취소 제외).</div>
            {result.waiting.length === 0 ? <div className="muted">없어요 👍</div> : (
              <div className="dep-waiting">
                {result.waiting.map((o) => (
                  <div key={o.id} className="dep-item">
                    <b>{who(o)}</b> {toWhom(o)} · {won(o.total_price)} <span className="muted">· 주문 {date(o.created_at)}</span>
                  </div>
                ))}
              </div>
            )}
          </div>

          {result.certain.length > 0 && (
            <details className="dep-group">
              <summary><b>✅ 자동으로 입금확인한 주문 {result.certain.length}건</b> (눌러서 보기)</summary>
              {result.certain.map(({ d, o, hit }) => (
                <div key={d.key} className="dep-item">
                  {depLabel(d)} → <b>{who(o)}</b> {won(o.total_price)} {hit && <span className="dep-tag">{hitLabel(hit)}</span>}
                  {paidNow(o.id)
                    ? <button className="btn-text" onClick={() => undo(o)}>잘못 맞췄으면 해제</button>
                    : <span className="muted"> (해제됨)</span>}
                </div>
              ))}
            </details>
          )}

          {result.already.length > 0 && (
            <details className="dep-group">
              <summary>이미 입금확인돼 있던 입금 {result.already.length}건</summary>
              {result.already.map(({ d, o }) => <div key={d.key} className="dep-item muted">{depLabel(d)} → {who(o)}</div>)}
            </details>
          )}
        </div>
      )}
    </section>
  );
}

// 받는 분용 배송 조회 화면 (/t/<토큰>). 어르신이 보기 쉽게 큰 글씨·큰 버튼
// get_tracking 은 배송지 하나만, 가린 이름·상품·송장·날짜만 돌려줌 (전화·주소·금액·입금 여부 없음)
import { supabase } from '@/lib/supabase';
import { config, lotteLink, FARM_PHONE } from '@/lib/config';
import CopyButton from '@/components/CopyButton';

export const dynamic = 'force-dynamic'; // 송장이 들어가면 바로 보이게 (정적 캐시 금지)
export const revalidate = 0;
export const fetchCache = 'force-no-store';

export const metadata = {
  title: `${config.farmName} 감귤 배송 안내`,
  robots: 'noindex',
};

const STEPS = [
  { key: '접수', label: '주문접수', at: 'ordered_at' },
  { key: '발송중', label: '발송중', at: 'shipped_at' },
  { key: '발송완료', label: '발송완료', at: 'delivered_at' },
  { key: '배송완료', label: '배송완료', at: 'arrived_at' },
];

const day = (s) =>
  s ? new Date(s).toLocaleDateString('ko-KR', { timeZone: 'Asia/Seoul', month: 'numeric', day: 'numeric' }) : '';

async function load(token) {
  if (!/^[0-9a-f]{32}$/.test(token || '')) return null;
  const { data, error } = await supabase.rpc('get_tracking', { p_token: token });
  if (error) return { error: true };
  return data || null;
}

export default async function TrackPage({ params }) {
  const { token } = await params;
  const t = await load(token);

  return (
    <main className="shop trk">
      <header className="trk-head">
        <h1>{config.farmName} 감귤 배송 안내</h1>
      </header>
      <div className="trk-body">
        {!t && <p className="trk-msg">주소가 올바르지 않아요. 받으신 링크를 다시 눌러 주세요.</p>}
        {t?.error && <p className="trk-msg">지금은 불러오지 못했어요. 잠시 후 다시 눌러 주세요.</p>}
        {t && !t.error && <Tracking t={t} />}
        <Footer />
      </div>
    </main>
  );
}

function Tracking({ t }) {
  const nos = t.tracking_nos || [];
  const cancelled = t.status === '취소';
  const cur = STEPS.findIndex((s) => s.key === t.status);
  // 마지막 단계(배송완료)에 오면 진행 중이 아니라 끝난 것이라 ✓ 로
  const isDone = (i) => i < cur || (i === cur && cur === STEPS.length - 1);

  return (
    <>
      <section className="trk-who">
        {t.recipient_name
          ? <p className="trk-big"><b>{t.recipient_name}</b>님께 보낸 감귤이에요</p>
          : <p className="trk-big">보내 드린 감귤이에요</p>}
        {t.farm_order
          ? <p>보내신 분: <b>{config.farmName}</b></p>
          : t.sender_name && <p>보내신 분: <b>{t.sender_name}</b></p>}
        {t.items?.length > 0 && (
          <ul className="trk-items">
            {t.items.map((it, i) => <li key={i}>{it.name} {Number(it.weight_kg)}kg × {it.qty}상자</li>)}
          </ul>
        )}
      </section>

      {cancelled ? (
        <p className="trk-msg">취소된 주문이에요. 궁금하시면 농장에 전화해 주세요.</p>
      ) : (
        <>
          <ol className="trk-steps" aria-label={`지금 단계: ${STEPS[cur]?.label || t.status}`}>
            {STEPS.map((s, i) => (
              <li key={s.key} className={isDone(i) ? 'done' : i === cur ? 'now' : ''}>
                <span className="dot" aria-hidden="true">{isDone(i) ? '✓' : i + 1}</span>
                <span>{s.label}</span>
                {i <= cur && t[s.at] && <small>{day(t[s.at])}</small>}
              </li>
            ))}
          </ol>

          {nos.length > 0 ? (
            <section className="trk-ship">
              {nos.map((no, i) => (
                <a key={no} className="trk-go" href={lotteLink(no)} target="_blank" rel="noopener noreferrer">
                  {nos.length > 1 ? `${i + 1}번 상자 배송 위치 보기` : '배송 위치 보기'}
                </a>
              ))}
              <p className="trk-small">버튼을 누르면 롯데택배 화면에서 지금 어디쯤인지 보여요</p>
              {nos.map((no, i) => (
                <div key={no} className="trk-no">
                  <span>{nos.length > 1 ? `${i + 1}번 상자 송장번호` : '송장번호'}</span>
                  <b>{no}</b>
                  <CopyButton text={no} label="송장번호 복사" className="btn trk-copy" />
                </div>
              ))}
            </section>
          ) : (
            <p className="trk-msg">
              아직 발송 전이에요. 발송되면 이 화면에 배송 위치 보기 버튼이 생겨요.
              이 링크를 지우지 말고 나중에 다시 눌러 보세요.
            </p>
          )}
        </>
      )}
    </>
  );
}

function Footer() {
  return (
    <footer className="trk-foot">
      {FARM_PHONE && (
        <a className="trk-call" href={`tel:${FARM_PHONE.replace(/[^0-9+]/g, '')}`}>농장에 전화하기</a>
      )}
      <p className="trk-small">롯데택배 고객센터 1588-2121</p>
    </footer>
  );
}

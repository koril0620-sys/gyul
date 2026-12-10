// 배송완료 자동 표시 크론 (vercel.json, 매일 한국시간 저녁 8시).
// 발송중·발송완료 주문 중 모든 송장이 롯데택배에서 '배달완료'인 주문을 '배송완료'로 바꿈.
// 송장이 하나라도 없거나, 하나라도 아직이거나, 롯데택배 화면을 못 읽으면 그 주문은 그대로 둠.
// Vercel 이 CRON_SECRET 환경 변수가 있으면 "Authorization: Bearer <CRON_SECRET>" 을 붙여 호출함
import { NextResponse } from 'next/server';
import { bearer, getAdmin } from '@/lib/supabaseAdmin';
import { trackingList } from '@/lib/format';
import { lotteResult } from '@/lib/lotte';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const DAYS = 30;        // 발송한 지 이만큼 지난 주문은 더 보지 않음 (반송·분실 등은 관리자가 직접)
const PARALLEL = 4;     // 롯데택배에 한꺼번에 보내는 조회 수 (너무 많이 보내지 않게)

export async function GET(request) {
  const secret = process.env.CRON_SECRET;
  if (!secret || bearer(request) !== secret) return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  try {
    const db = getAdmin();
    const since = new Date(Date.now() - DAYS * 86400000).toISOString();
    const { data: orders, error } = await db
      .from('orders')
      .select('id, status, shipped_at, delivered_at, shipments(tracking_no)')
      .in('status', ['발송중', '발송완료'])
      .is('purged_at', null)
      .or(`shipped_at.is.null,shipped_at.gte."${since}"`)
      .order('id')
      .limit(300);
    if (error) throw error;

    // 주문마다 송장 목록. 배송지 중 하나라도 송장이 없으면 아직 다 안 보낸 것이라 건너뜀
    const targets = orders
      .map((o) => ({ o, nos: (o.shipments || []).map((s) => trackingList(s.tracking_no)) }))
      .filter((x) => x.nos.length && x.nos.every((n) => n.length))
      .map((x) => ({ o: x.o, nos: [...new Set(x.nos.flat())] }));

    const allNos = [...new Set(targets.flatMap((x) => x.nos))];
    const result = new Map();
    for (let i = 0; i < allNos.length; i += PARALLEL) {
      const chunk = allNos.slice(i, i + PARALLEL);
      const got = await Promise.all(chunk.map(lotteResult));
      chunk.forEach((no, k) => result.set(no, got[k]));
    }

    const done = targets.filter((x) => x.nos.every((no) => result.get(no) === '배달완료')).map((x) => x.o);
    const now = new Date().toISOString();
    let changed = 0;
    for (const o of done) {
      const { data, error: e } = await db
        .from('orders')
        .update({ status: '배송완료', arrived_at: now, delivered_at: o.delivered_at || now })
        .eq('id', o.id).in('status', ['발송중', '발송완료']).is('purged_at', null)
        .select('id');
      if (e) console.error('[lotte-delivered] update', o.id, e.message);
      else changed += data.length;
    }

    const unreadable = allNos.filter((no) => result.get(no) == null).length;
    if (unreadable) console.warn(`[lotte-delivered] 롯데택배 결과를 못 읽은 송장 ${unreadable}개`);
    return NextResponse.json({ ok: true, orders: targets.length, trackings: allNos.length, unreadable, delivered: changed });
  } catch (e) {
    console.error('[lotte-delivered]', e.message);
    return NextResponse.json({ ok: false }, { status: 500 });
  }
}

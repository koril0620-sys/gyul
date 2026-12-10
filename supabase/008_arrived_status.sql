-- =========================================================
-- 감귤 주문 웹 - '배송완료' 단계 추가 (마이그레이션)
-- 배송 상태: 접수 → 발송중 → 발송완료 → 배송완료 (+ 취소)
-- 배송완료는 매일 저녁 크론(/api/cron/lotte-delivered)이 롯데택배 조회에서 '배달완료'를 보고 바꿈 (관리자도 직접 바꿀 수 있음)
-- 007 까지 실행한 DB에서 SQL Editor 에 통째로 붙여넣고 한 번 실행
-- (여러 번 실행해도 안전. 새로 설치하면 schema.sql 에 이미 들어 있음)
-- =========================================================

-- ---------- 1) 배송완료 시각 ----------
alter table orders add column if not exists arrived_at timestamptz;

-- ---------- 2) 상태 제약에 '배송완료' 추가 ----------
alter table orders drop constraint if exists orders_status_check;
alter table orders add constraint orders_status_check
  check (status in ('접수','발송중','발송완료','배송완료','취소'));

-- ---------- 3) 받는 분 배송 조회: 배송완료 시각도 돌려줌 ----------
-- ---------- [고객] 배송 조회 링크 (/t/<토큰>) ----------
-- 배송지 하나만 반환. 전화번호·주소·금액·입금 여부는 절대 반환하지 않음
-- 토큰이 없거나 틀리면 null. 개인정보가 파기된 주문이면 상태와 송장만
create or replace function get_tracking(p_token text)
returns jsonb
language sql stable security definer set search_path = public as $$
  select case
    when o.purged_at is not null then
      jsonb_build_object('purged', true, 'status', o.status, 'tracking_nos', t.nos)
    else
      jsonb_build_object(
        'purged', false,
        'status', o.status,
        'farm_order', f.farm,   -- 농장 주문이면 화면에서 보내신 분을 농장 이름으로
        'recipient_name', mask_name(s.recipient_name),
        'sender_name', case when f.farm then null else mask_name(o.buyer_name) end,
        'items', coalesce((
          select jsonb_agg(jsonb_build_object('name', p.name, 'weight_kg', p.weight_kg, 'qty', si.qty) order by si.id)
          from shipment_items si join products p on p.id = si.product_id
          where si.shipment_id = s.id), '[]'::jsonb),
        'tracking_nos', t.nos,
        'ordered_at', o.created_at,
        'shipped_at', o.shipped_at,
        'delivered_at', o.delivered_at,
        'arrived_at', o.arrived_at)
  end
  from shipments s
  join orders o on o.id = s.order_id
  cross join lateral (select is_farm_phone(o.buyer_phone) as farm) f
  -- 송장 칸("260177521111, 260177521122")을 숫자 묶음 배열로 (하이픈 무시, 중복 제거, 순서 유지)
  cross join lateral (
    select coalesce(jsonb_agg(x.n order by x.ord), '[]'::jsonb) as nos
    from (
      select n, min(ord) as ord
      from unnest(regexp_split_to_array(replace(coalesce(s.tracking_no, ''), '-', ''), '[^0-9]+'))
           with ordinality as u(n, ord)
      where n <> ''
      group by n
    ) x
  ) t
  where p_token is not null and p_token <> '' and s.track_token = p_token;
$$;

-- ---------- 4) 주문 합치기: 배송완료 시각도 합침 ----------
-- ---------- 3) 주문 합치기 ----------
-- 가장 작은 주문번호에 나머지 주문의 배송지를 옮기고 나머지 주문은 삭제. 대상 주문번호를 돌려줌
-- 거부: 2건 미만 / 없는 주문 / 취소 / 개인정보 파기 / 배송 상태가 서로 다름
create or replace function merge_orders(p_ids bigint[])
returns bigint
language plpgsql set search_path = public as $$
declare
  v_ids    bigint[];
  v_target bigint;
  v_found  int;
  v_max    int;
begin
  select coalesce(array_agg(distinct x order by x), '{}') into v_ids
  from unnest(coalesce(p_ids, '{}'::bigint[])) as x
  where x is not null;

  if cardinality(v_ids) < 2 then
    raise exception '합칠 주문을 2건 이상 골라 주세요';
  end if;

  -- 합치는 동안 다른 변경이 끼어들지 않게 잠금
  perform 1 from orders where id = any(v_ids) order by id for update;

  select count(*) into v_found from orders where id = any(v_ids);
  if v_found <> cardinality(v_ids) then
    raise exception '이미 지워진 주문이 섞여 있어요. 새로고침 후 다시 해 주세요';
  end if;
  if exists (select 1 from orders where id = any(v_ids) and status = '취소') then
    raise exception '취소된 주문은 합칠 수 없어요';
  end if;
  if exists (select 1 from orders where id = any(v_ids) and purged_at is not null) then
    raise exception '개인정보가 파기된 주문은 합칠 수 없어요';
  end if;
  if (select count(distinct status) from orders where id = any(v_ids)) > 1 then
    raise exception '배송 상태(접수·발송중·발송완료·배송완료)가 서로 다른 주문은 합칠 수 없어요';
  end if;

  v_target := v_ids[1]; -- 가장 작은 주문번호

  -- 배송지 옮기기: seq 는 대상의 기존 최대 seq 다음부터 (원래 주문번호 → seq 순서)
  select coalesce(max(seq), 0) into v_max from shipments where order_id = v_target;
  with moved as (
    select id, row_number() over (order by order_id, seq) as rn
    from shipments
    where order_id = any(v_ids) and order_id <> v_target
  )
  update shipments s
     set order_id = v_target, seq = v_max + m.rn
    from moved m
   where s.id = m.id;

  update orders t set
    -- 금액: 합친 모든 상품의 수량 × 주문 시점 단가
    total_price = coalesce((
      select sum(si.qty * si.unit_price)
      from shipments s join shipment_items si on si.shipment_id = s.id
      where s.order_id = v_target), 0)::int,
    -- 입금: 모두 입금확인이면 가장 이른 시각, 하나라도 미입금이면 미입금
    paid_at = (select case when bool_and(o.paid_at is not null) then min(o.paid_at) end
               from orders o where o.id = any(v_ids)),
    -- 추천인: 대상에 없으면 다른 주문(주문번호 순)의 첫 값
    referrer_name = coalesce(nullif(trim(t.referrer_name), ''), (
      select o.referrer_name from orders o
      where o.id = any(v_ids) and o.id <> v_target and nullif(trim(o.referrer_name), '') is not null
      order by o.id limit 1)),
    -- 발송·발송완료·배송완료 시각: 가장 이른 값 (상태가 같으므로 같은 단계)
    shipped_at   = (select min(o.shipped_at)   from orders o where o.id = any(v_ids)),
    delivered_at = (select min(o.delivered_at) from orders o where o.id = any(v_ids)),
    arrived_at   = (select min(o.arrived_at)   from orders o where o.id = any(v_ids))
    -- buyer_name, buyer_phone, payer_name, notified_at, created_at 은 대상 것 그대로
  where t.id = v_target;

  delete from orders where id = any(v_ids) and id <> v_target;
  return v_target;
end;
$$;

-- ---------- 5) 개인정보 파기: 배송완료 주문도 대상 ----------
create or replace function purge_personal_data(p_months int default 6)
returns integer
language plpgsql security definer set search_path = public as $$
declare
  v_ids bigint[];
begin
  if p_months is null or p_months < 1 then
    raise exception '보관 기간(개월)은 1 이상이어야 해요';
  end if;

  -- 대상: 아직 파기 안 된 주문 중
  --   발송완료 → 발송완료 시각(delivered_at) 기준, 배송완료 → 배송완료 시각(없으면 발송완료 시각) 기준, 취소 → 주문일(created_at) 기준으로 p_months개월 지난 것
  with t as (
    select id from orders
    where purged_at is null
      and ((status = '발송완료' and delivered_at < now() - make_interval(months => p_months))
        or (status = '배송완료' and coalesce(arrived_at, delivered_at) < now() - make_interval(months => p_months))
        or (status = '취소'     and created_at   < now() - make_interval(months => p_months)))
    for update
  )
  select coalesce(array_agg(id), '{}') into v_ids from t;

  if cardinality(v_ids) = 0 then
    return 0;
  end if;

  -- 배송지: NOT NULL 컬럼은 대체값, 나머지는 null
  update shipments
     set recipient_name = '(파기)', recipient_phone = '', zipcode = null,
         address1 = '(파기)', address2 = null, memo = null
   where order_id = any(v_ids);

  -- 주문자
  update orders
     set buyer_name = '(파기)', buyer_phone = '', payer_name = null, purged_at = now()
   where id = any(v_ids);

  return cardinality(v_ids);
end;
$$;

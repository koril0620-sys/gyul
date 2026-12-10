-- =========================================================
-- 감귤 주문 웹 - Supabase 스키마
-- Supabase 대시보드 > SQL Editor 에 통째로 붙여넣고 실행
-- =========================================================

-- ---------- 상품 ----------
create table if not exists products (
  id          bigint generated always as identity primary key,
  name        text    not null,            -- 노지감귤, 한라봉
  ship_name   text,                        -- 택배 품목명 (밀감10k). 비우면 '노지감귤10k'처럼 자동
  weight_kg   numeric not null,            -- 5, 10, 3
  price       integer not null default 0,  -- 원 (판매 현황 금액도 이 현재 가격으로 계산)
  is_active   boolean not null default true,
  sale_end    date,                        -- 판매 종료일. 비우면 계속 판매 (재고 제한 없음)
  sort_order  integer not null default 0,
  created_at  timestamptz not null default now()
);
-- 예전에 만든 DB에서 다시 실행할 때를 위해 (supabase/002_ship_name.sql, 004_simplify.sql 과 같음)
alter table products add column if not exists ship_name text;
drop view if exists product_reserved;
alter table products drop column if exists stock_boxes;
alter table products drop column if exists sale_start;

-- ---------- 주문 ----------
-- 배송 상태: 접수 → 발송중 → 발송완료 (취소는 별도)
-- 입금 여부는 상태와 따로: paid_at (null = 미입금, 값 있음 = 입금확인). 입금 전에 발송해도 됨
create table if not exists orders (
  id            bigint generated always as identity (start with 1001) primary key,
  buyer_name    text not null,
  buyer_phone   text not null,             -- 숫자만 저장 (01012345678)
  payer_name    text,
  referrer_name text,
  total_price   integer not null default 0,
  status        text not null default '접수'
                constraint orders_status_check check (status in ('접수','발송중','발송완료','배송완료','취소')),
  paid_at       timestamptz,
  shipped_at    timestamptz,
  delivered_at  timestamptz,               -- 발송완료 시각
  arrived_at    timestamptz,               -- 배송완료(롯데택배 배달완료) 시각
  created_at    timestamptz not null default now()
);
-- 개인정보 파기 시각 (파기된 주문은 이름·연락처·주소가 '(파기)'로 덮어써짐. 맨 아래 purge_personal_data 참고)
-- lookup_orders 가 이 컬럼을 쓰므로 함수보다 먼저 추가
alter table orders add column if not exists purged_at timestamptz;
create index if not exists orders_phone_idx on orders (buyer_phone);
create index if not exists orders_status_idx on orders (status);

-- ---------- 배송지 (주문 1 : 배송지 N) ----------
create table if not exists shipments (
  id              bigint generated always as identity primary key,
  order_id        bigint not null references orders(id) on delete cascade,
  seq             integer not null,         -- 주문 안에서 1, 2, 3...
  recipient_name  text not null,
  recipient_phone text not null,
  zipcode         text,
  address1        text not null,            -- 도로명 주소
  address2        text,                     -- 상세주소
  memo            text,
  tracking_no     text,
  unique (order_id, seq)
);
-- 받는 분별 배송 조회 링크 /t/<track_token> + 카톡 안내 보낸 시각 (supabase/006_tracking_links.sql 과 같음)
-- place_order·lookup_orders 가 이 컬럼을 쓰므로 함수보다 먼저 추가. 기본값이 행마다 계산되어 기존 행도 채워짐
alter table shipments add column if not exists track_token text
  default replace(gen_random_uuid()::text, '-', '');
update shipments set track_token = replace(gen_random_uuid()::text, '-', '') where track_token is null;
alter table shipments alter column track_token set default replace(gen_random_uuid()::text, '-', '');
alter table shipments alter column track_token set not null;
create unique index if not exists shipments_track_token_key on shipments (track_token);
alter table shipments add column if not exists share_sent_at   timestamptz; -- 배송 안내 카톡 버튼 누른 시각
alter table orders    add column if not exists order_shared_at timestamptz; -- 주문 안내 카톡 버튼 누른 시각
-- 문자 보낸 시각 (supabase/007_sms.sql 과 같음. 중복 발송 방지, 건너뛴 경우에도 채움)
alter table orders    add column if not exists sms_order_sent_at timestamptz; -- 주문자 주문 안내
alter table orders    add column if not exists sms_ship_sent_at  timestamptz; -- 주문자 배송 안내
alter table shipments add column if not exists sms_order_sent_at timestamptz; -- 받는 분 주문 안내
alter table shipments add column if not exists sms_ship_sent_at  timestamptz; -- 받는 분 배송 안내

-- ---------- 배송지별 상품 (배송지 1 : 상품 N) ----------
create table if not exists shipment_items (
  id          bigint generated always as identity primary key,
  shipment_id bigint not null references shipments(id) on delete cascade,
  product_id  bigint not null references products(id),
  qty         integer not null check (qty > 0),
  unit_price  integer not null              -- 주문 시점 가격
);

-- =========================================================
-- 보안: 테이블은 로그인한 관리자만 직접 접근
-- 고객은 아래 함수(RPC)로만 주문/조회 가능
-- (Supabase > Authentication 에서 가족 계정만 만들고 회원가입은 끌 것)
-- =========================================================
alter table products       enable row level security;
alter table orders         enable row level security;
alter table shipments      enable row level security;
alter table shipment_items enable row level security;

drop policy if exists admin_all on products;
drop policy if exists admin_all on orders;
drop policy if exists admin_all on shipments;
drop policy if exists admin_all on shipment_items;
create policy admin_all on products       for all to authenticated using (true) with check (true);
create policy admin_all on orders         for all to authenticated using (true) with check (true);
create policy admin_all on shipments      for all to authenticated using (true) with check (true);
create policy admin_all on shipment_items for all to authenticated using (true) with check (true);
-- 주문 삭제: admin_all(for all)에 삭제가 포함되고, shipments·shipment_items 는 on delete cascade 로 같이 지워짐

-- ---------- 설정 (시즌 시작일 등). 로그인한 관리자만 읽기·쓰기 ----------
create table if not exists settings (
  key   text primary key,
  value text
);
alter table settings enable row level security;
drop policy if exists admin_all on settings;
create policy admin_all on settings for all to authenticated using (true) with check (true);
grant select, insert, update, delete on settings to authenticated;
revoke all on settings from anon;
-- 이번 시즌 시작일: 없을 때만 한국시간 오늘로 (관리자 화면의 "새 시즌 시작"으로 바꿈)
insert into settings (key, value)
values ('season_start', ((now() at time zone 'Asia/Seoul')::date)::text)
on conflict (key) do nothing;
-- 문자 설정 기본값 (없을 때만. 관리자 화면 상단 "문자"에서 바꿈)
insert into settings (key, value) values
  ('sms_enabled', 'false'),
  ('sms_order_buyer', 'true'),
  ('sms_order_recipient', 'true'),
  ('sms_ship_buyer', 'true'),
  ('sms_ship_recipient', 'true'),
  ('sms_farm_phones', '01066769923')
on conflict (key) do nothing;

-- ---------- 농장 번호인지 (settings.sms_farm_phones, 쉼표로 여러 개, 숫자만 비교) ----------
-- 농장 주문 = 주문자 전화번호가 농장 번호인 주문 (이름은 비교하지 않음)
create or replace function is_farm_phone(p text)
returns boolean
language sql stable security definer set search_path = public as $$
  select regexp_replace(coalesce(p, ''), '\D', '', 'g') <> ''
     and exists (
       select 1
       from settings s
       cross join lateral unnest(string_to_array(coalesce(s.value, ''), ',')) as f(v)
       where s.key = 'sms_farm_phones'
         and regexp_replace(f.v, '\D', '', 'g') = regexp_replace(p, '\D', '', 'g'));
$$;
revoke all on function is_farm_phone(text) from public, anon;
grant execute on function is_farm_phone(text) to authenticated;

-- ---------- 오늘(한국시간) 판매 중인지: 판매 체크 + 종료일 ----------
create or replace function is_on_sale(p products) returns boolean
language sql stable as $$
  select p.is_active
     and (p.sale_end is null or (now() at time zone 'Asia/Seoul')::date <= p.sale_end);
$$;

-- ---------- [고객] 주문서에 보여줄 상품 ----------
drop function if exists get_products();
create function get_products()
returns table (id bigint, name text, weight_kg numeric, price integer)
language sql stable security definer set search_path = public as $$
  select p.id, p.name, p.weight_kg, p.price
  from products p
  where is_on_sale(p)
  order by p.sort_order, p.id;
$$;

-- ---------- [고객] 추천인 자동완성 ----------
create or replace function get_referrer_names(q text)
returns setof text
language sql stable security definer set search_path = public as $$
  select distinct referrer_name from orders
  where referrer_name is not null and referrer_name <> ''
    and q is not null and length(q) >= 1
    and referrer_name ilike q || '%'
  order by 1 limit 8;
$$;

-- ---------- [고객] 주문 접수 ----------
-- 재고 제한 없음: 판매 중인 상품(is_on_sale)인지만 확인
--
-- payload 예시:
-- { "buyer_name":"홍길동", "buyer_phone":"010-1234-5678", "payer_name":"", "referrer_name":"김철수",
--   "shipments":[ { "recipient_name":"이민수", "recipient_phone":"010...", "zipcode":"12345",
--                   "address1":"서울 ...", "address2":"301호", "memo":"",
--                   "items":[ {"product_id":1, "qty":2} ] } ] }
create or replace function place_order(payload jsonb)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_order_id bigint;
  v_ship_id  bigint;
  v_token    text;
  v_ships    jsonb := '[]'::jsonb;
  v_total    integer := 0;
  v_seq      integer := 0;
  v_ship     jsonb;
  v_item     jsonb;
  v_prod     products;
  v_phone    text := regexp_replace(coalesce(payload->>'buyer_phone',''), '\D', '', 'g');
begin
  if coalesce(trim(payload->>'buyer_name'),'') = '' or length(v_phone) < 9 then
    raise exception '주문자 이름과 연락처를 확인해 주세요';
  end if;
  if jsonb_array_length(coalesce(payload->'shipments','[]'::jsonb)) = 0 then
    raise exception '받는 분을 한 명 이상 입력해 주세요';
  end if;

  -- 1) 주문에 들어있는 상품이 모두 판매 중인지 확인 (재고 제한 없음)
  if exists (
    select 1
    from jsonb_array_elements(payload->'shipments') s
    cross join lateral jsonb_array_elements(s->'items') i
    left join products p on p.id = (i->>'product_id')::bigint
    where coalesce((i->>'qty')::int, 0) > 0
      and (p.id is null or not is_on_sale(p))
  ) then
    raise exception '판매하지 않는 상품이 포함되어 있어요';
  end if;

  -- 2) 주문 저장
  insert into orders (buyer_name, buyer_phone, payer_name, referrer_name)
  values (trim(payload->>'buyer_name'), v_phone,
          nullif(trim(coalesce(payload->>'payer_name','')), ''),
          nullif(trim(coalesce(payload->>'referrer_name','')), ''))
  returning id into v_order_id;

  for v_ship in select * from jsonb_array_elements(payload->'shipments') loop
    if coalesce(trim(v_ship->>'recipient_name'),'') = '' or coalesce(trim(v_ship->>'address1'),'') = '' then
      raise exception '받는 분 이름과 주소를 확인해 주세요';
    end if;
    v_seq := v_seq + 1;
    insert into shipments (order_id, seq, recipient_name, recipient_phone, zipcode, address1, address2, memo)
    values (v_order_id, v_seq, trim(v_ship->>'recipient_name'),
            regexp_replace(coalesce(v_ship->>'recipient_phone',''), '\D', '', 'g'),
            v_ship->>'zipcode', trim(v_ship->>'address1'),
            nullif(trim(coalesce(v_ship->>'address2','')), ''),
            nullif(trim(coalesce(v_ship->>'memo','')), ''))
    returning id, track_token into v_ship_id, v_token;

    for v_item in select * from jsonb_array_elements(v_ship->'items') loop
      if coalesce((v_item->>'qty')::int, 0) > 0 then
        select * into v_prod from products where id = (v_item->>'product_id')::bigint;
        insert into shipment_items (shipment_id, product_id, qty, unit_price)
        values (v_ship_id, v_prod.id, (v_item->>'qty')::int, v_prod.price);
        v_total := v_total + v_prod.price * (v_item->>'qty')::int;
      end if;
    end loop;

    if not exists (select 1 from shipment_items where shipment_id = v_ship_id) then
      raise exception '받는 분 %에게 보낼 상품을 선택해 주세요', v_seq;
    end if;

    v_ships := v_ships || jsonb_build_array(jsonb_build_object(
      'seq', v_seq,
      'recipient_name', trim(v_ship->>'recipient_name'),
      'track_token', v_token,
      'items', (select jsonb_agg(jsonb_build_object('name', p.name, 'weight_kg', p.weight_kg, 'ship_name', p.ship_name, 'qty', si.qty) order by si.id)
                from shipment_items si join products p on p.id = si.product_id
                where si.shipment_id = v_ship_id)));
  end loop;

  update orders set total_price = v_total where id = v_order_id;
  -- shipments: [{ seq, recipient_name, track_token, items:[{name, weight_kg, ship_name, qty}] }]
  -- farm_order: 주문자가 농장 번호면 true (주문 완료 화면의 카톡 문구를 농장 버전으로)
  return jsonb_build_object('order_id', v_order_id, 'total_price', v_total, 'shipments', v_ships,
                            'farm_order', is_farm_phone(v_phone));
end;
$$;

-- ---------- [고객] 주문 조회 (주문자 이름 + 연락처) ----------
create or replace function lookup_orders(p_name text, p_phone text)
returns jsonb
language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(o_json order by created_at desc), '[]'::jsonb)
  from (
    select o.created_at,
           jsonb_build_object(
             'id', o.id, 'status', o.status, 'total_price', o.total_price,
             'created_at', o.created_at,
             'farm_order', is_farm_phone(o.buyer_phone),
             'shipments', (
               select jsonb_agg(jsonb_build_object(
                        'seq', s.seq, 'recipient_name', s.recipient_name,
                        'address1', s.address1, 'tracking_no', s.tracking_no,
                        'track_token', s.track_token,
                        'items', (select jsonb_agg(jsonb_build_object(
                                    'name', p.name, 'weight_kg', p.weight_kg, 'ship_name', p.ship_name, 'qty', si.qty))
                                  from shipment_items si join products p on p.id = si.product_id
                                  where si.shipment_id = s.id)
                      ) order by s.seq)
               from shipments s where s.order_id = o.id)
           ) as o_json
    from orders o
    where o.buyer_name = trim(p_name)
      and o.buyer_phone = regexp_replace(coalesce(p_phone,''), '\D', '', 'g')
      and length(regexp_replace(coalesce(p_phone,''), '\D', '', 'g')) >= 9
      and o.purged_at is null   -- 개인정보가 파기된 주문은 조회에서 제외
  ) t;
$$;

-- ---------- 이름 가리기: 홍길동 → 홍*동, 남궁민수 → 남**수, 이민 → 이* ----------
create or replace function mask_name(p text)
returns text
language sql immutable set search_path = public as $$
  select case
    when n is null or n = '' then null
    when char_length(n) = 1 then n
    when char_length(n) = 2 then left(n, 1) || '*'
    else left(n, 1) || repeat('*', char_length(n) - 2) || right(n, 1)
  end
  from (select trim(p) as n) t;
$$;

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
revoke all on function get_tracking(text) from public;

-- 관리자(로그인) 권한. 새 프로젝트는 테이블이 자동 공개되지 않을 수 있어서 명시
grant usage on schema public to anon, authenticated;
grant select, insert, update, delete on products, orders, shipments, shipment_items to authenticated;
revoke all on products, orders, shipments, shipment_items from anon;

grant execute on function get_products()              to anon, authenticated;
grant execute on function get_referrer_names(text)    to anon, authenticated;
grant execute on function place_order(jsonb)          to anon, authenticated;
grant execute on function lookup_orders(text, text)   to anon, authenticated;
grant execute on function get_tracking(text)          to anon, authenticated;

-- =========================================================
-- 카톡 새 주문 알림 + 주문 합치기 (supabase/005_kakao_merge.sql 과 같은 내용)
-- =========================================================
-- ---------- 1) 카카오 토큰 (한 줄만). 서버(서비스 롤 키)만 접근 ----------
-- RLS를 켜고 정책을 만들지 않음 → 관리자·고객 모두 못 읽고, 서비스 롤 키(서버)만 읽기·쓰기
create table if not exists kakao_tokens (
  id                 int primary key default 1 check (id = 1),
  access_token       text,
  refresh_token      text,
  access_expires_at  timestamptz,
  refresh_expires_at timestamptz,
  updated_at         timestamptz
);
alter table kakao_tokens enable row level security;
revoke all on kakao_tokens from anon, authenticated;

-- ---------- 2) 새 주문 알림 보낸 시각 (중복 알림 방지) ----------
alter table orders add column if not exists notified_at timestamptz;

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

revoke all on function merge_orders(bigint[]) from public, anon;
grant execute on function merge_orders(bigint[]) to authenticated;

-- =========================================================
-- 문자 기록 (supabase/007_sms.sql 과 같은 내용). 관리자는 읽기만, 쓰기는 서버(서비스 롤 키)만
-- 전화번호는 가려서(010-****-5678)만 저장
-- =========================================================
create table if not exists sms_logs (
  id           bigint generated always as identity primary key,
  created_at   timestamptz not null default now(),
  order_id     bigint references orders(id) on delete set null,
  shipment_id  bigint references shipments(id) on delete set null,
  kind         text not null
               constraint sms_logs_kind_check check (kind in ('order_buyer','order_recipient','ship_buyer','ship_recipient','test')),
  to_masked    text,
  status       text not null
               constraint sms_logs_status_check check (status in ('sent','failed','skipped')),
  message_type text,   -- SMS / LMS
  error        text    -- 실패 이유 또는 건너뛴 이유
);
create index if not exists sms_logs_order_idx on sms_logs (order_id);
alter table sms_logs enable row level security;
drop policy if exists admin_read on sms_logs;
create policy admin_read on sms_logs for select to authenticated using (true);
revoke all on sms_logs from anon, authenticated;
grant select on sms_logs to authenticated;

-- ---------- 처음 상품 (가격·판매 종료일은 관리자 화면에서 수정) ----------
insert into products (name, ship_name, weight_kg, price, is_active, sort_order)
select * from (values
  ('노지감귤', '밀감10k',  10, 0, true,  1),
  ('노지감귤', '밀감5k',   5,  0, true,  2),
  ('한라봉',   '한라봉3k', 3,  0, false, 3)
) v(name, ship_name, weight_kg, price, is_active, sort_order)
where not exists (select 1 from products);

-- =========================================================
-- 개인정보 자동 파기 (supabase/purge.sql 과 같은 내용)
-- 보관 기간이 지난 주문의 이름·연락처·주소만 '(파기)'로 덮어쓰고,
-- 주문번호·상태·날짜·금액·추천인·상품/수량/단가·송장번호는 집계용으로 남김. 행은 지우지 않음.
-- =========================================================
alter table orders add column if not exists purged_at timestamptz;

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

-- 실행 권한: 로그인한 관리자만 (고객/익명은 불가)
revoke all on function purge_personal_data(int) from public, anon;
grant execute on function purge_personal_data(int) to authenticated;

-- 파기된 주문은 상태 변경 금지
create or replace function block_purged_status_change() returns trigger
language plpgsql as $$
begin
  raise exception '개인정보가 파기된 주문(%)은 상태를 바꿀 수 없어요', old.id;
end;
$$;

drop trigger if exists orders_block_purged_status on orders;
create trigger orders_block_purged_status
  before update of status on orders
  for each row
  when (old.purged_at is not null and new.status is distinct from old.status)
  execute function block_purged_status_change();

-- 매일 한국시간 새벽 3시(UTC 18:00) 자동 실행
create extension if not exists pg_cron;
select cron.unschedule(jobid) from cron.job where jobname = 'purge-personal-data';
select cron.schedule('purge-personal-data', '0 18 * * *', $cron$select public.purge_personal_data(6);$cron$);

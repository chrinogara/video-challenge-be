-- vcbe_geo_fill (13/12/2026): coordinate delle sale delle designazioni calcolate dal DATABASE (pg_net → Photon)
-- e salvate in vcbe_geo_cache con la stessa chiave usata da vcbe-drive (exp_list e me).
-- Motivo: dal 09/11/2026 la funzione vcbe-drive non riusciva più a geocodificare (nessuna nuova riga in cache)
-- e le note spese usavano la sala abituale della squadra di casa: LIGD-071 a Chapelle-lez-Herlaimont
-- veniva calcolata verso la Beobank Arena di Thuillies (22,5 km invece di 7,8).
-- Migration: vcbe_geo_fill_20261213. pg_cron job «vcbe-geo-fill» ogni 10 minuti.

create table if not exists public.vcbe_geo_pending (
  q text primary key,
  req_id bigint,
  tries int not null default 0,
  last_try timestamptz not null default now()
);
alter table public.vcbe_geo_pending enable row level security;

-- Stesse query di vcbe-drive: splitVenue + cleanAddr + ", Belgium"
create or replace function public.vcbe_venue_geo_queries(p_venue text)
returns setof text language plpgsql immutable as $$
declare parts text[]; city text; nm text; addr text;
begin
  parts := array(select trim(x) from unnest(string_to_array(coalesce(p_venue, ''), ',')) with ordinality as t(x, i) where trim(x) <> '' order by i);
  if coalesce(array_length(parts, 1), 0) = 0 then return; end if;
  city := parts[1]; nm := coalesce(parts[2], parts[1]);
  addr := array_to_string(parts[3:array_length(parts, 1)], ', ');
  addr := trim(regexp_replace(regexp_replace(regexp_replace(coalesce(addr, ''), '\([^)]*\)', ' ', 'g'), '\s+,', ',', 'g'), '\s+', ' ', 'g'));
  if addr <> '' then return next trim(regexp_replace(addr || ', Belgium', '\s+', ' ', 'g')); end if;
  if nm <> '' and city <> '' then return next trim(regexp_replace(nm || ', ' || city || ', Belgium', '\s+', ' ', 'g')); end if;
  if city <> '' then return next trim(regexp_replace(city || ', Belgium', '\s+', ' ', 'g')); end if;
end $$;

create or replace function public.vcbe_geo_fill(p_max int default 20)
returns jsonb language plpgsql security definer set search_path = public, net as $$
declare r record; f jsonb; got int := 0; sent int := 0; rid bigint;
begin
  -- 1) raccoglie le risposte arrivate
  for r in select p.q, p.req_id, h.status_code, h.content from public.vcbe_geo_pending p join net._http_response h on h.id = p.req_id loop
    f := null;
    if r.status_code = 200 and left(coalesce(r.content, ''), 1) = '{' then
      select x into f from jsonb_array_elements(coalesce(r.content::jsonb -> 'features', '[]'::jsonb)) x
        where upper(coalesce(x -> 'properties' ->> 'countrycode', '')) = 'BE' limit 1;
    end if;
    if f is not null then
      insert into public.vcbe_geo_cache (q, lat, lng, label)
      values (r.q, (f -> 'geometry' -> 'coordinates' ->> 1)::float8, (f -> 'geometry' -> 'coordinates' ->> 0)::float8,
              concat_ws(', ', f -> 'properties' ->> 'name', nullif(concat_ws(' ', f -> 'properties' ->> 'postcode', f -> 'properties' ->> 'city'), '')))
      on conflict (q) do nothing;
      delete from public.vcbe_geo_pending where q = r.q; got := got + 1;
    else
      update public.vcbe_geo_pending set req_id = null where q = r.q;
    end if;
  end loop;
  update public.vcbe_geo_pending set req_id = null where req_id is not null and last_try < now() - interval '15 minutes';
  -- 2) chiede le coordinate mancanti (gare degli ultimi 60 giorni e future)
  for r in
    select distinct q.q from public.vcbe_assignments a cross join lateral public.vcbe_venue_geo_queries(a.venue) as q(q)
    where a.match_date >= current_date - 60
      and not exists (select 1 from public.vcbe_geo_cache c where c.q = q.q)
      and not exists (select 1 from public.vcbe_geo_pending p where p.q = q.q and (p.req_id is not null or p.tries >= 5 or p.last_try > now() - interval '6 hours'))
    limit greatest(1, least(p_max, 50))
  loop
    rid := net.http_get('https://photon.komoot.io/api/', jsonb_build_object('q', r.q, 'limit', '3', 'lat', '50.6', 'lon', '4.5'));
    insert into public.vcbe_geo_pending (q, req_id, tries, last_try) values (r.q, rid, 1, now())
      on conflict (q) do update set req_id = excluded.req_id, tries = public.vcbe_geo_pending.tries + 1, last_try = now();
    sent := sent + 1;
  end loop;
  return jsonb_build_object('cached', got, 'requested', sent);
end $$;

revoke execute on function public.vcbe_geo_fill(int) from public, anon, authenticated;

select cron.schedule('vcbe-geo-fill', '*/10 * * * *', $$select public.vcbe_geo_fill(20)$$);

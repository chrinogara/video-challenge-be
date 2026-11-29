-- Note spese di Drive (29/11/2026, richiesta utente). Applicata con la migration vcbe_drive_expenses_20261129.
create table if not exists public.vcbe_drive_expenses (
  referee_id uuid not null references public.vcbe_referees(id) on delete cascade,
  match_code text not null,
  match_date date not null,
  manual boolean not null default false,   -- true = gara prima di exp_auto_from, importi inseriti dall'arbitro
  departure text,
  km numeric,                              -- km totali andata e ritorno
  km_amount numeric,
  per_diem numeric,
  rate numeric,                            -- tariffa usata per il calcolo automatico
  home_label text,                         -- indirizzo di casa usato per il calcolo (se cambia si ricalcola)
  paid boolean not null default false,
  paid_at timestamptz,
  updated_at timestamptz not null default now(),
  primary key (referee_id, match_code, match_date)
);
alter table public.vcbe_drive_expenses enable row level security;  -- nessuna policy: solo vcbe-drive (service role)
alter table public.vcbe_drive_settings add column if not exists exp_rate numeric not null default 0.47;
alter table public.vcbe_drive_settings add column if not exists exp_per_diem numeric not null default 96;
alter table public.vcbe_drive_settings add column if not exists exp_auto_from date not null default '2026-11-29';

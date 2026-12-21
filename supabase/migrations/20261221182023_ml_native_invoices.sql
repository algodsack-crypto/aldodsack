create table ml_private.invoice_attempts (
  org uuid not null,
  account uuid not null,
  group_key text not null,
  order_ids jsonb not null,
  status text not null check (status in ('started','confirmed','review','rejected')),
  invoice_id text,
  error_code text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (org,account,group_key),
  foreign key (org,account) references ml_private.accounts(org,account) on delete cascade
);
alter table ml_private.invoice_attempts enable row level security;
revoke all on ml_private.invoice_attempts from public,anon,authenticated;

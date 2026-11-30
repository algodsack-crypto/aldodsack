alter table shopee_private.accounts add column refresh_lock_at timestamptz;
grant usage on schema shopee_private to service_role;
alter table shopee_private.provider_cursors add column scan_id text;
update shopee_private.provider_cursors set scan_id=gen_random_uuid()::text where scan_id is null;
alter table shopee_private.provider_cursors alter column scan_id set not null;

alter table shopee_private.listing_idempotency drop constraint listing_idempotency_status_check;
update shopee_private.listing_idempotency set status='pending' where status='reserved';
alter table shopee_private.listing_idempotency add constraint listing_idempotency_status_check
  check(status in('pending','unknown','confirmed'));
create or replace function shopee_private.reserve_listing(org_id uuid,account_id uuid,key text,hash text)
returns text language plpgsql set search_path='' as $$declare row shopee_private.listing_idempotency;begin
 insert into shopee_private.listing_idempotency(org,account,idempotency_key,payload_hash,status)
 values(org_id,account_id,key,hash,'pending') on conflict do nothing;
 select * into strict row from shopee_private.listing_idempotency where org=org_id and account=account_id and idempotency_key=key for update;
 if row.payload_hash<>hash then raise exception 'idempotency_conflict' using errcode='22023';end if;
 return row.external_id;end$$;
create function shopee_private.mark_listing_unknown(org_id uuid,account_id uuid,key text) returns void
language sql set search_path='' as $$update shopee_private.listing_idempotency set status='unknown',updated_at=clock_timestamp()
 where org=$1 and account=$2 and idempotency_key=$3 and status='pending'$$;

create function shopee_private.claim_refresh(org_id uuid,account_id uuid,lock_id uuid) returns boolean
language plpgsql set search_path='' as $$begin
 update shopee_private.accounts set refresh_lock=lock_id,refresh_lock_at=clock_timestamp()
 where org=org_id and account=account_id and(refresh_lock is null or refresh_lock_at<clock_timestamp()-interval '2 minutes');
 return found;end$$;
create function shopee_private.complete_refresh(org_id uuid,account_id uuid,lock_id uuid,new_cipher text,new_expiry timestamptz)
returns boolean language plpgsql set search_path='' as $$begin
 update shopee_private.accounts set cipher=new_cipher,expires_at=new_expiry,refresh_lock=null,refresh_lock_at=null
 where org=org_id and account=account_id and refresh_lock=lock_id;return found;end$$;
create function shopee_private.release_refresh(org_id uuid,account_id uuid,lock_id uuid) returns void
language sql set search_path='' as $$update shopee_private.accounts set refresh_lock=null,refresh_lock_at=null
 where org=$1 and account=$2 and refresh_lock=$3$$;

revoke all on function shopee_private.mark_listing_unknown(uuid,uuid,text),
 shopee_private.claim_refresh(uuid,uuid,uuid),shopee_private.complete_refresh(uuid,uuid,uuid,text,timestamptz),
 shopee_private.release_refresh(uuid,uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function shopee_private.mark_listing_unknown(uuid,uuid,text),
 shopee_private.claim_refresh(uuid,uuid,uuid),shopee_private.complete_refresh(uuid,uuid,uuid,text,timestamptz),
 shopee_private.release_refresh(uuid,uuid,uuid) to service_role;

grant delete on public.listing_mappings to authenticated;
create policy organization_unlink on public.listing_mappings for delete to authenticated
  using (organization_id in (
    select m.organization_id from public.organization_members m where m.role in ('owner', 'member')
  ));

-- Enforce new writes while retaining historical adjustment records.
alter table public.inventory_adjustments
  add constraint inventory_adjustments_reason_has_text check (reason ~ '[^[:space:]]') not valid;

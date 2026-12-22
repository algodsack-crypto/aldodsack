-- Distinguish Mercado Livre Full from shipments that require seller dispatch.
alter table ml_private.fiscal_agenda add column logistic_type text;
alter table ml_private.fiscal_snapshot_agenda add column logistic_type text;

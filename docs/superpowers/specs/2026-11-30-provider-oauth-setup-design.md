# Provider OAuth setup design

## Intent

Make the required two-step setup unmistakable for Mercado Livre, Shopee, and Mercado Pago: first save the application credentials securely, then add and authorize each seller account.

## Root cause

Production logs show account creation and OAuth status checks, but no call to `configure_provider_credentials`; the database contains no provider configuration. The provider selector currently appears below the credential form, so changing the channel while scrolled to the account section updates a form outside the visible area. Shopee also conflates saved credentials with official approval.

## Design

- Put one provider selector before both setup steps.
- Step 1 always shows the provider-specific credential names and the exact callback URL.
- Step 2 creates a named account and is disabled until credentials are saved; Shopee additionally explains that official Open Platform approval is required before authorization.
- Account cards distinguish missing credentials, pending Shopee approval, and temporary provider errors.
- Secrets remain write-only and stored in Supabase Vault. The desktop app never reads saved secret values.
- Keep the existing OAuth endpoints and authorization model.

## Provider requirements

- Mercado Livre: application ID/client ID and client secret, followed by seller authorization.
- Shopee: Partner ID and Partner Key from an approved Open Platform application, followed by shop authorization.
- Mercado Pago: Client ID and Client Secret, followed by account authorization.

## Validation

Add UI regression tests for provider-specific labels, step ordering, disabled states, approval guidance, and secret clearing. Run the full frontend, Edge Function, TypeScript, production build, and Windows release checks.

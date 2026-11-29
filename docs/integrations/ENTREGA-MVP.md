# Entrega MVP — Gerenciador E-commerce

## Funciona nesta base

- cadastro de produtos, SKUs e depósitos;
- estoque central transacional, histórico, idempotência e isolamento por empresa;
- pedidos com baixa e devolução de estoque;
- vínculo do mesmo SKU interno a anúncios do Mercado Livre e da Shopee;
- painel operacional por organização, alertas configuráveis de estoque mínimo e anúncios sem vínculo;
- pesquisa de anúncios, preço/status auditáveis e confirmação somente após releitura do canal;
- filtros de pedidos, itens e exportação CSV segura para Excel;
- criação da primeira loja/depósito e importação CSV com limite de 5.000 linhas e resultado por linha;
- OAuth, notificações, importação de anúncios/pedidos e sincronização de estoque do Mercado Livre;
- instalador NSIS do Windows e atualização no lugar, com aviso dentro do aplicativo;
- publicação automática em `main`: migrações/função no Supabase, release no GitHub, instalador privado no Storage e ativação da nova versão.

## Bloqueado até receber credenciais externas

- chamadas reais da Shopee: exigem aplicativo brasileiro aprovado, Partner ID/Key e contratos oficiais confirmados;
- escritas reais no Mercado Livre: o código de preço/status está pronto, mas a capacidade `listing_write_enabled` permanece desativada até App ID/secret, redirect HTTPS e teste controlado com anúncio MLB;
- release de produção: exige as chaves descritas abaixo.

## Segredos do repositório GitHub

- `SUPABASE_ACCESS_TOKEN`, `SUPABASE_DB_PASSWORD` e `SUPABASE_SERVICE_ROLE_KEY`;
- `TAURI_SIGNING_PRIVATE_KEY`, `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` e `TAURI_UPDATER_PUBLIC_KEY`.
- `VITE_SUPABASE_PUBLISHABLE_KEY`, a chave publicável `sb_publishable_` do projeto E-commerce.

A chave privada do Tauri e a `service_role` nunca entram no aplicativo. A versão deve ser aumentada em `src-tauri/tauri.conf.json` e `src-tauri/Cargo.toml` a cada publicação. Após o merge em `main`, o workflow publica a versão e os aplicativos instalados exibem o botão **Instalar atualização**.

## Limites desta entrega

- Shopee real permanece bloqueada até contrato oficial e credenciais; anúncios podem ser vinculados sem fingir chamadas externas;
- valores financeiros de pedidos não são exibidos porque o modelo atual persiste itens/quantidades e situação, não totais financeiros;
- o primeiro instalador assinado só existe depois que os segredos de release forem cadastrados e uma versão for publicada.

## Fora deste MVP

- edição completa e em massa de títulos, imagens e atributos de anúncios;
- motor automático de preços e promoções;
- relatórios financeiros/fiscais avançados;
- Mercado Pago além da leitura necessária à conciliação futura;
- múltiplos transportadores, emissão fiscal e ERP completo.

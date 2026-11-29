# Gerenciador E-commerce — desenho aprovado

## Objetivo

Aplicativo Windows em português brasileiro, feito com Tauri 2, React, TypeScript e Rust, com estoque central como fonte de verdade para anúncios vinculados do Mercado Livre e da Shopee. GitHub: `algodsack-crypto/aldodsack`; Supabase: `hjtdappsrhbxgjzeexdd` (AlgoD). O projeto Sorax fica fora do escopo.

## Abordagem

Entre um aplicativo que sincroniza diretamente com os marketplaces e um aplicativo ligado a serviços de sincronização, escolhemos a segunda abordagem. O cliente Tauri usa Supabase Auth e funções autorizadas; tokens OAuth, webhooks e trabalhos de sincronização ficam no servidor. Isso permite sincronizar mesmo quando o aplicativo está fechado.

## Modelo de estoque

- Um SKU interno por variação vendável. Uma variação pode apontar para vários anúncios/variações em cada canal, cada qual com ID, preço e estado próprios.
- Saldo físico, reservas e saldo vendável são distintos. A quantidade publicada deriva do saldo vendável, com limites por canal quando configurados.
- Todo ajuste e evento de pedido gera movimento auditável. A operação transacional impede saldo negativo e processamentos duplicados.
- Cancelamento antes da expedição libera reserva ou repõe baixa conforme o estado. Devolução só volta ao saldo vendável após confirmação da mercadoria recebida e apta à venda.
- Webhooks aceleram mudanças; reconciliação periódica corrige eventos perdidos. Conflitos são registrados e expostos para decisão humana.

## Entregas

1. Base funcional: login, organização, permissões, produtos, variações, depósitos, saldo/movimentos/reservas, telas e testes.
2. Mercado Livre e Shopee: autorização oficial, importação, mapeamento, pedidos, sincronização de saldo, filas e reconciliação. Disponibilidade depende de credenciais e acesso às APIs.
3. Preços, anúncios, Mercado Pago quando necessário, relatórios, importações, operações em lote e módulos administrativos.
4. Instalador Windows e atualização Tauri assinada. CI produz versão, distribui artefatos via canal autorizado, atualiza política de versão no Supabase após publicação bem-sucedida. O cliente oferece atualização opcional ou exige a mínima compatível.

## Segurança e limites

RLS em tabelas expostas, isolamento por organização e operações privilegiadas no servidor. Segredos nunca entram no executável ou repositório. API e OAuth serão implementados conforme documentação oficial vigente e as permissões obtidas. Repositório privado exige canal de distribuição autorizado para atualizações; um token GitHub embutido no executável é proibido. Antes de ativar atualizações automáticas, definir e testar distribuição privada ou autorizar distribuição pública de binários assinados.

## Fora da primeira entrega

Operações de anúncio, preço e pagamento avançadas; sincronização de marketplaces sem credenciais aprovadas; promessa de tempo real absoluto. Essas capacidades têm entregas separadas acima.

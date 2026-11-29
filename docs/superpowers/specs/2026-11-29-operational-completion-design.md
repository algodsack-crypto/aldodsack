# Gerenciador E-commerce — conclusão operacional

## Intenção

Concluir o produto operacional para uma pequena ou média operação brasileira vender no Mercado Livre e na Shopee com estoque central como fonte de verdade. O operador deve enxergar riscos, agir sobre pedidos, controlar anúncios e preços e extrair dados sem depender do painel do banco.

## Escopo escolhido

A abordagem escolhida é **operacional completa**. Ela entrega o trabalho diário do e-commerce sem transformar o aplicativo em ERP fiscal/contábil. A alternativa marketplace-first deixaria lacunas operacionais; a alternativa ERP amplo atrasaria estoque, pedidos e anúncios, que são o valor principal.

## Entregas

- Dashboard por organização com estoque total, SKUs sem saldo, pedidos abertos, anúncios sem vínculo, alertas e atividade recente.
- Central de anúncios com busca, filtros, estado, preço atual, preço desejado, divergência e solicitação auditável de alteração.
- Pedidos com busca, filtros, itens, valores, situação, revisão e exportação CSV.
- Alertas configuráveis de estoque mínimo e visão de reposição.
- Importação CSV de produtos/SKUs e exportação de estoque, anúncios e pedidos.
- Onboarding da primeira organização para usuário autenticado.
- Português brasileiro, RLS, idempotência, auditoria e operações em lote limitadas.

## Regras

- Estoque central continua autoritativo; nenhuma tela altera saldo sem a RPC transacional existente.
- Alterações de anúncio/preço viram comandos auditáveis e enfileirados. Escrita externa só ocorre se a conta possuir capacidade habilitada.
- Preço deve ser não negativo, ter duas casas e preservar o preço atual até confirmação do marketplace.
- CSV usa UTF-8, cabeçalho explícito, limite de 5.000 linhas e relatório por linha; importação parcial nunca é silenciosa.
- Dashboard e relatórios respeitam organização e não usam `service_role` no cliente.
- Shopee permanece bloqueada para chamadas reais até contrato oficial aprovado.

## Fora do escopo

- Emissão fiscal, contabilidade, contas a pagar/receber e conciliação bancária completa.
- Transportadoras e compras de fornecedores como ERP.
- Prometer sincronização externa real sem credenciais e aprovação dos marketplaces.


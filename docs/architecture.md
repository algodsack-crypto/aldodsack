# Arquitetura da base

O executável Tauri carrega o frontend React. Supabase Auth fornece a sessão. As consultas e gravações usam o JWT do usuário e as políticas RLS filtram a organização e o papel. O administrador provisiona usuários, membros, produtos, depósitos e dados externos. O cadastro de SKU insere uma variação de um produto existente.

O ajuste da interface chama a RPC transacional `apply_inventory_command` com motivo e chave de idempotência. A função de borda opcional `inventory-command` verifica a identidade e encaminha o JWT à mesma RPC. Seu ambiente de servidor usa `SUPABASE_URL` e `SUPABASE_ANON_KEY`. O histórico de movimentos, as reservas e os saldos ficam no PostgreSQL.

O vínculo identifica organização, canal, conta, anúncio e variação externa. A visão `listing_stock` calcula a disponibilidade central do SKU vinculado. O processamento de pedidos usa `apply_order_event` com os itens internos e o depósito. A transação trata repetição, reserva, baixa e cancelamento. A devolução volta ao disponível após confirmação de recebimento em condição de venda.

## Próxima entrega dos conectores

1. Confirmar acesso de desenvolvedor, escopos e contas de teste nas documentações oficiais atuais do Mercado Livre e da Shopee. Definir armazenamento e rotação de tokens no servidor.
2. Implementar OAuth e importação paginada primeiro no Mercado Livre. Testar renovação, revogação, isolamento de contas e reimportação sem duplicatas.
3. Validar a origem dos webhooks e enfileirar eventos. Resolver os vínculos e depósitos antes de chamar a RPC de pedidos. Definir identidade de pedido por conta e testar colisões entre contas, repetição e entrega fora de ordem. Encaminhar itens sem vínculo para revisão.
4. Publicar disponibilidade com limites por canal, novas tentativas e reconciliação periódica. Validar em conta de teste que uma venda altera ambos os anúncios uma única vez.
5. Repetir a integração para a Shopee com a autorização de parceiro. Liberar por conta após conferir a reconciliação. Para interromper a publicação, pausar o consumidor da conta e preservar fila e movimentos para auditoria e retomada.

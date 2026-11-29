# Manual completo do Gerenciador E-commerce

## 1. O que o sistema faz

O Gerenciador E-commerce centraliza catálogo, estoque, pedidos, preços, anúncios, relatórios e integrações. O estoque interno é a referência principal. Um mesmo SKU pode ser ligado a vários anúncios: por exemplo, um anúncio do Mercado Livre e outro da Shopee. Quando uma venda confirmada reduz o estoque central, a fila envia a nova disponibilidade a todos os anúncios vinculados e confirma o resultado por leitura ou reconciliação.

O aplicativo não trabalha com alterações offline. Durante uma queda de internet você pode ver dados já carregados, mas deve aguardar a conexão para salvar ou sincronizar.

## 2. Primeiro acesso

1. Abra o aplicativo instalado no Windows.
2. Entre com o e-mail e a senha fornecidos pelo administrador.
3. Se esqueceu a senha, escolha **Recuperar senha**, abra o link recebido e cadastre a nova senha.
4. No topo, selecione a organização correta antes de operar.
5. Use **Sair** quando terminar, especialmente em computador compartilhado.

Nunca envie senha, código de recuperação, token, chave de API ou segredo pelo chat. O suporte não precisa dessas informações.

## 3. Perfis e permissões

- **Administrador:** acesso total da organização, usuários, integrações e configurações.
- **Gerente:** catálogo, estoque, vínculos, pedidos, preços, anúncios, relatórios e sincronização; administração limitada de usuários.
- **Operador:** trabalho operacional comum; não publica alterações comerciais em massa nem administra integrações.
- **Visualizador:** consulta, sem alterações.

Os botões podem desaparecer ou ficar desativados conforme a função. A autorização também é verificada no servidor. Ao trocar de organização, uma tela sem permissão é fechada e o aplicativo volta a uma rota segura.

## 4. Navegação e acessibilidade

A barra lateral agrupa **Visão geral**, **Operação**, **Canais** e **Administração**. Use **Pular para o conteúdo** com o teclado. O foco acompanha a troca de tela; formulários, alertas e diálogos possuem rótulos. No topo, escolha tema **Sistema**, **Claro** ou **Escuro** e canal de atualização **Estável** ou **Beta**.

## 5. Configuração inicial

Em **Configuração inicial**:

1. confirme organização, fuso horário e dados básicos;
2. crie depósitos e endereços de separação;
3. cadastre ou importe produtos/SKUs;
4. adicione contas de marketplace sem ativar escrita antes dos testes;
5. faça os vínculos e confira preços/estoque;
6. somente então habilite capacidades aprovadas no servidor.

O ambiente demonstrativo contém dados totalmente fictícios e contas desconectadas. Ele nunca deve ser aplicado à produção.

## 6. Catálogo

Em **Catálogo** você pode pesquisar por produto, SKU ou código de barras; criar/editar produto e variação; informar descrição, marca, categoria, fornecedor, custo, dimensões, peso, imagens e atributos; definir situação; duplicar e editar em lote; importar/exportar CSV/XLSX; e montar kits.

Regras importantes:

- SKU e EAN devem ser únicos na organização.
- Estoques mínimo, ponto de reposição e máximo devem estar nessa ordem.
- O kit usa os componentes como estoque real. A disponibilidade do kit é o menor número de kits completos possível.
- Um kit não pode conter a si mesmo direta ou indiretamente.
- Revise a prévia de importação antes de aplicar. Corrija linhas inválidas; não reutilize uma chave de importação para conteúdo diferente.

## 7. Estoque

Em **Estoque** consulte por SKU/depósito, saldo físico vendável, reservado, disponível, avariado, em recebimento e em trânsito. O disponível é o físico vendável menos o reservado.

### Ajuste manual

1. Escolha SKU e depósito.
2. Selecione entrada ou saída e informe quantidade positiva.
3. Escreva o motivo obrigatório.
4. Confirme e confira o movimento criado.

O sistema impede saldo negativo e registra usuário, horário, motivo e chave de repetição. Não edite saldos diretamente no banco.

### Recebimento, transferência e endereços

Use **Receber** para transformar quantidade em recebimento em saldo físico com custo/origem. Use **Transferir** para mover entre depósitos; o destino precisa ser diferente. Endereços de separação pertencem a um depósito e um SKU não pode ocupar dois endereços conflitantes no mesmo local.

### Reservas e devoluções

Um pedido válido reserva; a venda/expedição confirmada captura; o cancelamento antes da captura libera. Reembolso não devolve mercadoria ao estoque. A devolução precisa ser recebida, inspecionada e aceita como vendável para restaurar as unidades. Quantidades acima do vendido são recusadas.

## 8. Reposição e alertas

Em **Reposição** veja itens abaixo do mínimo/ponto de reposição e sugestões até o máximo. Alertas de estoque baixo ou zerado aparecem no painel/central. Antes de comprar, confira pedidos reservados, entradas e transferências em trânsito.

## 9. Vínculos de anúncios

Em **Vínculos** o SKU interno é associado a uma variação externa. Um mesmo SKU pode ter vários anúncios no mesmo canal e em canais diferentes.

- EAN exato e único tem prioridade; SKU exato e único pode ser automático.
- Semelhança de título/atributos é somente sugestão.
- Duplicidade, empate ou mudança gera conflito.
- Selecione o SKU correto para cada conflito; resoluções em lote aceitam escolhas diferentes.
- Desvincular não apaga o produto nem o anúncio externo.
- Acesse o histórico para saber quem vinculou/desvinculou e por quê.

Nunca confirme um vínculo apenas pelo título quando o SKU/EAN divergir.

## 10. Preços

Em **Preços** carregue as variações, informe preço central ou por canal, custo, taxas, frete, imposto, markup, margem, desconto e promoção. A prévia mostra preço mínimo e lucro estimado. Alterações em lote exigem prévia e confirmação; a aplicação revalida permissões/capacidades.

Valores são armazenados em centavos. Confira moeda, preço mínimo e quantidade afetada. Se uma conta permite editar anúncio mas não preço, o editor omite a mudança de preço; somente quem possui `price.write` pode publicá-la.

## 11. Anúncios

Em **Anúncios** filtre por canal/situação, compare dados, abra o editor e altere somente campos suportados pela capacidade da conta. Título, descrição, imagens, atributos, variações, preço e situação podem depender do provedor.

Uma alteração passa por rascunho/prévia/fila/processamento/confirmação. O sistema não considera sucesso até reler ou receber confirmação. Falhas aparecem na fila. Nenhum anúncio deve ser excluído ou alterado sem sua confirmação explícita.

## 12. Pedidos

Em **Pedidos** use filtros por canal, situação, data, cliente e SKU; abra detalhes para itens, valores, descontos, taxas, frete, impostos, pagamento, envio, cliente, notas e linha do tempo; e exporte CSV/XLSX.

Eventos repetidos são idempotentes. Um evento antigo ou inconsistente fica para revisão sem reescrever o pedido válido. Itens, preços e totais canônicos não podem mudar silenciosamente depois da criação. Pagamento parcial não captura todo o estoque.

### Cancelamento, reembolso e devolução

- Cancelamento antes da captura libera a reserva.
- Reembolso reduz receita, mas não restaura estoque.
- Devolução segue solicitada → autorizada → em trânsito → recebida → inspecionada → aceita/rejeitada.
- Apenas aceita restaura estoque, respeitando o SKU, depósito e quantidade originalmente vendidos, inclusive componentes de kits.

## 13. Integrações

Em **Integrações** adicione a conta e conclua a autorização no navegador. Credenciais ficam no servidor; o aplicativo mostra estado/capacidades, não segredos.

- **Mercado Livre:** conexão disponível somente após configurar a aplicação oficial no servidor. Faça teste controlado antes de ativar escrita.
- **Mercado Pago:** conexão separada. Depois de conectar, escolha a conta ML/Shopee correspondente aos pedidos. Vínculo ambíguo é recusado.
- **Shopee:** o adaptador está implementado, mas conexão e escritas permanecem indisponíveis até aprovação oficial, credenciais, escopos e validação controlada da loja. Isso é proposital; não tente contornar.

Se uma autorização falhar, não copie tokens. Peça ao administrador para verificar callback, escopos e segredos no ambiente correto.

## 14. Sincronização

Em **Sincronização** veja saúde por conta, jobs pendentes/processando/confirmados, tentativas, próxima repetição, dead letters e conflitos.

- **Repetir:** use para falha operacional corrigida.
- **Manter central:** publica novamente o saldo central.
- **Aceitar externo:** só quando você comprovar que o externo é mais novo/correto; a versão central é revalidada antes da decisão.
- Uma gravação antiga concluída tarde gera compensação para convergir ao valor atual.

O scheduler roda no Supabase mesmo com o aplicativo fechado. Se estiver parado, informe o erro sanitizado e o horário ao administrador; não altere filas no banco.

## 15. Painel, notificações e relatórios

O **Painel** reúne indicadores de vendas, pedidos, estoque e integrações por período/canal/moeda. Valores de moedas diferentes não são somados. O valor de estoque é custo em moeda-base e não conversão da moeda do filtro.

Em **Relatórios**, use período (início inclusivo/fim exclusivo), canal, produto, depósito e moeda. Vendas são reconhecidas uma vez quando o pedido fica integralmente capturado; reembolsos entram no período do evento; devoluções aceitas reduzem quantidade/custo. Exporte CSV/XLSX com colunas estáveis. A proteção contra fórmulas evita execução acidental ao abrir planilhas.

A central de notificações permite marcar como lida ou dispensar para o seu usuário. Alertas críticos devem ser investigados, não apenas dispensados.

## 16. Usuários e configurações

Em **Configurações**, altere seu perfil e, conforme a permissão, organização, fuso, membros e convites. Administradores gerenciam funções; gerentes só podem gerenciar Operador/Visualizador. Revogue acesso de pessoas desligadas e peça renovação de sessão após trocar funções.

## 17. Atualizações automáticas

O aplicativo verifica atualizações na abertura e ao trocar **Estável/Beta**.

- **Opcional:** escolha **Atualizar agora** ou **Lembrar depois**; o aviso volta automaticamente após 24 horas.
- **Obrigatória:** abaixo da versão mínima, o conteúdo fica bloqueado até atualizar.
- Ao instalar, acompanhe o progresso. O instalador substitui a versão atual e reinicia sem exigir desinstalação.
- Se a assinatura, arquitetura ou arquivo for inválido, a instalação é recusada.

Se falhar, preserve a mensagem e use o instalador assinado do mesmo canal sobre a versão existente. Não desinstale antes e não baixe executáveis enviados por terceiros.

## 18. Boas práticas diárias

1. Confira organização e integração antes de operar.
2. Resolva estoque baixo, pedidos em revisão, dead letters e conflitos.
3. Revise prévias e contagens antes de ações em lote.
4. Use motivos claros e nunca reutilize chave para outra operação.
5. Verifique a confirmação externa, não apenas o envio.
6. Exporte relatórios necessários e mantenha o aplicativo atualizado.
7. Nunca compartilhe credenciais ou faça correções diretas no banco.

## 19. Mensagens comuns

- **Sem permissão:** peça a função adequada; não use outra conta.
- **Saldo insuficiente:** confira disponível/reservado/avariado e pedidos.
- **Conflito de vínculo:** selecione o SKU correto para cada sugestão.
- **Escrita desativada:** a conta não possui capacidade aprovada.
- **Revisão necessária:** evento externo antigo/inconsistente foi preservado para análise.
- **Muitas solicitações:** o sistema repetirá no prazo do provedor.
- **Shopee aguardando aprovação:** o código está pronto, mas a integração ao vivo continua bloqueada até aprovação, credenciais e teste controlado.
- **Atualização obrigatória:** instale a versão assinada para continuar.

Para diagnóstico técnico, consulte o [guia de solução de problemas](../troubleshooting.md). Para segurança/incidentes, o administrador deve seguir o [guia de segurança](../security.md) e o [plano de backup/recuperação](../backup-recovery.md).

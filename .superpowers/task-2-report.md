# Task 2 — Persistência da Central de IA

A entrega inicial da branch `feat/chatgpt-ai` está no commit `2a58825`. A revisão usa a migration incremental `20261202000001_ai_source_permissions.sql`. Ela pode ser aplicada sobre a primeira migration com dados existentes.

## Contrato da persistência

As quatro tabelas usam RLS. A organização limita o histórico, e as permissões atuais das fontes determinam quem pode ler cada conversa. Novas conversas são privadas por padrão. O autor pode iniciar uma conversa compartilhada com um conjunto explícito de permissões que ele possua. O banco aplica essas permissões também à leitura de títulos, mensagens, propostas, execuções e entradas de IA da auditoria organizacional.

| Operação | Chamador | Garantia |
| --- | --- | --- |
| Criar, renomear e arquivar conversa, inserir mensagem de usuário | Usuário autenticado com direito de escrita | O autor vem da sessão. O cliente só pode escrever nas próprias conversas acessíveis, com origem de mensagem `user`. |
| `ai_append_assistant_message` | Adaptador com `service_role` | Registra a resposta do assistente e incorpora as permissões das fontes na mesma transação. |
| `ai_propose_action` | Adaptador com `service_role` | Valida o ator e a permissão da operação, incorpora as permissões adicionais das fontes e grava a prévia imutável. A chave de idempotência recupera uma proposta idêntica. |
| `ai_confirm_action` | Usuário autenticado | Exige ator original, autorização atual para o contexto, hash SHA-256 exato, prazo válido e reforço quando solicitado. |
| `ai_claim_action` | Executor com `service_role` | Revalida RBAC, contexto, prazo e digest da origem sob bloqueio. Apenas `running` autoriza o despacho e cria a execução. |
| `ai_finish_action` | Executor com `service_role` | Registra quantidade afetada e código controlado de erro. A repetição do mesmo resultado é idempotente. |

As permissões acumuladas da conversa só podem crescer. Dados pessoais tornam a conversa privada inclusive para leitores administrativos da mesma organização. Para `settings.profile`, o operador pode propor e executar a edição de `display_name` com `target_user_id` igual ao próprio ator. O banco rejeita alvo ausente, alvo diferente e campos adicionais.

Uma revogação antes do despacho retorna `denied`, grava `ai.denied` com `permission_revoked` e consome a confirmação. Uma nova tentativa encontra a proposta em estado terminal. Expiração e obsolescência também geram um evento próprio. Cada transição e seu evento de auditoria pertencem à mesma transação.

## Retenção e upgrade

Arquivar preserva o histórico. Uma exclusão física autorizada da conversa remove mensagens e propostas, e a remoção da proposta alcança sua execução. O cliente autenticado continua sem privilégio de exclusão. O log pertence à organização e é removido na exclusão do tenant. A leitura pela API dos eventos de IA depende da visibilidade da conversa de origem.

Conversas anteriores à revisão têm fontes desconhecidas e podem conter respostas cuja autoria o cliente conseguia forjar. A migration mantém os registros e bloqueia sua leitura pela API de usuário, inclusive para o autor. Confirmações legadas pendentes de despacho exigem uma nova prévia em conversa classificada.

## Verificação

- **TDD inicial.** Antes da primeira migration, as quatro asserções de existência das tabelas falharam. A entrega original passou nas 50 asserções então existentes.
- **TDD da revisão.** Antes da migration incremental, o pgTAP reproduziu exposição de títulos, prévias e auditoria, falsificação de autoria, bloqueio do perfil próprio e falha de cascata. O teste em processos separados reproduziu a exceção no despacho após revogação. Casos adicionais falharam com destino ambíguo de perfil e com fontes nulas antes do ajuste de validação.
- **Suíte padrão.** `npm run test:db` passou no PostgreSQL 17.12, com 28 suítes SQL. As duas suítes da Task 2 somam 82 asserções pgTAP. O harness também executou o cenário Vitest e os testes de concorrência e upgrade.
- **Concorrência real.** O harness agora chama `supabase/tests/ai-action-race.sh`. Duas sessões disputam confirmação e despacho, com o bloqueio observado pelo PostgreSQL. O teste exige exatamente uma execução e a sequência exata de eventos. Em outra proposta, sessões independentes removem a associação do ator, pedem o despacho e conferem o estado terminal, o evento persistido e a ausência de execução.
- **Upgrade com dados.** Um banco descartável recebeu primeiro uma conversa legada com mensagem de assistente e proposta confirmada. Após a migration incremental, o autor perdeu a leitura do histórico e da auditoria, o despacho retornou `denied` e os registros físicos foram preservados. A consulta ao catálogo também verificou as revogações de execução para `anon` após simular grants padrão amplos em funções novas.
- **Worker opcional.** Com `DENO_BIN` apontando para Deno 2.5.6, a execução do harness com checagem de tipos encontrou dois erros preexistentes `TS2769` em `supabase/functions/shopee-oauth/runtime.ts`, linhas 62 e 63. O mesmo cenário de integração passou em banco descartável com `--no-check`. A revisão deixa os arquivos do worker intactos.

## Responsabilidades de integração

O adaptador deve derivar o ator da sessão validada, declarar as permissões de **todas** as fontes, sinalizar dados exclusivos do ator com `owner_only`, mapear a ferramenta para a permissão real e sanitizar os dados. O banco não consegue inferir a origem de texto livre. O executor precisa recalcular o digest na fonte autoritativa e proteger o intervalo até a escrita com uma versão esperada ou um bloqueio. Para efeitos externos deve encaminhar a chave de idempotência, confirmar o resultado por leitura e reconciliar execuções interrompidas em `running`.

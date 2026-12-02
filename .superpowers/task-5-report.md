# Task 5 — Ferramentas operacionais de leitura

## Entrega

A Task 5 segue a especificação `docs/superpowers/specs/2026-12-02-chatgpt-ai-agent-design.md` e o plano `docs/superpowers/plans/2026-12-02-chatgpt-ai-agent.md`. A implementação começou no commit `5297700`, no worktree `chatgpt-ai`.

O catálogo oferece 22 ferramentas para catálogo, kits, estoque, depósitos, movimentações, reposição, pedidos, itens, atividade de clientes, pagamentos, envios, devoluções, anúncios, vínculos, preços, sincronização, relatórios e auditoria. O gateway usa projeções explícitas das tabelas e views existentes e as RPCs `report_sales`, `report_profitability` e `report_inventory`. Todas as operações do gateway usam HTTP GET com o JWT do usuário. A entrega inicial não exigiu migração, novas dependências ou novos privilégios.

O catálogo anunciado usa o papel e as permissões obtidas do banco para a organização ativa. O gateway revalida `ai.operate` e a permissão da fonte em cada chamada, inclui o escopo em toda consulta e verifica o escopo das linhas que o retornam. Uma consulta por identificador sem correspondência no escopo devolve o mesmo resultado para identificadores ausentes ou de outra organização. Os schemas rejeitam ferramentas desconhecidas, campos extras, filtros e períodos inválidos. Cada ferramenta devolve até 50 linhas e 24.000 bytes. O deslocamento vai até 5.000 e os períodos de relatório abrangem até 366 dias.

Os resultados contêm apenas os campos necessários à análise. A consulta não seleciona dados de contato de clientes, endereços, rastreio, referências de pagamento, detalhes de auditoria ou payloads de provedores. Os textos permitidos passam por remoção de material com padrão de credencial, mascaramento de dados de contato e documentos em formatos reconhecidos e truncamento Unicode.

## Integração com a Central de IA

A Central de IA só executa chamadas de uma resposta concluída, em um lote de até quatro leituras. Depois de revalidar as fontes, envia resultados tipados e marcados como não confiáveis em itens `function_call_output`, associados ao `call_id` correspondente. As duas requisições usam `store: false`. A síntese recebe as ferramentas desativadas, e o Rust rejeita uma tentativa de chamada nessa etapa. Texto de registros pode afetar a síntese, mas não pode disparar uma leitura adicional nem uma operação de escrita.

A síntese operacional concluída fica em memória na sessão que a solicitou e é substituída pela próxima síntese operacional. A atualização de histórico verifica novamente a autorização da fonte antes de manter o resultado local visível. O histórico sincronizado registra a pergunta e um aviso neutro de conclusão pela RPC de conversa da Task 4. Resultados, argumentos e síntese operacional ficam fora desse histórico e de prompts de turnos futuros. As respostas comuns continuam usando o fluxo de streaming e histórico da Task 4.

## TDD

- Os testes iniciais do gateway e da Central de IA reproduziram a ausência do catálogo, da execução e da continuidade antes da implementação.
- Os testes Rust falharam inicialmente porque o comando rejeitava o campo `tools`. As regressões seguintes reproduziram a aceitação de metadados forjados na saída e a presença de um segredo sintético no nome de uma chamada.
- As regressões do gateway reproduziram a resposta vazia bem-sucedida a um identificador fora do escopo, a exposição de telefone formatado, a ausência de busca exata por SKU e o corte de um caractere Unicode. O teste de interface reproduziu a permanência da síntese visível após revogação e atualização do histórico.
- Os cenários verdes exercitam o cliente Supabase real contra HTTP sintético, a Central de IA com o fluxo do modelo simulado, o SSE/Responses por servidor HTTP local e o gateway contra um PostgreSQL descartável com as permissões e RLS de produção. O cenário PostgreSQL executa as 22 ferramentas, testa duas organizações acessíveis ao mesmo ator, ausência de vínculo e revogação do acesso à auditoria.

## Verificação final

- `npm test` aprovou 93 testes Node e 187 testes Vitest. Os dois cenários Vitest que dependem de PostgreSQL foram executados e aprovados por `npm run test:db`.
- `npm run lint` e `npm run build` passaram. O Vite manteve o aviso de tamanho do chunk principal acima de 500 kB.
- `npm run test:db` aprovou as 30 suítes SQL, os dois cenários integrados e os testes de concorrência e atualização do banco.
- `cargo test --locked --offline -- --include-ignored` aprovou 57 testes, incluindo o cofre nativo no Linux com Secret Service isolado. Também passaram `cargo fmt --check`, Clippy com `-D warnings`, o build nativo Linux e a checagem cruzada `x86_64-pc-windows-gnu --all-targets`.
- `git diff --check` passou. A revisão do diff foi feita no próprio worktree, sem subagentes.

Os testes de Responses usaram um provedor HTTP local e credenciais sintéticas. A inferência com conta ChatGPT real e a execução nativa em Windows ficam fora da verificação desta task.


## Revisão dos oito achados

A revisão parte de `0b5fe3c` e mantém as 22 ferramentas da Task 5.

1. `src/features/ai/AiPage.tsx`, `useAiConversation.ts`, `toolCatalog.ts` e `toolGateway.ts` vinculam a autorização por turno aos seletores e atalhos da interface. A lista começa vazia, é copiada no envio e faz interseção com o RBAC antes de anunciar ou executar ferramentas. Retentativas locais mantêm a seleção original.
2. `toolGateway.ts` mascara CPF e WhatsApp com dígitos contínuos. A continuação sanitiza todos os argumentos das chamadas aceitas, omite os de chamadas rejeitadas e sanitiza texto de itens intermediários e linhas projetadas.
3. `toolGateway.ts` consulta a existência do pedido pai no escopo antes de paginar pedidos, itens, pagamentos, envios e devoluções. Um pedido próprio sem linhas na página tem sucesso vazio. Um pedido inexistente ou externo devolve `unavailable`.
4. `supabase/migrations/20261202180000_ai_read_sync_jobs.sql` expõe apenas a projeção de leitura da sincronização, com autorização e paginação no banco. O canal vem do job ou do evento correspondente da mesma organização. O inbox permanece privado.
5. `src-tauri/src/chatgpt_inference.rs` e `src/lib/chatgpt.ts` usam o array de saída concluído do Responses como ordem canônica. Chamada, reasoning e mensagem conservam suas posições e cada saída se vincula ao respectivo `call_id`.
6. `useAiConversation.ts` e `AiPage.tsx` retêm a síntese em memória após falha de persistência e disponibilizam **Salvar resposta**. A retentativa usa a RPC de histórico, inclusive com o modelo indisponível. A síntese continua vinculada às permissões do usuário e o histórico grava apenas o marcador neutro.
7. `toolGateway.ts` solicita a conversão dos valores financeiros para texto no PostgreSQL, antes da serialização JSON. O gateway e o Rust rejeitam números fora da faixa segura.
8. `tests/foundation/ai-tool-reads.test.jsx` e `ai-tool-fixtures.psql` exercitam as 22 ferramentas com dados distintos em duas organizações. O teste confere nomes, campos, tipos, valores, isolamento, permissões e inteiros acima de `Number.MAX_SAFE_INTEGER`.

As regressões foram executadas antes das correções. As rodadas vermelhas reproduziram a leitura sem fontes, a ausência de controles e de retentativa de persistência, o CPF e o WhatsApp expostos, o pedido próprio com resultado vazio tratado como indisponível, o inbound omitido, a perda da saída ordenada e a aceitação de números inseguros. O teste Rust adicional confirmou os campos exigidos pelo Responses ao reenviar itens de mensagem.


### Verificação da revisão

- Os testes focados passaram com 33 casos Vitest e 14 Rust.
- `npm test` aprovou 93 testes Node e 194 testes Vitest. `npm run test:db` aprovou 30 suítes SQL, os dois cenários Vitest que dependem de PostgreSQL, os testes de concorrência e a atualização do banco.
- `npm run lint`, o build do frontend, `cargo fmt --check`, os 59 testes Rust, Clippy com `-D warnings`, o build Linux e a checagem cruzada Windows GNU passaram. O Vite manteve o aviso de tamanho do chunk principal.
- A migração foi aplicada ao PostgreSQL descartável. O teste do Responses usou HTTP local e credenciais sintéticas. A execução em Windows foi verificada por compilação cruzada.

## Segunda revisão corretiva

Esta rodada parte de `253a9aa` e corrige os seis achados seguintes sem adicionar ferramentas nem avançar à Task 6.

1. Retentativas de inferência usam exclusivamente as fontes atualmente marcadas no composer. O estado pendente não armazena mais fontes. Uma síntese já concluída continua usando apenas `ai_append_message`, sem modelo, ferramenta ou nova cota.
2. A sanitização cobre `Contato por WhatsApp: (11) 987654321`, número local sem separador e as variantes já suportadas. O mesmo sanitizador continua aplicado aos argumentos e resultados enviados ao modelo.
3. Todo filtro de identificador exposto pelo catálogo valida primeiro o recurso proprietário no tenant: variação, kit, depósito, pedido, referência externa do pedido e referência externa do anúncio. A validação não depende de `offset`; recurso próprio com página vazia retorna `ok`, enquanto ausente ou externo retorna `unavailable`.
4. `read_sync` aceita `MP` no schema estrito e na RPC. A migração incremental `20261202183234_ai_read_sync_jobs_mercado_pago.sql` substitui a função já implantada sem reescrever a migração anterior e mantém RBAC, tenant, limites e grants estreitos.
5. O replay Rust preserva `phase` (`commentary` ou `final_answer`) em itens de mensagem, além da ordem original dos itens e dos metadados exigidos pelo Responses.
6. Retentativas concluídas ficam em memória por conversa e pergunta. Trocar de conversa, atualizar e voltar mantém **Salvar resposta**; o salvamento reutiliza a síntese pronta e remove o estado somente após persistência confirmada.

### TDD da segunda revisão

- As regressões de UI falharam primeiro porque o retry reusava a fonte anterior e porque `select/refresh` convertia uma síntese pronta em nova inferência.
- As regressões do gateway falharam primeiro com o WhatsApp formatado exposto, ausência de lookup proprietário em página avançada e rejeição de `MP`.
- O cenário PostgreSQL falhou primeiro com `read_sync({ channel: 'MP' })` retornando `invalid_arguments`.
- A regressão Rust falhou primeiro porque o replay removia `phase: commentary` do item de mensagem.
- Depois das correções, passaram 24 testes de `AiPage`, 13 testes do gateway, o teste de replay Rust e o cenário DB com IDs próprios/externos em todas as ferramentas que expõem esses filtros.

### Verificação final da segunda revisão

- `npm test`: 93 testes Node e 198 testes Vitest aprovados; os dois cenários PostgreSQL omitidos nessa execução passaram em `npm run test:db`.
- `npm run lint` e `npm run build`: aprovados. O Vite manteve apenas o aviso existente do chunk principal acima de 500 kB.
- `npm run test:db`: 30 suítes SQL, os dois cenários Vitest, concorrência e atualização aprovados com a nova migração aplicada a PostgreSQL descartável.
- `cargo fmt --check`, 59 testes Rust incluindo o cofre nativo em Secret Service isolado, Clippy com `-D warnings`, build Linux e `cargo check --target x86_64-pc-windows-gnu --all-targets`: aprovados.
- `git diff --check`: aprovado. A revisão final foi feita no próprio worktree porque o usuário proibiu subagentes.

## Validação final de SKU

`read_catalog.sku` agora valida a existência do SKU em `variations` dentro da organização antes da consulta ao catálogo. A regressão com `offset: 20` prova que SKU próprio com página vazia retorna `ok`, enquanto SKU inexistente ou pertencente a outro tenant retorna `unavailable`. O teste falhou antes da inclusão do owner mapping e passou depois; o mesmo comportamento foi comprovado no PostgreSQL descartável com RLS real.

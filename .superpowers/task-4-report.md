# Task 4 — Inferência ChatGPT e histórico sincronizado

Base `fbabfa1`, branch `feat/chatgpt-ai`. A implementação e a revisão ocorreram no worktree solicitado, em uma única sessão.

## Fluxo entregue

A Central de IA lista as conversas visíveis pela RLS da organização ativa. Permite criar, buscar, renomear e arquivar conversas, carregar a preferência de modelo salva nas Configurações e escolher um modelo para o turno. O visualizador consulta o histórico. O autor com permissão de operação pode continuar a conversa privada, inclusive em outro computador autorizado.

O comando `chatgpt_respond` valida a sessão do gerenciador e a permissão `ai:operate`. Sob o lock do cofre do usuário, reutiliza a renovação OAuth da Task 1 e verifica o modelo no catálogo atual do perfil ativo. O transporte usa o bearer dessa descoberta em `POST https://api.openai.com/v1/responses`, com `store: false`, `stream: true` e redirecionamentos desativados. A aplicação usa exclusivamente a cota do plano. [Contrato oficial](https://developers.openai.com/siwc/token-sharing-open-source/models-and-inference)

Cada requisição possui um canal IPC privado para texto incremental e DTOs de chamada de função. Os argumentos de ferramenta são dados inertes. A conclusão explícita do provedor autoriza o salvamento da resposta. EOF, falha ou cancelamento descartam o texto parcial. O identificador aleatório do turno permite interromper a espera da rede mesmo durante o logout. O transporte repete uma admissão HTTP 503 uma vez após 350 ms. A retomada manual reutiliza a pergunta salva e revalida a visibilidade da conversa e a última mensagem antes da inferência.

## Autoria, contexto e persistência

A Task 2 reserva o papel `assistant` ao adaptador confiável com `service_role`. A nova migração acrescenta `device_reply` a `ai_messages` para representar uma transcrição local privada, preservando a autoria de cliente `user`. A interface identifica essas linhas como **Resposta do dispositivo**. A resposta atestada pelo adaptador continua com seu papel original. O contexto operacional digitado e as transcrições locais entram no prompt como dados de usuário, separados das instruções fixas do Rust.

O histórico guarda perguntas e respostas concluídas. O filtro de formatos reconhecíveis de credenciais é compartilhado entre o frontend e o Rust. A proteção de conteúdo da Task 2 também se aplica no banco. O contexto operacional anexado ao turno, os argumentos de ferramentas, o resumo da conta e os tokens OAuth ficam fora das gravações do aplicativo. Como em qualquer campo de texto livre, o filtro por formato tem limites.

A RPC `ai_append_message` usa os privilégios do chamador e a RLS existente. O bloqueio da conversa e a comparação com a última mensagem lida ocorrem na mesma transação. Se outro PC avançar ou arquivar a conversa, a interface recarrega o histórico. O controle evita persistir duas conclusões para a mesma pergunta. Solicitações iniciadas simultaneamente em dois dispositivos do mesmo usuário ainda podem consumir duas inferências da cota.

A migração necessária é `20261202164056_ai_chat_append.sql`. A aplicação ocorreu em PostgreSQL descartável local. O histórico é relido na abertura, na seleção da conversa, ao recuperar o foco, após mutações e pelo botão **Atualizar histórico**.

## Evidência de TDD

- A primeira rodada Rust falhou pela ausência do protocolo, do cancelamento e da validação do modelo. Servidores HTTP locais verificaram o método, a rota, o bearer sintético, os eventos e os erros seguros. Testes adicionais reproduziram a ausência da repetição de 503, a classificação incorreta de uma conexão indisponível e a aceitação de uma conclusão vazia.
- Os seis cenários iniciais de interface falharam antes da implementação. As regressões posteriores reproduziram a perda da opção de retomar uma pergunta em outro PC, o vazamento de rascunho entre conversas, a reabertura de um turno concluído só com chamada de ferramenta e uma retentativa em conversa arquivada. A ponte IPC também teve teste vermelho para abertura de canal sem sessão.
- O pgTAP falhou inicialmente pela ausência da RPC. Uma tentativa de gravar autoria `assistant` pelo cliente foi rejeitada pela RLS da Task 2. O teste adicional exigiu a representação distinta de transcrição do dispositivo. As oito asserções da nova suíte passaram.

## Verificação

- Rust no Linux com `cargo test --locked --offline -- --include-ignored` e Secret Service isolado. Os 47 testes passaram, incluindo o cofre nativo.
- `cargo fmt --check`, Clippy para todos os alvos com warnings tratados como erro e `cargo build --locked --offline` passaram. A compilação cruzada dos testes com `cargo check --target x86_64-pc-windows-gnu --tests` passou.
- `npm run test:db` passou com 30 suítes SQL, o cenário Vitest com banco, os testes de concorrência e o upgrade.
- `npm test` passou com 93 testes Node e 173 testes Vitest. O cenário condicionado ao banco foi executado pelo harness de banco. Uma rodada em paralelo com a compilação excedeu o timeout de um teste de Vínculos. A rodada final isolada passou com o limite original.
- `npm run lint` e `npm run build` passaram. O Vite emitiu o aviso de chunk principal acima de 500 kB.

Os testes de OAuth e inferência usaram credenciais e respostas sintéticas. A validação de ponta a ponta com conta ChatGPT real e a execução nativa no Windows continuam pendentes.

## Correções da revisão dos oito Important

Base da rodada `9eb48ad`. A revisão ficou restrita à inferência, ao histórico e à recuperação da conta na Task 4.

| Achado | Correção e evidência |
| --- | --- |
| 1. Perfil esperado | A descoberta da Central e a requisição de inferência levam `expectedActiveProfileId`. O Rust compara o perfil sob o lock do cofre. O lock cobre catálogo, bearer, stream e eventual atualização de estado. O teste IPC com perfil divergente verifica que nenhum pedido chega a Models ou Responses. O servidor de teste observa o lock em uso durante o POST. |
| 2. Autoria de transcrição | A migração incremental revoga a inserção direta da coluna `device_reply`. A RPC com privilégios do definidor usa o ator da sessão, verifica organização, proprietário, permissão de operação e escopo das fontes e bloqueia a conversa privada ativa. Uma resposta exige que a última linha ainda seja a pergunta indicada. O pgTAP cobre gravação direta, conversa arquivada, resposta duplicada, acesso por outro operador e perda de permissão de fonte. |
| 3. Credenciais | O trigger usa a expressão do filtro compartilhado pelo frontend e pelo Rust. A suíte cobre títulos, inserção direta e RPC com formatos `sb_secret_`, `?code=` e `&state=`. |
| 4. Retomada entre PCs | Uma pergunta carregada do banco começa com contexto local ausente. A retentativa usa o contexto reinserido pelo usuário, verifica o conteúdo e conserva-o em memória para o turno. O teste inspeciona o pedido efetivo e a ausência desse contexto no histórico. |
| 5. Ferramentas | O DTO de chamada mantém `namespace` quando informado, junto com o nome, o identificador e os argumentos. Os testes conferem a serialização IPC e a apresentação do nome qualificado. |
| 6. Quota e revogação | Responses atualiza o perfil no cofre sob o mesmo lock usado para inferência. A revogação impede inferência até a reconexão. O bloqueio de quota sobrevive à reabertura e à atualização do catálogo. Após consultar o uso, o usuário pode reavaliar a cota explicitamente com a própria pergunta. Somente uma inferência concluída libera os envios normais. Um teste reproduziu e corrigiu a duplicação de uma pergunta pendente durante a reavaliação. |
| 7. Capacidade do modelo | O transporte usa `error.code` e `error.param` no HTTP e nos eventos SSE. `subscription_sharing_unsupported_capability` com `param=model` produz `ModelUnavailable`. A interface remove a opção recusada e exige nova seleção ou atualização do catálogo. Os testes incluem um parâmetro de ferramenta para distinguir as duas causas. |
| 8. Rede indisponível | A validação Supabase, o RBAC, a descoberta do modelo e o POST usam o mesmo mapeamento de falhas de conexão para `NetworkOffline`. Os testes invocam o comando `chatgpt_respond` pelo dispatcher Tauri com sessão sintética, sockets locais e cofre isolado. Uma falha durante a verificação da sessão e outra durante a descoberta chegam ao IPC como `networkOffline`. |

**TDD.** A primeira rodada de banco reproduziu sete falhas. O Vitest reproduziu quatro falhas iniciais de fluxo. No Rust, o comando com perfil divergente chegou ao provedor e devolveu quota, enquanto a sessão sem rede devolveu `temporary`. Outros testes vermelhos demonstraram a perda do namespace, a classificação incorreta do parâmetro de modelo, a liberação prematura de quota pelo catálogo e a duplicação do rascunho durante a retomada. A migração desta rodada é `20261202170432_ai_chat_review_guards.sql`.

**Verificação da rodada.** Os 52 testes Rust passaram no Linux com `--include-ignored` e Secret Service isolado. Passaram também `cargo fmt --check`, Clippy com `-D warnings`, o build Rust e `cargo check --locked --offline --target x86_64-pc-windows-gnu --all-targets`. A suíte JavaScript passou com 93 testes Node e 178 Vitest. O cenário Vitest condicionado ao banco passou em `npm run test:db`, junto com as 30 suítes SQL, concorrência e upgrade. Uma execução do cenário integrado em paralelo com a compilação excedeu cinco segundos. A repetição isolada passou com o timeout original. O lint e o build frontend passaram, com o aviso de tamanho do chunk principal do Vite.

A validação usou PostgreSQL, cofre Linux e HTTP locais. A migração foi aplicada apenas no banco descartável. A execução nativa no Windows e o uso da cota de uma conta ChatGPT real continuam sem teste de ponta a ponta.

## Correção final da renovação OAuth

Base desta rodada `956c24d`. No catálogo e em Responses, um HTTP 401 genérico, `invalid_token`, `token_expired` ou `subscription_sharing_invalid_user` permite tentar a renovação com o refresh token do perfil ativo. O comando mantém o lock do cofre e a mesma sessão durante a recuperação, verifica novamente a permissão de operação e confirma a elegibilidade do modelo com o bearer renovado.

| Resposta observada | Resultado da inferência e estado do perfil |
| --- | --- |
| Refresh aceito antes de qualquer evento visível | O cofre guarda a rotação e o comando repete a pergunta uma vez. |
| Expiração depois de um evento de texto ou ferramenta | O comando renova a credencial para a próxima tentativa e retorna `temporary`. Os eventos já entregues não são repetidos. |
| Falha temporária do refresh ou novo 401 genérico após a rotação | O comando devolve um erro recuperável e preserva a última credencial no cofre. Uma indisponibilidade de JWKS durante a validação de identidade mantém a rotação pendente, com inferência desabilitada até a validação. |
| `token_revoked` no recurso, ou `invalid_grant` no refresh | O perfil passa a `reconnectRequired`. Novos envios e retentativas exigem reconexão. |

**TDD.** O teste IPC com 401 genérico e refresh válido esperava a resposta `OK` e recebeu `reconnectRequired`. O teste do catálogo também reproduziu a reconexão indevida após um segundo 401 genérico. Testes adicionais reproduziram o estado terminal durante uma indisponibilidade de JWKS e a perda de um código explícito de revogação recebido na raiz do JSON.

O teste do comando usa o dispatcher Tauri, o cofre nativo Linux e um provedor HTTP local. Ele verifica o refresh token enviado, o bearer do segundo POST, o número de chamadas e o estado recarregado do cofre. A cobertura inclui expiração renovável, recusa terminal, falha transitória e stream parcial.

**Verificação desta rodada.** Passaram os três testes focados do comando IPC e os 54 testes Rust da suíte completa com `--include-ignored`. Passaram também `cargo fmt --check`, Clippy com `-D warnings`, o build Rust e a checagem cruzada `x86_64-pc-windows-gnu --all-targets`. A suíte JavaScript passou com 93 testes Node e 178 Vitest. O cenário Vitest condicionado ao PostgreSQL passou no harness de banco, junto com 30 suítes SQL, concorrência e upgrade. O lint e o build frontend passaram. O Vite manteve o aviso de chunk acima de 500 kB.

Os testes usaram credenciais sintéticas e endpoints locais. A execução nativa em Windows e a inferência com uma conta ChatGPT real continuam sem validação de ponta a ponta.

## Ajuste do HTTP 401 com `invalid_token`

Sobre a base `84e631c`, o catálogo e Responses tratam `401 invalid_token` como possível expiração do bearer. A inferência tenta exatamente um refresh. Um segundo `401 invalid_token` retorna `temporary` e preserva a credencial rotacionada. Um `invalid_grant` no refresh ou um `token_revoked` explícito no recurso persiste `reconnectRequired`.

**TDD.** Antes da correção, o teste IPC com refresh válido esperava `OK` e recebeu `reconnectRequired`. A suíte agora verifica o número de chamadas ao endpoint de refresh, o bearer do reenvio e o estado do cofre após sucesso, repetição do 401, falha transitória e falha terminal. O cenário de revogação confirmada usa `token_revoked`.

**Verificação.** Passaram os três testes IPC focados e os 54 testes Rust completos, incluindo os que exigem cofre nativo. Passaram também rustfmt, Clippy com `-D warnings`, build Linux e checagem cruzada de todos os alvos para Windows GNU. A validação do protocolo usou um provedor HTTP local com credenciais sintéticas.

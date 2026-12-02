# Task 3 — navegação de IA e Conta ChatGPT/Codex

Implementada em `feat/chatgpt-ai`, a partir de `5b2ec85`, no worktree `.worktrees/chatgpt-ai`. A leitura do plano se limitou à Task 3. A revisão foi feita na mesma sessão.

## Entrega

- O botão **IA** fica imediatamente depois do aviso de atualização e imediatamente antes de **Sair**. A rota `ai` apresenta a Central de IA e abre **Configurações**. O menu compacto recolhe ao navegar ou selecionar a Central de IA já ativa e transfere o foco para o conteúdo.
- **Configurações > Conta ChatGPT/Codex** mostra o estado da sessão, a conta, o workspace quando informado e a autorização de uso do plano. A seção oferece autorização no navegador, reconexão, troca para um perfil salvo ou outra conta, desconexão e acesso ao painel oficial de uso.
- A seção usa `chatGptSession`, `chatGptSignIn`, `chatGptDisconnect` e `chatGptListModels` de `src/lib/chatgpt.ts`. A UI renderiza os campos do resumo seguro e mensagens próprias para erros. O catálogo vem do provedor e é consultado novamente após troca ou reconexão. A perda de acesso ao modelo salvo permite escolher um disponível ou limpar a preferência.
- `ai:read` permite consultar a rota, a sessão e os modelos. `ai:operate` habilita as alterações de conta e preferência para operadores, gerentes e administradores. As permissões da interface usam o papel da organização ativa. O banco aplica a matriz de permissões e RLS à preferência.
- A rota entrega o ponto de entrada para a conta. Chat, inferência e propostas pertencem às etapas posteriores.

## Decisão de implementação

O plano listava arquivos de frontend. A spec pede sincronizar a preferência por usuário e organização, e o branch ainda não tinha armazenamento para esse dado. A migração `20261202160604_ai_model_preferences.sql` adiciona a preferência, guarda apenas o identificador do modelo e restringe a leitura e a escrita ao titular, considerando o papel na organização. A chave composta referencia a associação à organização e permite remoção em cascata. Na entrega inicial, os comandos nativos de sessão usaram o contrato da Task 1, com credenciais no cofre do dispositivo.

## Evidência de TDD e revisão

1. O Vitest focado falhou antes do código de produção, com 15 falhas e 8 testes aprovados. As falhas registraram a ausência do botão, da seção de conta e das permissões. A primeira implementação passou nos 23 testes focados.
2. O pgTAP falhou antes da migração por ausência das permissões de IA e da tabela. Depois, as 12 asserções passaram, incluindo inserção, atualização, isolamento entre organizações e entre usuários, e rebaixamento para visualizador.
3. A revisão acrescentou regressões para limite durante a leitura inicial, falha na troca de conta, limpeza de um modelo indisponível e seleção da rota atual no menu compacto. As quatro falharam antes dos ajustes. Um teste adicional reproduziu a perda de acesso à lista de modelos quando a leitura da preferência falhava. A rodada focada final passou nos 30 testes. Também cobriu a retomada de uma autorização em curso e a recuperação do catálogo após o limite.

## Verificação

- `npm test` passou com 93 testes Node e 155 Vitest. O cenário condicionado ao banco foi executado separadamente por `npm run test:db`.
- `npm run lint` e `npm run build` passaram. O Vite manteve o aviso de tamanho do chunk principal acima de 500 kB.
- `npm run test:db` passou no PostgreSQL 17 com 29 suítes SQL, o cenário Vitest da fundação e os testes de concorrência e upgrade. Na primeira execução, as suítes SQL passaram e o cenário integrado excedeu o limite de cinco segundos. A repetição isolada passou com o limite padrão.
- Chromium com dados sintéticos em 320 × 480 e 1440 × 900. Verificados a ordem do rodapé, o acesso por teclado, o foco, a rota, a página de configurações, o catálogo, as permissões e a ausência de rolagem horizontal.
- O consentimento com uma conta ChatGPT real e a execução nativa no Windows ficaram fora da validação desta sessão.

## Correções da revisão

Base da rodada `c0a2181`. Os quatro achados Important foram tratados em um commit separado.

1. **RBAC nativo.** O IPC recebe a organização selecionada. O Tauri valida o usuário e consulta a RPC `has_permission` no Supabase com o mesmo bearer. Sessão e catálogo exigem `ai:read`. Conectar, trocar e desconectar exigem `ai:operate`. A permissão é consultada novamente antes de abrir o navegador, trocar o código, enviar a revogação e publicar uma nova versão do cofre. Se a OpenAI já tiver confirmado uma revogação quando o papel mudar, o cofre reflete esse resultado e o comando devolve a falha de autorização.
2. **Isolamento de perfis.** O UUID verificado do usuário do gerenciador identifica o conjunto de perfis e o lock do cofre. O usuário recupera seus próprios perfis em sessões futuras. Os perfis anteriores ao vínculo continuam no cofre legado e ficam ocultos. A primeira autorização nesta versão cria o vínculo com o usuário atual.
3. **Reconexão.** Uma resposta ou erro de `planUsageDenied` ou `reconnectRequired` oferece **Reconectar** aos papéis autorizados. A negação de uso solicita novo consentimento. Quando o resumo da sessão não está disponível, o backend prioriza o perfil ativo sobre uma troca pendente.
4. **Catálogo vazio.** A interface ainda consulta a preferência no Supabase e permite limpar o modelo salvo se ele estiver indisponível. O identificador obsoleto não entra nas opções.

**TDD.** A primeira execução do Vitest focado registrou 13 falhas. Os 27 testes focados passaram após a implementação. No Rust, quatro testes falharam antes das correções de autorização e isolamento. Dois testes adicionais falharam antes de proteger a publicação no cofre e ajustar a seleção usada na reconexão. Os servidores locais dos testes usaram respostas e credenciais sintéticas.

**Verificações da rodada.**

- `npm test` passou com 93 testes Node e 160 Vitest. Em paralelo com o build, um teste de Vínculos excedeu cinco segundos. A repetição isolada passou com o limite padrão. O cenário condicionado ao banco foi executado por `npm run test:db`.
- `npm run test:db` passou com 29 suítes SQL, o cenário integrado e os testes de concorrência e upgrade.
- `npm run lint` e `npm run build` passaram. O Vite manteve o aviso de tamanho do chunk principal.
- `cargo test --locked --offline -- --include-ignored` passou com 39 testes, incluindo o Secret Service nativo no Linux em sessão isolada.
- `cargo fmt --check`, `cargo clippy --all-targets -- -D warnings` e `cargo build --locked --offline` passaram no Linux. `cargo check --target x86_64-pc-windows-gnu --tests` passou por compilação cruzada.
- A validação usou PostgreSQL, servidores HTTP e cofre Linux locais. O consentimento com uma conta real e a execução do cofre no Windows continuam sem validação de ponta a ponta.

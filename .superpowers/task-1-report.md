# Task 1 — autenticação ChatGPT por instalação

Implementada no branch `feat/chatgpt-ai`, a partir de `960d515`. O commit inicial `314bb92` inclui o backend Rust, o registro dos quatro comandos Tauri, os tipos e chamadas TypeScript e o lockfile. A implementação e a revisão foram feitas no worktree `.worktrees/chatgpt-ai`.

## Contrato para o frontend

| Comando | Resultado |
| --- | --- |
| `chatgpt_session` | Lê a instalação, renova a sessão perto da expiração e devolve o resumo. Durante a autorização no navegador, informa `connecting`. |
| `chatgpt_sign_in` | Abre o navegador do sistema e aguarda até três minutos pelo callback. Aceita seleção por `profileId`, novo registro por `newAccount` e repetição de consentimento por `consent`. |
| `chatgpt_disconnect` | Tenta revogar a sessão renovável, descarta as credenciais locais do perfil ativo e preserva seu registro e o host. O resumo informa o resultado da revogação remota quando aplicável. |
| `chatgpt_list_models` | Consulta o catálogo da conta com o bearer atual. Retorna `slug` e `displayName` para os itens com `visibility == "list"`, na ordem recebida. |

O frontend recebe estados de conexão, email, workspace quando presente na identidade verificada, perfis com identificadores locais e a indicação de uso do plano. O backend decide a permissão pelo escopo concedido na troca de tokens. Os erros IPC usam códigos fechados. Corpos HTTP, URLs de autorização e diagnósticos do cofre ficam fora das respostas IPC.

## Autorização, renovação e persistência

- O primeiro registro usa `dynamic_agent_client`, um host UUIDv4 persistente e o nome do aplicativo. O servidor escuta em `127.0.0.1` numa porta efêmera antes da abertura do navegador. Cada tentativa gera verifier PKCE S256, state e nonce independentes. O callback verifica método, Host, caminho, state, parâmetros duplicados e consumo único. A troca usa o mesmo redirect, o recurso oficial e o client ID emitido.
- O backend confere a assinatura RS256 nas chaves públicas da OpenAI, emissor, audience, expiração, emissão, nonce, subject e parte autorizada quando aplicável. Em reautorização, confere a identidade do registro antes de trocar a conta ativa. O novo client ID fica salvo para uma nova tentativa se a troca do código falhar. [Registro e login](https://developers.openai.com/siwc/token-sharing-open-source/sign-in)
- A abstração `CredentialStore` usa Windows Credential Manager com persistência local à máquina. Há adaptadores para Secret Service no Linux e Keychain no macOS. Para acomodar tokens maiores que o limite de uma entrada WinCred, o backend cifra cada nova versão com uma chave AES-256-GCM de uso único, grava os blocos no próprio cofre e confirma a versão trocando uma única entrada com a chave. Um arquivo vazio de bloqueio coordena os processos. Os tipos de tokens não implementam `Serialize` ou `Debug`.
- O refresh preserva escopos quando omitidos na resposta e grava a rotação confirmada junto com o vencimento. Erros temporários preservam a sessão. Um refresh definitivamente inválido descarta o material inutilizável e marca reconexão. Na desconexão, o backend consulta a descoberta OIDC oficial e valida a origem do endpoint de revogação. Após falha temporária, faz uma nova tentativa com espera limitada. [Contas e sessões](https://developers.openai.com/siwc/token-sharing-open-source/profiles-and-sessions) · [Erros e recuperação](https://developers.openai.com/siwc/token-sharing-open-source/errors-and-recovery)
- A descoberta consulta `GET https://api.openai.com/v1/models` com a credencial da conta ativa. A autorização depende de `chatgpt.tokens.use.direct`. A lista reflete a resposta atual do provedor. [Modelos e inferência](https://developers.openai.com/siwc/token-sharing-open-source/models-and-inference)

## Evidência de TDD e verificações da entrega inicial

1. Antes do código funcional, 11 testes Rust executaram contra as assinaturas provisórias. Resultado observado de `cargo test --manifest-path src-tauri/Cargo.toml chatgpt_auth` foi **0 aprovados e 11 falhos** por comportamento ainda não implementado. A primeira repetição após a implementação teve **11 aprovados**.
2. Os testes iniciais cobrem o vetor PKCE de referência, aleatoriedade por tentativa, state, replay, negação de consentimento, vínculo do client ID, loopback TCP, assinatura e claims OIDC, troca indevida de identidade, projeção pública, restauração do cofre, renovação, desconexão e catálogo.
3. A revisão acrescentou cobertura HTTP local da troca inicial e verificação de JWKS, revogação confirmada ou indisponível e distinção entre refresh temporário e terminal. O teste do resumo durante o login falhou com `pending browser authorization` antes de implementar esse estado e passou em seguida.
4. As verificações HTTP usaram credenciais sintéticas e servidores locais. O teste do cofre nativo criou, releu e removeu uma entrada binária temporária em uma sessão Secret Service isolada.

| Verificação final | Resultado |
| --- | --- |
| `cargo test --manifest-path src-tauri/Cargo.toml --locked` | 15 aprovados, zero falhas. O teste de cofre nativo exige uma sessão desbloqueada e é executado separadamente. |
| `cargo test --manifest-path src-tauri/Cargo.toml --locked native_vault_round_trips_binary_data -- --ignored` | 1 aprovado no cofre nativo Linux. Total de 16 testes Rust distintos aprovados. |
| `cargo fmt --manifest-path src-tauri/Cargo.toml -- --check` | Aprovado. |
| `cargo clippy --manifest-path src-tauri/Cargo.toml --locked --tests -- -D warnings` | Aprovado no Linux. |
| `cargo clippy --manifest-path src-tauri/Cargo.toml --locked --tests --target x86_64-pc-windows-gnu -- -D warnings` | Aprovado para Windows por compilação cruzada, incluindo o adaptador WinCred. |
| `cargo build --manifest-path src-tauri/Cargo.toml --locked` | Binário Tauri compilado no Linux. |
| `npm run build` | TypeScript e Vite aprovados. O Vite informou um chunk acima de 500 kB. |
| `npm test` | 93 testes Node e 124 Vitest aprovados. Um cenário de fundação condicionado ao banco foi ignorado. |

## Limites da validação

O consentimento com uma conta ChatGPT elegível, a descoberta do catálogo dessa conta e a execução do cofre em um desktop Windows permanecem sem validação de ponta a ponta. Os testes verificaram o protocolo com fixtures, o cofre real no Linux e a compilação para Windows. O workspace pode ficar vazio no resumo quando o provedor omite esse dado da identidade assinada. A elegibilidade do aplicativo, da conta e do workspace continua sob controle da OpenAI.

## Correções dos cinco achados Important

A revisão partiu de `314bb92` e foi implementada em um segundo commit no mesmo worktree.

| Achado | Correção e evidência |
| --- | --- |
| Refresh seguido de falha de JWKS | A mesma gravação atômica no cofre confirma os tokens rotacionados e o marcador de identidade pendente. O perfil fica suspenso para uso. Após uma falha temporária ou reinício, o backend repete a validação com a chave publicada e confere subject e nonce antes de liberar o grant. O teste reconstrói o dispositivo a partir do cofre após um 503 e recupera o catálogo com uma única chamada ao endpoint de tokens. Perfis anteriores assumem o marcador desativado. |
| Segundo 401 do catálogo | Após a tentativa de renovação, uma nova recusa HTTP 401 persiste `reconnectRequired`, inclusive quando o corpo tem um código de erro específico. O próximo acesso ao catálogo termina localmente. O backend descarta os tokens de acesso e identidade e conserva o refresh exclusivamente para permitir revogação explícita. |
| Autorização Tauri e logout | Os quatro comandos exigem o bearer da sessão do aplicativo. O Rust consulta `/auth/v1/user` no projeto Supabase fixado, verifica identidade, expiração, papel e sessão e rejeita usuário anônimo. Isso ocorre inclusive antes de devolver o resumo de um login em andamento. O logout retira a prova da memória do frontend, invalida autorizações nativas sem esperar o lock do cofre e impede a entrega de resultados pendentes. Há testes de identidade divergente, logout durante a verificação remota, reutilização da prova, evento atrasado e comandos sem sessão. |
| Callback com entrada incompleta | O listener usa TCP não bloqueante, prazo total de 180 segundos, até 64 conexões por tentativa, um segundo por conexão, 16 KiB e 32 cabeçalhos. A leitura aceita apenas o GET com Host esperado e termina nos cabeçalhos. A resposta e a espera por conexão também respeitam o prazo. Testes cobrem rejeição de corpo, cabeçalhos que anunciam corpo sem fornecer seus bytes, expiração em I/O pendente e cancelamento. |
| JWT nos argumentos do navegador | A reautorização abre o navegador com o client ID emitido, PKCE, state, nonce e os parâmetros de identificação permitidos. O teste inspeciona a URL entregue ao lançador e verifica a ausência de `id_token_hint` e do conteúdo do ID token. |

**TDD.** Quatro regressões Rust falharam inicialmente contra a versão anterior. Elas observaram o refresh antigo após 503, o estado conectado após dois 401, a aceitação de um GET com corpo e o ID token na URL. O teste da autorização nativa falhou antes da implementação do verificador. Os quatro testes de comandos sem sessão também falharam antes da alteração TypeScript. As verificações adicionais de logout e respostas atrasadas falharam antes das respectivas correções.

**Decisões e limites.** A credencial ChatGPT continua associada à instalação. A prova Supabase é verificada online em cada comando e nunca é gravada no cofre ChatGPT. Uma indisponibilidade do Supabase bloqueia a operação. O logout impede novos passos autorizados e a entrega de resultados. Uma requisição já recebida pelo provedor pode completar, e uma rotação já efetuada precisa ser registrada. A recuperação após falha de JWKS pressupõe que o cofre aceitou a gravação da resposta do refresh. Os testes usaram provedores locais com respostas controladas e o cofre Linux real. O consentimento com contas reais e a execução nativa no Windows continuam pendentes.

### Verificação do commit de revisão

| Execução | Resultado |
| --- | --- |
| `cargo fmt --manifest-path src-tauri/Cargo.toml -- --check` | Aprovado. |
| `cargo clippy --manifest-path src-tauri/Cargo.toml --locked --all-targets -- -D warnings` | Aprovado no Linux. A execução adicional com `--target x86_64-pc-windows-gnu` também passou. |
| `cargo test --manifest-path src-tauri/Cargo.toml --locked -- --include-ignored` | 25 aprovados em uma sessão Secret Service isolada, incluindo o teste de cofre nativo. |
| `cargo build --manifest-path src-tauri/Cargo.toml --locked` | Binário Linux compilado. |
| `npm run build` | TypeScript e Vite aprovados. O aviso de tamanho do chunk principal permanece. |
| `npm test` | 93 testes Node e 129 Vitest aprovados. Um cenário condicionado à presença do banco foi ignorado. |

## Segunda rodada de correções

Base da rodada `e22045d`.

**Retomada tardia do refresh.** O teste Rust reproduziu o 503 do JWKS logo após a rotação, recarregou o dispositivo do cofre e retomou a consulta após a expiração do ID token. Antes da correção, a consulta do catálogo falhava. Agora o backend verifica assinatura, emissor, audiência e vínculo com a identidade já conectada. Se a única pendência for a expiração, mantém as credenciais em quarentena e usa o refresh rotacionado salvo para obter um grant atual. O teste confirma qual refresh foi enviado, qual access token chegou ao catálogo e qual rotação ficou no cofre. Falhas temporárias mantêm o estado recuperável. Cada chamada de recuperação faz no máximo uma nova troca no endpoint de tokens.

**Logout Supabase após reinício.** O teste Rust demonstrou que uma segunda instância de `AppGate` aceitava o mesmo bearer após logout quando o servidor de autenticação ainda o considerava válido. Cada comando agora consulta o registro de revogações no cofre antes e depois da verificação remota. O logout invalida as autorizações em memória imediatamente e confirma a operação após gravar no cofre. Um lock de arquivo serializa a atualização entre processos. O registro contém identificadores de sessão, expirações e filtros compactados e dispensa a gravação do bearer. O teste de interface falhou inicialmente porque o aplicativo concluía a saída no Supabase apesar de uma falha do cofre. Agora mostra o erro, bloqueia os comandos ChatGPT e permite repetir a gravação antes de concluir a saída.

**Limites e limpeza.** Uma entrada de até 2.560 bytes comporta 16 identificadores exatos e dois filtros de Bloom de 2.048 bits. Os excedentes são agrupados por expiração em duas gerações de oito dias. A leitura ou gravação seguinte remove as entradas vencidas e limpa cada filtro após o maior vencimento que ele cobre. A expiração fornecida por uma prova ainda não verificada é limitada a sete dias mais cinco minutos. Sob pressão os filtros podem bloquear temporariamente uma sessão legítima. Os testes cobrem reinício, gravações concorrentes, falha e repetição da escrita, descarte por expiração e preservação das revogações sob carga.

**Ambiente.** As interações OAuth e Supabase usaram fixtures e provedores HTTP locais. A validação do cofre nativo usa Secret Service no Linux. A verificação Windows é por compilação cruzada.

| Verificação final da segunda rodada | Resultado |
| --- | --- |
| `cargo fmt --manifest-path src-tauri/Cargo.toml -- --check` | Aprovado. |
| `cargo clippy --manifest-path src-tauri/Cargo.toml --locked --all-targets -- -D warnings` | Aprovado no Linux e também com `--target x86_64-pc-windows-gnu`. |
| `cargo test --manifest-path src-tauri/Cargo.toml --locked -- --include-ignored` | 33 aprovados, inclusive o cofre nativo Linux. |
| `cargo build --manifest-path src-tauri/Cargo.toml --locked` | Binário Tauri Linux compilado. |
| `npm test` | 93 testes Node e 130 Vitest aprovados. Um cenário condicionado ao banco foi ignorado. |
| `npm run build` | TypeScript e Vite aprovados. Permanece o aviso de chunk acima de 500 kB. |

## Terceira rodada de correções

Base da rodada `c52d2a9f6178`.

**Saída da recuperação de senha.** Ao receber `PASSWORD_RECOVERY`, a ponte interna guarda em memória a prova da sessão para uso exclusivo no logout. Uma renovação atualiza essa prova e mantém o bloqueio dos comandos ChatGPT durante a recuperação. Ao clicar em **Voltar**, a ponte envia a prova a `app_session_signed_out` e aguarda a confirmação do cofre antes de chamar `signOut({ scope: 'local' })`. A revogação local já está persistida quando o Supabase tenta a revogação remota. Os componentes React continuam recebendo apenas o identificador do usuário e o estado do fluxo.

**Evidência TDD.** No teste comparativo de interface, **Sair** passou antes da correção. **Voltar** falhou porque acionou o logout sem enviar a prova ao Tauri. Um segundo teste reproduziu a liberação indevida de comandos após `TOKEN_REFRESHED` durante a recuperação. Depois da correção, os dois fluxos aguardaram a confirmação nativa, concluíram a saída local com falha remota simulada e mantiveram o bearer fora do DOM. O teste Rust reabriu o mesmo cofre com um novo `AppGate` para cada caso. Ele rejeitou tanto o bearer de uma sessão previamente autorizada quanto o da recuperação, cuja primeira operação nativa foi o logout. O provedor simulado continuava disposto a aceitar os dois bearers.

| Verificação final da terceira rodada | Resultado |
| --- | --- |
| `cargo fmt -- --check` e `cargo clippy --locked --all-targets -- -D warnings` | Aprovados. O Clippy também passou com o alvo Windows GNU. |
| `cargo test --locked -- --include-ignored` | 33 aprovados, incluindo o cofre nativo Linux em uma sessão Secret Service isolada. |
| `cargo build --locked` e `npm run build` | Binário Tauri Linux e frontend compilados. Vite manteve o aviso de chunk acima de 500 kB. |
| `npm test` | 93 testes Node e 133 Vitest aprovados. Um teste dependente de banco foi ignorado. |

A falha remota foi simulada. A validação desta rodada usou credenciais sintéticas e compilação cruzada para Windows.

# Gerenciador E-commerce

Aplicativo Windows para controlar estoque central, pedidos e vínculos de anúncios do Mercado Livre e da Shopee. Comece pelo [guia de uso](docs/usuario/primeiros-passos.md). A [entrega MVP](docs/integrations/ENTREGA-MVP.md) separa o que funciona do que depende de credenciais externas.

O fluxo operacional inclui painel e alertas configuráveis, estoque central, pedidos com itens e exportação CSV, anúncios/preços auditáveis, onboarding da primeira loja e importação de até 5.000 SKUs por arquivo. Uma alteração de anúncio fica como rascunho enquanto a conta não possui escrita habilitada; quando habilitada, o worker valida propriedade, aplica e relê o anúncio antes de confirmar.

## Executar o aplicativo

Instale Node.js 24, Rust estável (mínimo 1.92) e, no Windows, as ferramentas de compilação C++ do Visual Studio, o Windows SDK e o WebView2. Execute `npm ci` na raiz. Copie `.env.example` para `.env` e configure os valores públicos antes de iniciar ou compilar.

| Variável | Valor esperado |
| --- | --- |
| VITE_SUPABASE_URL | URL HTTPS do projeto E-commerce indicada no exemplo e permitida pela política do aplicativo |
| VITE_SUPABASE_PUBLISHABLE_KEY | Chave publicável do mesmo projeto, com prefixo `sb_publishable_` |

Use `npm run tauri -- dev` para abrir o aplicativo e `npm run tauri -- build --no-bundle -- --locked` para compilar o executável. A chave publicável fica visível no cliente. Mantenha credenciais privilegiadas exclusivamente no servidor.

## Publicar uma atualização

Aumente a versão em `src-tauri/tauri.conf.json` e `src-tauri/Cargo.toml` e integre a alteração em `main`. O workflow **Publicar aplicativo Windows** aplica o backend no Supabase E-commerce, gera e assina o instalador NSIS, publica a release e ativa o artefato privado. Na próxima abertura, o aplicativo oferece **Instalar atualização** e reinicia já atualizado, sem desinstalação manual.

## Verificar a base

Execute `npm run typecheck`, `npm test` e `npm run build`. A suíte padrão executa testes Node das integrações, componentes, CSV e empacotamento do frontend.

No Linux, instale PostgreSQL 17 com cliente, pgTAP e o executor TAP `prove` (Perl), coloque os binários do PostgreSQL no PATH e execute `npm run test:db` como usuário sem privilégios de sistema. O comando cria um cluster temporário com socket privado, aplica as migrações e executa os testes SQL, a jornada da interface, a disputa de estoque e a atualização de pedidos legados. O cluster é removido ao sair. A CI também verifica formatação, Clippy, testes Rust e compilação nativa no Windows.

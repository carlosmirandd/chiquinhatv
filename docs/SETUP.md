# Tutorial: conectar as chaves e publicar

Este guia leva a ChiquinhaTV do repositório até o ar em **GitHub Pages**, com a **YouTube Data API** e o
**Cloudflare Worker** funcionando. Tudo cabe nos planos gratuitos. Tempo estimado: 30–40 minutos.

| Peça | Para que serve | Obrigatória? |
| --- | --- | --- |
| Chave da YouTube Data API | Buscar títulos, durações e disponibilidade dos vídeos na hora do deploy | **Sim** (sem ela o deploy não gera a grade) |
| GitHub Pages | Hospedar o site | **Sim** |
| Cloudflare Worker | Importar playlists em "Criar canal", relógio compartilhado, revalidação semanal com issue automática, "Reportar problema" | Recomendado |
| Token do GitHub (no Worker) | O Worker abrir issues de vídeo indisponível e relatos | Opcional |
| Token da Cloudflare (no GitHub) | Publicar o Worker automaticamente a cada push | Opcional |

> **Segurança:** nenhuma chave vai para o código nem para o navegador. Elas ficam como *secrets* do GitHub Actions
> e do Worker. Os arquivos `.env` e `worker/.dev.vars` estão no `.gitignore`.

## Resumo rápido (checklist)

- [ ] **Passo 1:** repositório público + Pages com a fonte **GitHub Actions**
- [ ] **Passo 2:** chave da YouTube Data API → secret `YOUTUBE_API_KEY` no GitHub (e no `.env` local)
- [ ] **Passo 3:** rodar **Actions → Deploy** → site no ar
- [ ] **Passo 4:** `npx wrangler login` → `wrangler secret put YOUTUBE_API_KEY` → `npm run worker:deploy` → variável
      `VITE_WORKER_URL` no GitHub → rodar o Deploy de novo
- [ ] Passo 5 (opcional): token do GitHub no Worker, para as issues automáticas
- [ ] Passo 6 (opcional): token da Cloudflare no GitHub, para publicar o Worker sozinho
- [ ] Passo 7 (recomendado): marcar `/kids/` como direcionado a crianças no Search Console

---

## 1. Publicar o repositório e ligar o GitHub Pages

1. O repositório foi criado **privado**. O GitHub Pages do plano gratuito só publica repositórios **públicos**: em
   **Settings → General → Danger Zone → Change repository visibility → Public**. Faça isso quando quiser mostrar o
   projeto. Antes, dá para conferir que nada sensível está no histórico: `git log --stat` (não há chaves, `.env` nem
   dados da API versionados).
2. Em **Settings → Pages → Build and deployment → Source**, escolha **GitHub Actions**.
3. A URL será `https://carlosmirandd.github.io/chiquinhatv/`.

## 2. Chave da YouTube Data API (Google Cloud)

1. Acesse <https://console.cloud.google.com/> e crie um projeto, por exemplo `chiquinhatv`.
2. Vá em **APIs e serviços → Biblioteca**, procure **YouTube Data API v3** e clique em **Ativar**.
3. Vá em **APIs e serviços → Credenciais → Criar credenciais → Chave de API**.
4. Clique na chave criada e em **Restrições de API** marque **Restringir chave → YouTube Data API v3**. Em
   *Restrições de aplicativo* deixe **Nenhuma**: a chave é usada só por servidores (GitHub Actions e Worker), onde
   restrição por site ou IP não funciona. Salve.
5. A cota grátis é de **10.000 unidades por dia**. A sincronização semanal da grade gasta poucas dezenas (1 unidade a
   cada 50 vídeos ou por página de playlist). Se quiser, crie um alerta em **IAM e administrador → Cotas**.

Agora coloque a chave em dois lugares:

- **GitHub:** **Settings → Secrets and variables → Actions → aba Secrets → New repository secret**
  - Nome: `YOUTUBE_API_KEY` · Valor: a chave.
- **Na sua máquina** (para rodar localmente): copie `.env.example` para `.env` e preencha `YOUTUBE_API_KEY=`.

Teste local:

```powershell
npm install
npm run grade:sync
npm run grade:build
npm run dev
```

Abra <http://localhost:5173>. O `grade:sync` cria `data/metadata.json` (fora do git: dados da API não podem ficar
guardados por mais de 30 dias) e o `grade:build` gera `public/grade.json`.

> **Sem chave, só para desenvolvimento:** `npm run grade:probe` sobe uma página em <http://127.0.0.1:5199>. Abra,
> clique em **Start** e ela lê títulos e durações pelo player oficial do YouTube (visível e sem som). Para ir mais
> rápido, use <http://127.0.0.1:5199/?workers=4&max=20> (4 players, até 20 vídeos por playlist). Deixe a janela
> grande o bastante para os players aparecerem: o navegador atrasa iframes fora da tela. Depois rode
> `npm run grade:build`. O deploy continua usando a chave.

## 3. Primeiro deploy

1. Em **Actions → Deploy → Run workflow** (ou faça um push na `main`).
2. O workflow roda `grade:sync` com a chave, gera a grade, compila e publica no Pages. Além do app, ele gera
   uma página por canal (para pré-visualização de links), `sitemap.xml` e `guide.xml` (guia XMLTV).
3. Ele também roda **toda segunda-feira às 10:00 UTC**. Isso mantém os dados do YouTube com menos de 30 dias, como a
   política da API exige. Não desligue esse agendamento. O GitHub desliga agendamentos sozinho depois de 60 dias sem
   commits; com o token do passo 5, o cron do Worker (segunda, 09:00 UTC) religa e dispara o Deploy, e também o
   dispara quando a execução agendada da semana anterior falhou. Um workflow desligado à mão é respeitado.
4. Enquanto faltar o secret ou o Pages, o Deploy **não falha**: ele termina verde, pulado, com um aviso e um resumo
   dizendo o que falta (`Deploy skipped: YOUTUBE_API_KEY is not set` → passo 2; `GitHub Pages is not enabled` ou
   `publishes from a branch` → passo 1). Por isso dá para fazer push antes de configurar tudo; depois, é só rodar
   **Actions → Deploy → Run workflow** de novo.

> **Variável opcional `SITE_URL`:** só é necessária se o site ficar em outro endereço que não
> `https://<usuário>.github.io/<repo>/` e sem arquivo `public/CNAME`. Ela deixa absolutos os links de
> pré-visualização (Open Graph) e gera o `sitemap.xml`. Aceita domínio sem `https://` (`tv.exemplo.com`); um valor
> inválido é ignorado com um aviso, e a URL volta a vir do `CNAME` ou do repositório.

## 4. Cloudflare Worker

> **Atalho:** `npm run setup:cloudflare` faz os passos 4, 5 e 6 de uma vez (login, publicação, chaves, teste e
> variáveis do GitHub). Você só cola as chaves quando ele pede. Para só conferir, sem mudar nada:
> `npm run setup:cloudflare -- --check`.

O Worker guarda a chave da API e expõe só endpoints específicos (`/time`, `/resolve`, `/videos`, `/report`). Ele não
é um proxy aberto do YouTube: aceita apenas as origens listadas e tem limite de requisições por IP.

1. Crie uma conta grátis em <https://dash.cloudflare.com/sign-up>.
2. No terminal, dentro do projeto:

```powershell
npx wrangler login
```

3. Confira `worker/wrangler.toml`. As variáveis em `[vars]` **já estão preenchidas** para
   `carlosmirandd/chiquinhatv`:
   - `ALLOWED_ORIGINS` = `https://carlosmirandd.github.io,http://localhost:5173,http://127.0.0.1:5173`
   - `GITHUB_REPO` = `carlosmirandd/chiquinhatv`
   - `GRADE_URL` = `https://carlosmirandd.github.io/chiquinhatv/grade.json`
   - `REGION` = `BR` (vídeos bloqueados no Brasil contam como indisponíveis)

   Os limites por IP (`[[ratelimits]]`, por endereço IPv4 ou por bloco /64 no IPv6) e o orçamento diário de cota do
   YouTube também já vêm configurados: o contador fica num *Durable Object* (`QuotaCounter`, com SQLite, disponível
   no plano grátis) que o `wrangler` cria sozinho no primeiro deploy. Só mude algo se trocar de usuário, repositório
   ou domínio.
4. Cadastre a chave do YouTube como *secret* do Worker (ele pergunta o valor; cole a mesma chave do passo 2):

```powershell
npx wrangler secret put YOUTUBE_API_KEY --config worker/wrangler.toml
```

5. Publique:

```powershell
npm run worker:deploy
```

   No fim aparece a URL, algo como `https://chiquinhatv.<seu-subdominio>.workers.dev`.
6. Teste: abra `https://chiquinhatv.<seu-subdominio>.workers.dev/time`. Deve responder `{"now": ...}`. A raiz (`/`)
   mostra quais recursos estão ligados: `"resolve": true` confirma que a chave foi lida.
7. Conecte o site ao Worker: **GitHub → Settings → Secrets and variables → Actions → aba Variables → New
   repository variable**
   - Nome: `VITE_WORKER_URL` · Valor: a URL do Worker (sem `/` no final).
8. Rode o deploy de novo (passo 3). Agora "Criar canal" importa playlists, o relógio é sincronizado pelo Worker e
   "Reportar problema" chega até você.

Localmente, para usar o Worker no `npm run dev`, coloque `VITE_WORKER_URL=` no `.env`. Para rodar o próprio Worker na
sua máquina (`npm run worker:dev`), crie `worker/.dev.vars` com `YOUTUBE_API_KEY=...`.

Para uma demonstração com `?t=<data ISO>` (simular outro horário) num build de produção, gere o build com
`VITE_DEMO_CLOCK=1`. Deixe essa variável de fora nos deploys normais (o deploy do GitHub não a usa); ela nunca vale no
modo infantil.

> O Worker guarda respostas em cache para economizar cota. Esse cache da Cloudflare só funciona quando o Worker está
> num **domínio próprio** (rota ou *custom domain*); no `workers.dev` cada pedido consulta a API. Com o tráfego de um
> projeto pessoal, a cota grátis sobra de qualquer jeito.

## 5. Token do GitHub para o Worker (issues automáticas)

Com ele, o cron semanal do Worker (segunda, 09:00 UTC) abre a issue **"Vídeos indisponíveis na grade"** quando um
vídeo sai do ar, religa o Deploy semanal se o GitHub o desligou, e os relatos de "Reportar problema" viram issues.

1. GitHub → foto → **Settings → Developer settings → Personal access tokens → Fine-grained tokens → Generate new
   token**.
2. *Repository access*: **Only select repositories → chiquinhatv**.
3. *Permissions → Repository permissions*: **Issues: Read and write** e **Actions: Read and write** (esta para
   religar e disparar o Deploy semanal). Nada mais. Sem *Actions*, só essa parte falha, registrada no log do Worker
   como `site-refresh`.
4. Gere, copie e cadastre no Worker:

```powershell
npx wrangler secret put GITHUB_TOKEN --config worker/wrangler.toml
```

5. Os labels usados pelas issues (`grade`, `relato`, `bug`, `canal-quebrado`, `sugestão`) já foram criados no
   repositório. Se sumirem, recrie em **Issues → Labels** ou com
   `gh label create grade --color 1f6feb --repo carlosmirandd/chiquinhatv`.

## 6. Deploy automático do Worker (opcional)

1. Cloudflare → **My Profile → API Tokens → Create Token → modelo "Edit Cloudflare Workers"**.
2. No GitHub, crie os *secrets* `CLOUDFLARE_API_TOKEN` (o token) e `CLOUDFLARE_ACCOUNT_ID` (no painel da
   Cloudflare, em **Workers & Pages → Account ID**).
3. A cada push que mexer em `worker/`, o workflow **Worker** roda os testes e publica sozinho. Sem esses secrets ele é
   pulado com um aviso, sem falhar. Os *secrets* do Worker (passos 4 e 5) continuam valendo.

## 7. Modo infantil e Google (recomendado)

A área infantil fica em `/kids/` para poder ser marcada como **direcionada a crianças**:

1. Adicione o site no [Google Search Console](https://search.google.com/search-console) (propriedade de prefixo de
   URL `https://carlosmirandd.github.io/chiquinhatv/`).
2. Em <https://search.google.com/search-console/coppa>, marque `https://carlosmirandd.github.io/chiquinhatv/kids/`
   como *child-directed*.

## 8. Domínio próprio (opcional)

Para usar um domínio como `chiquinha.tv`:

1. **Settings → Pages → Custom domain**, configure o DNS como o GitHub indicar e crie `public/CNAME` com o domínio.
2. Atualize `ALLOWED_ORIGINS` e `GRADE_URL` no `worker/wrangler.toml` e rode `npm run worker:deploy`.
3. (Opcional) Ponha o Worker num subdomínio, como `api.chiquinha.tv`, em **Workers & Pages → chiquinhatv → Settings →
   Domains & Routes**, para ligar o cache. Atualize `VITE_WORKER_URL`.

## Problemas comuns

| Sintoma | Causa provável | Solução |
| --- | --- | --- |
| Deploy verde, mas "skipped: YOUTUBE_API_KEY is not set" | Falta o secret `YOUTUBE_API_KEY` | Passo 2 |
| Deploy verde, mas "skipped: GitHub Pages is not enabled" (ou "publishes from a branch") | Pages desligado ou com a fonte errada | Passo 1 |
| Aviso "has no playable episodes" no deploy | Todos os vídeos de um programa saíram do ar. O deploy continua: o `fallback` (ou o primeiro programa do canal que ainda tem vídeos) entra no lugar | Troque as fontes do programa em `data/channels/` ([curadoria](CURADORIA.md)) |
| Deploy falha com "nothing playable" | Um canal inteiro, `fallback` incluído, ficou sem vídeo tocável | Troque as fontes desse canal em `data/channels/` |
| `grade:sync` dá `403 quotaExceeded` | Cota diária esgotada | Espere a virada do dia (horário do Pacífico) |
| `grade:sync` dá `400 keyInvalid` ou `403 accessNotConfigured` | Chave errada ou API não ativada | Passo 2, itens 2–4 |
| Página do Pages dá 404 | Repositório privado ou fonte do Pages errada | Passo 1 |
| Player mostra "configuração do site" (erro 153) | O navegador não enviou o `Referer` | Não remova o `<meta name="referrer">` do `index.html` |
| "Criar canal" não importa playlist | `VITE_WORKER_URL` vazio ou origem não permitida | Passo 4, itens 3 e 7 |
| Worker responde 403 no navegador | A origem do site não está em `ALLOWED_ORIGINS` (ou o pedido veio de outro site) | Ajuste e rode `npm run worker:deploy` |
| Worker responde 429 ou 503 com `Retry-After` | Limite por IP ou orçamento diário de cota do YouTube esgotado | Espere: o orçamento renova à meia-noite do horário do Pacífico |
| Worker responde 501 em `/resolve` | Falta o secret `YOUTUBE_API_KEY` no Worker | Passo 4, item 4 |
| Relatos não viram issue sozinhos | Worker sem `GITHUB_TOKEN` (o app oferece então uma issue pré-preenchida no GitHub) | Passo 5 |

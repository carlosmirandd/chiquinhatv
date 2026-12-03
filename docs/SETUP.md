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
> e do Worker. O arquivo `.env` local está no `.gitignore`.

---

## 1. Publicar o repositório e ligar o GitHub Pages

1. O repositório foi criado **privado**. O GitHub Pages gratuito exige repositório **público**: em
   **Settings → General → Danger Zone → Change repository visibility → Public**. Só faça isso quando quiser
   mostrar o projeto.
2. Em **Settings → Pages → Build and deployment → Source**, escolha **GitHub Actions**.
3. A URL será `https://carlosmirandd.github.io/chiquinhatv/`.

## 2. Chave da YouTube Data API (Google Cloud)

1. Acesse <https://console.cloud.google.com/> e crie um projeto, por exemplo `chiquinhatv`.
2. Vá em **APIs e serviços → Biblioteca**, procure **YouTube Data API v3** e clique em **Ativar**.
3. Vá em **APIs e serviços → Credenciais → Criar credenciais → Chave de API**.
4. Clique na chave criada e em **Restrições de API** marque **Restringir chave → YouTube Data API v3**. Em
   *Restrições de aplicativo* deixe **Nenhuma**: a chave é usada só por servidores (GitHub Actions e Worker), onde
   restrição por site/IP não funciona. Salve.
5. A cota grátis é de **10.000 unidades por dia**. A sincronização semanal da grade usa poucas dezenas (1 unidade
   a cada 50 vídeos). Se quiser, crie um alerta de cota em **IAM e administrador → Cotas**.

Agora coloque a chave em dois lugares:

- **GitHub:** **Settings → Secrets and variables → Actions → New repository secret**
  - Nome: `YOUTUBE_API_KEY` · Valor: a chave.
- **Na sua máquina** (para rodar localmente): copie `.env.example` para `.env` e preencha `YOUTUBE_API_KEY=`.

Teste local:

```powershell
npm install
npm run grade:sync
npm run grade:build
npm run dev
```

> Sem chave, dá para rodar localmente com `npm run grade:probe`: ele abre `http://127.0.0.1:5199`, você clica em
> **Start** e ele lê títulos e durações pelo player oficial. Serve para desenvolvimento, não para o deploy.

## 3. Primeiro deploy

1. Em **Actions → Deploy → Run workflow** (ou faça um push na `main`).
2. O workflow roda `grade:sync` com a chave, gera a grade, compila e publica no Pages.
3. Ele também roda **toda segunda-feira**. Isso mantém os dados do YouTube com menos de 30 dias, como a política
   da API exige.

## 4. Cloudflare Worker

O Worker guarda a chave da API e expõe só endpoints específicos (`/time`, `/resolve`, `/videos`, `/report`).
Não é um proxy aberto do YouTube.

1. Crie uma conta grátis em <https://dash.cloudflare.com/sign-up>.
2. No terminal, dentro do projeto:

```powershell
npx wrangler login
```

3. Abra `worker/wrangler.toml` e ajuste as variáveis em `[vars]`:
   - `ALLOWED_ORIGINS` = `https://carlosmirandd.github.io,http://localhost:5173`
   - `GITHUB_REPO` = `carlosmirandd/chiquinhatv`
   - `GRADE_URL` = `https://carlosmirandd.github.io/chiquinhatv/grade.json`
4. Cadastre a chave do YouTube como *secret* do Worker (ele pergunta o valor; cole a mesma chave do passo 2):

```powershell
npx wrangler secret put YOUTUBE_API_KEY --config worker/wrangler.toml
```

5. Publique:

```powershell
npm run worker:deploy
```

   No fim aparece a URL, algo como `https://chiquinhatv.<seu-subdominio>.workers.dev`.
6. Teste: abra `https://chiquinhatv.<seu-subdominio>.workers.dev/time`. Deve responder `{"now": ...}`.
7. Conecte o site ao Worker: **GitHub → Settings → Secrets and variables → Actions → aba Variables → New
   repository variable**
   - Nome: `VITE_WORKER_URL` · Valor: a URL do Worker (sem `/` no final).
8. Rode o deploy de novo (passo 3). Agora "Criar canal" importa playlists, o relógio é sincronizado pelo Worker e
   "Reportar problema" chega até você.

Localmente, para usar o Worker no `npm run dev`, coloque `VITE_WORKER_URL=` no `.env`.

## 5. Token do GitHub para o Worker (issues automáticas)

Com ele, o cron semanal do Worker abre a issue **"Vídeos indisponíveis na grade"** quando um vídeo sai do ar, e os
relatos de "Reportar problema" viram issues.

1. GitHub → foto → **Settings → Developer settings → Personal access tokens → Fine-grained tokens → Generate new
   token**.
2. *Repository access*: **Only select repositories → chiquinhatv**.
3. *Permissions → Repository permissions → Issues*: **Read and write**. Nada mais.
4. Gere, copie e cadastre no Worker:

```powershell
npx wrangler secret put GITHUB_TOKEN --config worker/wrangler.toml
```

5. (Opcional) Crie os labels `grade` e `relato` em **Issues → Labels**.

## 6. Deploy automático do Worker (opcional)

1. Cloudflare → **My Profile → API Tokens → Create Token → modelo "Edit Cloudflare Workers"**.
2. No GitHub, crie os *secrets* `CLOUDFLARE_API_TOKEN` (o token) e `CLOUDFLARE_ACCOUNT_ID` (no painel da
   Cloudflare, em **Workers & Pages → Account ID**).
3. A cada push que mexer em `worker/`, o workflow **Worker** publica sozinho. Os *secrets* do Worker (passos 4 e 5)
   continuam valendo.

## 7. Modo infantil e Google (opcional, recomendado)

A área infantil fica em `/kids/` para poder ser marcada como **direcionada a crianças**:

1. Adicione o site no [Google Search Console](https://search.google.com/search-console) (propriedade de prefixo de
   URL `https://carlosmirandd.github.io/chiquinhatv/`).
2. Em <https://search.google.com/search-console/coppa>, marque `https://carlosmirandd.github.io/chiquinhatv/kids/`
   como *child-directed*.

## 8. Domínio próprio (opcional)

Para usar um domínio como `chiquinha.tv`: **Settings → Pages → Custom domain**, configure o DNS como o GitHub
indicar e atualize `ALLOWED_ORIGINS` e `GRADE_URL` no `worker/wrangler.toml` (e rode `npm run worker:deploy`).

## Problemas comuns

| Sintoma | Causa provável | Solução |
| --- | --- | --- |
| Deploy falha com "data/metadata.json not found" | Falta o secret `YOUTUBE_API_KEY` | Passo 2 |
| `grade:sync` dá `403 quotaExceeded` | Cota diária esgotada | Espere a virada do dia (horário do Pacífico) |
| `grade:sync` dá `400 keyInvalid` | Chave errada ou API não ativada | Passo 2, itens 2–4 |
| Player mostra "configuração do site" (erro 153) | O navegador não enviou o `Referer` | Não remova o `<meta name="referrer">` do `index.html` |
| "Criar canal" não importa playlist | `VITE_WORKER_URL` vazio ou origem não permitida | Passo 4, itens 3 e 7 |
| Worker responde 403 no navegador | A origem do site não está em `ALLOWED_ORIGINS` | Ajuste e rode `npm run worker:deploy` |

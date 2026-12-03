# ChiquinhaTV Worker

O backend da ChiquinhaTV é um único [Cloudflare Worker](https://developers.cloudflare.com/workers/) em TypeScript,
sem dependências. É o **único lugar que guarda chaves**: a chave da YouTube Data API e o token do GitHub nunca chegam
ao navegador. O site funciona sem ele. Com ele, quatro recursos são ligados:

- **relógio compartilhado** (`/time`): todo mundo vê o mesmo programa no mesmo segundo, mesmo com o relógio do
  aparelho errado;
- **"Criar canal"** (`/resolve`, `/videos`): importar playlists, vídeos e canais do YouTube com título, duração e
  disponibilidade;
- **"Reportar um problema"** (`/report`): o relato vira uma issue no GitHub, sem conta e sem dado pessoal;
- **revalidação semanal** (cron): toda segunda-feira ele confere a grade publicada, mantém a issue
  **"Vídeos indisponíveis na grade"** atualizada e dispara o Deploy do site quando o agendamento semanal não rodou
  (o GitHub desliga agendamentos depois de 60 dias sem commits).

> **English summary.** A dependency-free Cloudflare Worker that keeps the API keys away from the browser. It serves
> a shared clock (`GET /time`), YouTube lookups for the channel builder (`GET /resolve`, `GET /videos`, validated,
> rate limited and cached for 6 h), anonymous problem reports that become GitHub issues (`POST /report`, 5 per hour per
> IP, no IP or personal data stored), and a weekly cron (Mondays 09:00 UTC) that re-checks every video of the
> published grade and opens, updates or closes one GitHub issue. Configure it in `wrangler.toml` (`[vars]`) and with
> two secrets (`YOUTUBE_API_KEY`, `GITHUB_TOKEN`); see [Setup](#configuração) and [Local development](#desenvolvimento-local).

## Rotas

| Método e rota           | Para quê                                                                | Cache                  | Limite por IP                     |
| ----------------------- | ----------------------------------------------------------------------- | ---------------------- | --------------------------------- |
| `GET /`                 | Saúde: `{ok, version, features}`                                        | não                    | sem limite                        |
| `GET /time`             | Hora do servidor: `{now}` (epoch em ms)                                 | **nunca** (`no-store`) | 120/min                           |
| `GET /resolve?url=…`    | Playlist, vídeo, canal ou @handle → lista de vídeos com disponibilidade | 6 h                    | 120/min, e 20/min que gastam cota |
| `GET /videos?ids=a,b,c` | Disponibilidade de até 50 vídeos                                        | 6 h                    | 120/min, e 20/min que gastam cota |
| `POST /report`          | Relato de problema → issue (ou comentário) no GitHub                    | não                    | **5 por hora**                    |
| cron `0 9 * * MON`      | Revalida a grade publicada, sincroniza a issue e religa o Deploy se preciso | não                | —                                 |

Qualquer outra rota responde `404 {"error":"not-found"}`. Todas as respostas são JSON (menos o `204` do
`/report` e do preflight), com `X-Content-Type-Options: nosniff` e `Referrer-Policy: no-referrer`.

### `GET /`

```json
{ "ok": true, "version": "1.0.0", "features": { "resolve": true, "report": true } }
```

`features` diz ao app o que está configurado: `resolve` precisa de `YOUTUBE_API_KEY`; `report` precisa de
`GITHUB_TOKEN` e de um `GITHUB_REPO` válido. O app pode esconder "Reportar um problema" quando `report` for `false`.

### `GET /time`

```json
{ "now": 1764781200000 }
```

O app mede o tempo de ida e volta e corrige o próprio relógio. A resposta nunca é guardada em cache.

### `GET /resolve?url=<entrada>`

Aceita o que uma pessoa costuma copiar do YouTube:

| Entrada                                                                                                                      | Vira                                                              |
| ---------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------- |
| `youtube.com/watch?v=ID`, `youtu.be/ID`, `/embed/ID`, `/live/ID`, `youtube-nocookie.com/embed/ID`, ID solto (11 caracteres)  | vídeo                                                             |
| `youtube.com/playlist?list=PL…`, `music.youtube.com/playlist?list=…`, `music.youtube.com/browse/VLPL…`, ID de playlist solto | playlist                                                          |
| `watch?v=ID&list=PL…`                                                                                                        | a **playlist** (para um canal de TV, a playlist é a unidade útil) |
| `youtube.com/@handle`, `@handle`, `youtube.com/channel/UC…`, `UC…` solto                                                     | os envios do canal (playlist `UU…`)                               |
| `youtube.com/shorts/…`                                                                                                       | recusado: `shorts`                                                |
| mixes (`RD…`), "Gostei" (`LL`), "Assistir mais tarde" (`WL`), envios (`UL…`), fila de reprodução (`TL…`)                     | recusado: `unsupported-playlist` (a API não lê); com `watch?v=ID&list=…`, vale o vídeo |

```json
{
  "kind": "playlist",
  "id": "PLxxxxxxxxxxxxxxxx",
  "title": "Nome da playlist",
  "channelTitle": "Canal do criador",
  "videos": [
    {
      "id": "jfKfPfyJRdk",
      "title": "lofi hip hop radio",
      "duration": 0,
      "live": true,
      "ok": true,
      "channelTitle": "Lofi Girl"
    },
    {
      "id": "aaaaaaaaaaa",
      "title": "Episódio 1",
      "duration": 1260,
      "ok": true,
      "channelTitle": "Canal do criador"
    },
    { "id": "bbbbbbbbbbb", "title": "", "duration": 0, "ok": false, "reason": "not-embeddable" }
  ]
}
```

Uma playlist traz no máximo **200 vídeos** (4 páginas de 50), na ordem da playlist.

### `GET /videos?ids=<até 50 ids separados por vírgula>`

```json
{ "videos": [{ "id": "aaaaaaaaaaa", "title": "Episódio 1", "duration": 1260, "ok": true }] }
```

A resposta segue a ordem pedida (ids repetidos aparecem uma vez). Um vídeo que não existe vem com
`"ok": false, "reason": "not-found"`.

### Quando um vídeo não está disponível (`ok: false`)

As regras ficam em [`src/youtube.ts`](src/youtube.ts), o mesmo arquivo que `npm run grade:sync` usa no deploy. Assim o
Worker e a grade nunca discordam.

| `reason`         | Significa                                                                       |
| ---------------- | ------------------------------------------------------------------------------- |
| `not-found`      | O vídeo não existe mais (ou a API não o devolveu)                               |
| `private`        | Vídeo privado                                                                   |
| `upcoming`       | Estreia ou live agendada que ainda não começou                                  |
| `not-processed`  | Upload ainda em processamento, rejeitado ou com falha (uma live no ar é aceita) |
| `not-embeddable` | O criador não permite tocar fora do YouTube                                     |
| `region-blocked` | Bloqueado na região configurada em `REGION` (padrão `BR`)                       |
| `age-restricted` | Restrição de idade (`ytAgeRestricted`): o player incorporado não toca           |
| `no-duration`    | Vídeo gravado sem duração conhecida (a grade não consegue encaixá-lo)           |

Vídeos não listados (`unlisted`) são aceitos. Uma live que está no ar vem com `"live": true` e `duration: 0`.

### `POST /report`

```http
POST /report
Content-Type: application/json

{ "channelId": "lofi-estudo", "programId": "lofi_radio", "videoId": "jfKfPfyJRdk", "kind": "broken", "note": "travou no começo" }
```

| Campo       | Obrigatório | Regra                                                                                                     |
| ----------- | ----------- | --------------------------------------------------------------------------------------------------------- |
| `channelId` | sim         | id do canal (`kebab-case`, até 64) e precisa existir na grade publicada                                   |
| `kind`      | sim         | `broken` (vídeo não toca), `wrong-time` (horário errado), `inappropriate` (conteúdo impróprio) ou `other` |
| `programId` | não         | id do programa (`snake_case`)                                                                             |
| `videoId`   | não         | id de vídeo (11 caracteres)                                                                               |
| `note`      | não         | texto livre; é **limpo** antes de ir para o GitHub e cortado em 500 caracteres                            |

Resposta: `204` sem corpo. Campos desconhecidos são descartados. O corpo aceita no máximo 4 KB.

Relatos sobre a mesma coisa (mesmo tipo, canal e vídeo, ou programa) viram **comentários** na mesma issue aberta
(label `relato`), em vez de uma issue nova por pessoa.

### Códigos de erro

Erros respondem `{"error": "<código>"}`. Os `429` e `503` trazem `Retry-After` (em segundos).

| HTTP | Código                                                                                                  | Quando                                                                                           |
| ---- | ------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| 400  | `missing-url`                                                                                           | `/resolve` sem `?url=`                                                                           |
| 400  | `empty`, `invalid-url`, `not-youtube`, `unsupported-url`                                                | A entrada não é um link do YouTube que dê para usar                                              |
| 400  | `shorts`                                                                                                | Link de Shorts (não é material de TV)                                                            |
| 400  | `unsupported-playlist`                                                                                  | Mix, "Gostei" ou "Assistir mais tarde"                                                           |
| 400  | `missing-ids`, `invalid-ids`, `too-many-ids`                                                            | `/videos` sem ids, com id inválido ou com mais de 50                                             |
| 400  | `invalid-json`                                                                                          | Corpo do `/report` não é JSON                                                                    |
| 400  | `invalid-report`, `invalid-channel`, `invalid-program`, `invalid-video`, `invalid-kind`, `invalid-note` | Campo do `/report` inválido                                                                      |
| 403  | `origin-not-allowed`                                                                                    | O site que chamou não está em `ALLOWED_ORIGINS`                                                  |
| 403  | `playlist-private`                                                                                      | A playlist existe, mas é privada                                                                 |
| 404  | `not-found`                                                                                             | Rota desconhecida                                                                                |
| 404  | `video-not-found`, `playlist-not-found`, `channel-not-found`                                            | Não existe no YouTube                                                                            |
| 405  | `method-not-allowed`                                                                                    | Método errado (veja o cabeçalho `Allow`)                                                         |
| 413  | `payload-too-large`                                                                                     | Relato com mais de 4 KB                                                                          |
| 415  | `unsupported-media-type`                                                                                | `/report` sem `Content-Type: application/json`                                                   |
| 422  | `unknown-channel`                                                                                       | O canal do relato não existe na grade publicada (canais criados pelo usuário não são relatáveis) |
| 429  | `rate-limited`                                                                                          | Limite por IP atingido, ou orçamento diário de cota deste IP esgotado (`Retry-After` até a virada) |
| 500  | `internal-error`                                                                                        | Erro inesperado (registrado nos logs)                                                            |
| 501  | `youtube-not-configured`                                                                                | Falta o secret `YOUTUBE_API_KEY`                                                                 |
| 501  | `reports-not-configured`                                                                                | Falta o secret `GITHUB_TOKEN` ou o `GITHUB_REPO`                                                 |
| 502  | `upstream-error`                                                                                        | A YouTube Data API falhou                                                                        |
| 502  | `report-failed`                                                                                         | O GitHub recusou ou não respondeu                                                                |
| 503  | `quota-exceeded`                                                                                        | A cota diária do YouTube acabou, ou o orçamento diário do Worker; `Retry-After` até a meia-noite do Pacífico (ou 30 min) |

## Configuração

### Variáveis (`wrangler.toml` → `[vars]`)

Ficam no arquivo, porque não são segredo. Cada uma tem um comentário `>>> CHANGE` dizendo quando mudar.

| Variável          | Exemplo                                                  | Para quê                                                                                                                                                                                  |
| ----------------- | -------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ALLOWED_ORIGINS` | `https://carlosmirandd.github.io,http://localhost:5173`  | Sites que podem chamar a API pelo navegador. Aceita origem exata, porta curinga (`http://localhost:*`) e subdomínio curinga (`https://*.exemplo.com`). Origem fora da lista recebe `403`. |
| `GITHUB_REPO`     | `carlosmirandd/chiquinhatv`                              | Repositório (`dono/nome`) que recebe os relatos e a issue da revalidação                                                                                                                  |
| `GRADE_URL`       | `https://carlosmirandd.github.io/chiquinhatv/grade.json` | Grade publicada: o cron revalida, e o `/report` confere se o canal existe                                                                                                                 |
| `REGION`          | `BR`                                                     | País (ISO 3166-1) em que os vídeos precisam tocar                                                                                                                                         |

Chamadas sem cabeçalho `Origin` (curl, servidores) não passam pelo CORS. Para o navegador, só as origens da lista
recebem `Access-Control-Allow-Origin`, e o preflight `OPTIONS` responde `204`. Um pedido sem `Origin` que outro site
iniciou (`Sec-Fetch-Site: cross-site`/`same-site`, ou um `Referer` de site fora da lista) recebe
`403 origin-not-allowed` em `/resolve`, `/videos` e `/report`, para nenhum site gastar a cota com os visitantes dele.
curl, servidores, a barra de endereço e páginas da mesma origem continuam iguais.

### Secrets

Nunca vão para o arquivo nem para o git.

| Secret            | Obrigatório                           | Para quê                                                                                                      |
| ----------------- | ------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| `YOUTUBE_API_KEY` | para `/resolve`, `/videos` e o cron   | Chave da YouTube Data API v3 (a mesma do GitHub Actions; veja `docs/SETUP.md`, passo 2)                       |
| `GITHUB_TOKEN`    | para `/report`, a issue do cron e religar o Deploy | Token _fine-grained_ com acesso **só a este repositório** e permissões **Issues: Read and write** e **Actions: Read and write**, e nada mais |

```powershell
npx wrangler secret put YOUTUBE_API_KEY --config worker/wrangler.toml
npx wrangler secret put GITHUB_TOKEN --config worker/wrangler.toml
```

Sem `GITHUB_TOKEN`, `/report` responde `501` e o cron só registra o resultado nos logs.

### Limites por IP (bindings `[[ratelimits]]`)

O `wrangler.toml` declara três bindings do [Rate Limiting](https://developers.cloudflare.com/workers/runtime-apis/bindings/rate-limit/).
Eles contam por local da Cloudflare e são aproximados (no IPv6, todo limite conta por bloco /64). São opcionais: sem eles (ou se o binding falhar), o Worker usa
_token buckets_ em memória, por isolate.

| Binding           | Regra          | Conta                                                                                      |
| ----------------- | -------------- | ------------------------------------------------------------------------------------------ |
| `API_LIMITER`     | 120 por minuto | Toda chamada, menos `GET /`                                                                |
| `YOUTUBE_LIMITER` | 20 por minuto  | Só `/resolve` e `/videos` que **não** acharam a resposta no cache (são as que gastam cota) |
| `REPORT_LIMITER`  | 2 por minuto   | Rajadas de relatos                                                                         |

O teto de **5 relatos por hora** é aplicado no código, porque os bindings só contam janelas de 10 s ou 60 s: um
_token bucket_ em memória e um contador por hora no Cache API. O `namespace_id` só precisa ser único na sua conta.

O IP nunca é guardado: as chaves de limite são um SHA-256 do IP com um sal secreto (derivado dos secrets), cortado em
32 caracteres.

## Publicar

### Pela sua máquina

```powershell
npx wrangler login
npm run worker:deploy
```

A URL aparece no fim, algo como `https://chiquinhatv.<seu-subdominio>.workers.dev`. Depois, no GitHub, crie a
**variável** de Actions `VITE_WORKER_URL` com essa URL (sem `/` no fim) e rode o workflow **Deploy** para o site passar
a usar o Worker. O passo a passo completo está em [`docs/SETUP.md`](../docs/SETUP.md), passos 4 a 6.

### Pelo GitHub Actions

O workflow [`.github/workflows/worker.yml`](../.github/workflows/worker.yml) roda a cada push na `main` que mexa em
`worker/**` (ou manualmente, em **Actions → Worker → Run workflow**). Ele roda o typecheck e os testes do Worker e
publica com `cloudflare/wrangler-action`. Só faz algo se estes _secrets_ existirem no repositório:

| Secret do GitHub        | Onde conseguir                                                                      |
| ----------------------- | ----------------------------------------------------------------------------------- |
| `CLOUDFLARE_API_TOKEN`  | Cloudflare → **My Profile → API Tokens → Create Token → "Edit Cloudflare Workers"** |
| `CLOUDFLARE_ACCOUNT_ID` | Cloudflare → **Workers & Pages** → _Account ID_                                     |

Sem eles, o job é pulado com um aviso, e o CI continua verde. Os secrets do próprio Worker (`YOUTUBE_API_KEY`,
`GITHUB_TOKEN`) ficam na Cloudflare e valem para todos os deploys.

## Desenvolvimento local

1. Crie `worker/.dev.vars` (está no `.gitignore`) com os secrets que quiser testar:

   ```ini
   YOUTUBE_API_KEY=sua-chave
   # GITHUB_TOKEN=github_pat_...   (cuidado: relatos locais viram issues de verdade)
   ```

2. Suba o servidor em `http://localhost:8787`:

   ```powershell
   npm run worker:dev
   ```

3. Teste:

   ```powershell
   curl.exe http://localhost:8787/
   curl.exe http://localhost:8787/time
   curl.exe "http://localhost:8787/resolve?url=https://www.youtube.com/watch?v=jfKfPfyJRdk"
   curl.exe "http://localhost:8787/videos?ids=jfKfPfyJRdk"
   ```

4. Para o app usar o Worker local, coloque `VITE_WORKER_URL=http://localhost:8787` no `.env` da raiz e rode
   `npm run dev`.

5. Para disparar o cron na mão:

   ```powershell
   npx wrangler dev --config worker/wrangler.toml --test-scheduled
   curl.exe "http://localhost:8787/__scheduled?cron=0+9+*+*+MON"
   ```

   Com `GITHUB_TOKEN` no `.dev.vars`, isso mexe na issue real do repositório.

Checagens (as mesmas do CI):

```powershell
npx tsc --noEmit -p worker
npx vitest run worker
npx wrangler deploy --dry-run --outdir .wrangler/dry-run --config worker/wrangler.toml
```

Os testes rodam no Node (Vitest), sem `workerd`: os módulos são puros, e `index.test.ts` chama o `fetch` e o
`scheduled` do Worker com um `fetch` falso para o YouTube e o GitHub.

## Cota da YouTube Data API

Toda chamada `*.list` custa **1 unidade**, não importa quantos ids ela traga. A cota grátis é de **10.000 por dia**,
zerada à meia-noite do horário do Pacífico.

| Operação                            | Custo                                         |
| ----------------------------------- | --------------------------------------------- |
| `/videos` (até 50 ids)              | 1                                             |
| `/resolve` de um vídeo              | 1                                             |
| `/resolve` de uma playlist ou canal | 1 + 2 × ⌈vídeos/50⌉, **no máximo 9**          |
| Resposta vinda do cache             | 0                                             |
| Cron semanal                        | ⌈vídeos da grade/50⌉, no máximo 40            |
| `npm run grade:sync` (deploy)       | 1 + ⌈itens/50⌉ por playlist, mais ⌈vídeos/50⌉ |

O Worker registra as unidades gastas em cada chamada (evento `youtube-quota` nos logs) e controla um **orçamento
diário**: cada busca fora do cache reserva o pior caso (9 para playlist ou @handle, 1 para um vídeo, 1 a cada 50 ids)
e devolve o que não usou. `YOUTUBE_DAILY_BUDGET` (padrão 8000, sobrando o resto para o cron e o deploy) vale para
todo mundo; `YOUTUBE_DAILY_BUDGET_PER_IP` (padrão 1000) vale por IPv4 ou por bloco /64 de IPv6. Os dois zeram à
meia-noite do horário do Pacífico. O contador é o Durable Object `QUOTA` (`QuotaCounter`, SQLite, plano grátis); sem
ele, cada isolate conta sozinho. Se a cota do YouTube acabar mesmo assim, o Worker responde `503 quota-exceeded` sem
chamar a API, e o que já está em cache continua servindo.

## Cache

`/resolve` e `/videos` são guardados por **6 horas** em duas camadas: um LRU em memória (por isolate, 300 entradas) e
o [Cache API](https://developers.cloudflare.com/workers/runtime-apis/cache/) da Cloudflare (por data center). O
navegador pode reaproveitar a resposta por 10 minutos (`Cache-Control: private, max-age=600`). O cabeçalho
`X-Cache: HIT | MISS` mostra de onde ela veio. `/time` nunca é guardado.

> **Importante:** o Cache API não guarda nada em `*.workers.dev`. Nesse endereço só o cache em memória funciona,
> e ele dura enquanto o isolate existir. Para o cache de 6 h valer de verdade (e economizar cota), publique o Worker
> numa rota ou num domínio próprio da sua zona na Cloudflare, por exemplo `api.seudominio.com`, e atualize
> `VITE_WORKER_URL`. O contador de 5 relatos por hora também usa o Cache API.

A grade publicada (`GRADE_URL`), usada para validar relatos, fica 1 hora em cache. O cron sempre baixa uma cópia nova.

## Revalidação semanal (cron)

Toda **segunda-feira às 09:00 UTC** (06:00 em Brasília), uma hora antes do deploy semanal do site:

1. baixa a `GRADE_URL` (sem cache) e junta todos os vídeos dos canais oficiais (canais criados por usuários ficam
   de fora);
2. confere cada vídeo com `videos.list`, com as mesmas regras de cima. São até 2.000 vídeos por execução (40 chamadas),
   para caber no limite de 50 subrequisições do plano gratuito. Se a grade tiver mais, a cada semana entra uma janela
   diferente, e os vídeos que já estavam com problema são sempre reconferidos;
3. mantém **uma** issue, **"Vídeos indisponíveis na grade"** (label `grade`):
   - algo quebrou e não há issue aberta → abre uma, com uma tabela de canal, programa, vídeo e motivo, e um aviso
     quando um programa ficou sem nenhum vídeo tocável;
   - a issue já existe → atualiza o texto e comenta só quando aparecem problemas novos;
   - está tudo certo → comenta e fecha a issue.

Uma fonte `live` que não está mais no ar aparece com o motivo "A transmissão ao vivo acabou": troque o id pelo da
transmissão nova. Para corrigir os
outros, siga o roteiro da issue (tirar o vídeo com `exclude`, trocar a fonte) e rode o deploy.

## Privacidade e segurança

- O Worker **não guarda IP**, não usa cookies e não tem analytics. Os logs registram eventos (tipo de relato, canal,
  unidades de cota, erros), nunca IP, chave, token ou o texto dos relatos.
- O texto do relato é limpo antes de ir para o GitHub: e-mails, telefones, CPFs e outras sequências longas de números,
  links (inclusive os do YouTube, que aparecem como texto) e caracteres invisíveis são removidos, `@menções` são
  neutralizadas para não notificar ninguém, e referências como `#12`, `dono/repo#12` e `GH-12` são quebradas com um
  espaço invisível para não virarem link. O limite de tamanho do `/report` vale enquanto o corpo é lido, inclusive em
  envios *chunked*. Tudo que vem de fora (títulos, nomes, notas) é escapado no Markdown e aparece como texto, nunca como link,
  imagem ou HTML.
- A issue diz que o relato é anônimo e mostra só o que estava no ar: canal, programa, vídeo e horário.
- Não é um proxy aberto do YouTube. Só existem as rotas acima, as entradas são validadas por regex e parser de URL, os
  pedidos são limitados por IP e o navegador só aceita respostas para as origens permitidas.
- Chamadas ao GitHub usam `User-Agent: chiquinhatv-worker` e a versão de API `2022-11-28`. As chamadas ao YouTube
  usam `fields=` para trazer só o necessário. Mensagens de erro nunca incluem a chave nem a URL da API.
- Dados do YouTube ficam no cache por no máximo 6 horas, bem abaixo dos 30 dias que a política da API permite.

## Arquivos

| Arquivo                                  | O que tem                                                                                                                              |
| ---------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| [`src/index.ts`](src/index.ts)           | Entrada do Worker: roteamento, CORS, limites, cache, `/report` e o `scheduled`                                                         |
| [`src/youtube.ts`](src/youtube.ts)       | **Compartilhado com `scripts/sync-youtube.ts`**: parser de links, durações ISO 8601, regras de disponibilidade e o cliente da Data API |
| [`src/api.ts`](src/api.ts)               | `/resolve` e `/videos` sem HTTP (formatos de resposta e erros)                                                                         |
| [`src/http.ts`](src/http.ts)             | Origens permitidas, cabeçalhos CORS e respostas JSON                                                                                   |
| [`src/rateLimit.ts`](src/rateLimit.ts)   | Token bucket, janelas fixas e o hash do IP                                                                                             |
| [`src/cache.ts`](src/cache.ts)           | Cache em memória (LRU) + Cache API                                                                                                     |
| [`src/github.ts`](src/github.ts)         | Cliente mínimo das issues do GitHub                                                                                                    |
| [`src/report.ts`](src/report.ts)         | Validação, limpeza e texto dos relatos                                                                                                 |
| [`src/grade.ts`](src/grade.ts)           | Leitura da grade publicada e texto da issue de revalidação                                                                             |
| [`src/revalidate.ts`](src/revalidate.ts) | O job semanal                                                                                                                          |
| [`src/markdown.ts`](src/markdown.ts)     | Escape de Markdown e datas                                                                                                             |
| `src/*.test.ts`                          | Testes (Vitest, ambiente Node)                                                                                                         |

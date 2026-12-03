# Curadoria: como montar um canal

Cada canal é um arquivo em `data/channels/<número>-<id>.json`. O arquivo guarda **só curadoria**: nomes, horários e
IDs de playlists e vídeos do YouTube. Títulos, durações e disponibilidade dos vídeos vêm da API do YouTube na hora do
deploy (`npm run grade:sync`) e nunca vão para o git (a política do YouTube limita esses dados a 30 dias).

## Exemplo

```jsonc
{
  "id": "ciencia-curiosa",            // kebab-case, único
  "number": 302,                      // infantil 101–199 · tecnologia 201–299 · ciência 301–399 · música 401–499
  "name": { "pt": "Ciência Curiosa", "en": "Curious Science" },
  "description": { "pt": "…", "en": "…" },
  "lang": "pt",                       // pt | en | multi
  "category": "science",              // kids | tech | science | music
  "timezone": "America/Sao_Paulo",    // fuso IANA em que a grade é escrita
  "tags": ["calm"],                   // kids · calm · tea · bedtime · live
  "fallback": "cc_docs",              // programa que preenche qualquer buraco da grade
  "schedule": [
    { "days": "weekdays", "start": "06:00", "end": "12:00", "program": "cc_manha" },
    { "days": "weekdays", "start": "12:00", "end": "24:00", "program": "cc_docs" },
    { "days": "weekend",  "start": "00:00", "end": "24:00", "program": "cc_docs" }
  ],
  "programs": {
    "cc_manha": {
      "title": { "pt": "Manhã Curiosa", "en": "Curious Morning" },
      "description": { "pt": "…", "en": "…" },
      "creator": "Nome do canal no YouTube",
      "creatorUrl": "https://www.youtube.com/@canal",
      "sources": [
        { "type": "playlist", "id": "PLxxxxxxxxxxxxxxxx", "title": "nome da playlist (anotação)" },
        { "type": "video", "id": "dQw4w9WgXcQ" }
      ],
      "filter": { "minSeconds": 120, "maxSeconds": 3600 },  // descarta Shorts, teasers e vídeos longos demais
      "exclude": ["IDdeUmVideo"]                            // tira um vídeo específico de uma playlist
    }
  }
}
```

## Regras que o `npm run grade:check` valida

- `id` e `number` únicos. IDs de programa (`snake_case`) únicos no projeto inteiro: use um prefixo do canal (`cc_`).
- Blocos não cruzam a meia-noite: termine em `24:00` e recomece em `00:00`.
- Os blocos de cada dia devem cobrir as 24 h. Buracos **e sobreposições** são avisados por dia da semana (dias com o
  mesmo problema aparecem juntos). Se sobrar buraco, o `fallback` preenche.
- IDs válidos: fontes `video` e `live` com o ID de 11 caracteres do vídeo; `playlist` com um ID de playlist de
  verdade (12–64 caracteres). Um pedaço de URL colado por engano reprova no CI.
- `filter.maxSeconds` é `0` (sem limite) ou pelo menos `minSeconds`.
- Fonte `video` ou `live` que não aparece em `metadata.json` gera aviso. Uma `live` cuja transmissão terminou fica de
  fora da grade, com aviso no `grade:sync` e no build: troque pelo ID da transmissão atual do canal.
- Todo programa precisa de pelo menos uma fonte. Depois do `grade:sync`, um programa sem nenhum vídeo tocável gera
  **aviso** (a grade usa o `fallback` no lugar dele); o build só falha se um canal inteiro ficar sem nada tocável.
- Fuso horário IANA válido.

## Critérios de curadoria

- **Só conteúdo que permite incorporação** (o `grade:sync` descarta o que não permite: vídeo privado, removido,
  bloqueado no Brasil ou com restrição de idade).
- **Cuidado com a incorporação restrita por domínio.** Algumas marcas infantis grandes e algumas gravadoras só
  liberam o player em sites aprovados por elas. A Data API e o oEmbed dizem que o vídeo é incorporável, mas o player
  devolve o erro 150 em qualquer outro domínio, e o `grade:sync` não tem como perceber. Antes de adicionar um canal
  novo, rode o `npm run grade:probe` (abaixo): ele toca cada vídeo no player oficial e marca esses casos com
  `reason: "embed-150"`. Se o problema é do dono inteiro, troque a fonte; se são só alguns vídeos de uma playlist,
  coloque os IDs em `exclude`.
- **Canais oficiais dos criadores**, nunca reuploads.
- **Infantil:** ritmo calmo, sem gritos, sem cortes frenéticos e sem *unboxing*/publicidade disfarçada. O modo
  infantil mostra a atribuição só em texto (título, "Vídeo do YouTube" e criador), sem link para fora, então todo
  programa de canal infantil precisa do `creator` preenchido. Para os canais
  com a tag `calm`/`tea`: poucos estímulos, transições suaves, volume estável e nada de flashes.
- **Hora de dormir (`bedtime`):** cantigas e sons suaves, sem vozes agitadas. É para onde o modo infantil muda no
  "desacelerar".
- Prefira playlists grandes (≥ 2 h de conteúdo por programa) para o dia não repetir.

## Fluxo

```bash
npm run grade:check          # valida a curadoria (não precisa de chave)
npm run grade:sync           # busca títulos/durações na YouTube Data API (YOUTUBE_API_KEY no .env)
npm run grade:probe          # alternativa sem chave, local: lê pelo player oficial em http://127.0.0.1:5199
npm run grade:build          # gera public/grade.json
npm run dev
```

O deploy semanal do GitHub Actions roda `grade:sync` + `grade:build` sozinho. O cron do Worker revalida os vídeos
toda segunda-feira e abre uma issue quando algum sai do ar.

### Testando a incorporação com o `grade:probe`

```bash
npm run grade:probe            # abre http://127.0.0.1:5199; clique em "Start"
npm run grade:probe -- --all   # confere tudo de novo (o padrão pula o que foi visto há menos de 30 dias)
```

- Dá para acelerar com `?workers=4&max=20` na URL (quatro players em paralelo, até 20 vídeos por playlist).
- Deixe a janela visível e grande: o navegador desacelera iframes fora da tela, e o player só toca com pelo menos
  metade visível. Os resultados são salvos aos poucos em `data/metadata.json`, então dá para parar e continuar.
- No fim, os vídeos com `✗` e `(embed-150)` no log são os que o player oficial recusa fora do site do dono.
- O probe é só para desenvolvimento. Em produção quem manda é o `grade:sync`, que também confere região e idade.

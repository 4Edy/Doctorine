# Tradução dos textos clínicos (P8)

Os textos do DDInter (descrição, mecanismo, manejo, alimento, doença) estão em inglês. Este módulo
os leva ao português **uma vez por texto distinto**, com um status visível de revisão, sem nunca
traduzir nome de fármaco. Decisões: [ADR 0007](adr/0007-traducao.md). Código: `pipeline/traducao`.

## O que entra

`extrair` lê as saídas processadas do P5 (`ddinter-site`, `ddinter-manejo`, mais os nomes de
`ddinter` e `ddinter-pares`) e junta em **unidades**: cada texto em inglês, com espaços
normalizados, vira uma unidade com `id` = 16 primeiros caracteres do SHA-256. Texto igual em lugares
diferentes (muito comum no manejo) é uma unidade só, com todos os `usos` guardados.

| Tipo                                            | Origem                                                                         |
| ----------------------------------------------- | ------------------------------------------------------------------------------ |
| `interacao`                                     | `textos-interacao` (ou a descrição da página, se a exportação não tem o texto) |
| `manejo`                                        | `textos-manejo`                                                                |
| `alimento-mecanismo` / `-interacao` / `-manejo` | `alimentos`                                                                    |
| `doenca`                                        | `doencas`                                                                      |

Fora do escopo por enquanto: referências (citações, ficam como vieram), nomes de alimentos e de
doenças (termos curtos, melhor tratados como vocabulário no P9) e a duplicidade terapêutica.

A **prioridade** da unidade é a do uso mais grave (Major, Moderate, Minor, Unknown). Rascunho e
revisão seguem essa ordem.

## Nomes de fármacos

Antes de traduzir, cada nome de fármaco conhecido (os 2,3 mil do DDInter, mais longo primeiro,
palavra inteira, sem diferenciar maiúsculas) vira um marcador `[[F1]]`, `[[F2]]`... A tradução tem
de devolver **os mesmos marcadores, na mesma quantidade**; senão é rejeitada. O nome em português
vem do mapeamento (P7), nunca da tradução: `mostrar <id>` restaura os nomes usando
`data/traducao/nomes-pt.json` (`{"DDInter123": "nome"}`, opcional) e, sem ele, mostra o nome como
estava no inglês. Ligar isso ao mapeamento do P7 dentro da base fica para o P9/P10.

A tradução é guardada **com os marcadores**.

## Glossário

`data/traducao/glossario.json` (versionado): 136 termos propostos (desfechos, farmacocinética,
classes, alimentos). Cada termo tem `en`, `pt`, formas aceitas em português e `status`
(`proposto` ou `aprovado`). Se o termo aparece no inglês e a tradução não usa nenhuma forma aceita,
o resultado é **aviso** (proposto) ou **erro** (aprovado). Todos começam `proposto`: aprovar o
glossário é decisão da farmacêutica e vai para a ferramenta do P9.

## Memória de tradução e status

`data/traducao/memoria.jsonl` guarda eventos que só crescem; o estado de um texto é o último evento
e os anteriores são o histórico de versões.

| Status         | Quem gera                       | Significa                               |
| -------------- | ------------------------------- | --------------------------------------- |
| `nao-revisado` | rascunho (IA ou lote importado) | tradução automática, sem revisão humana |
| `revisado`     | pessoa                          | aprovada como estava                    |
| `corrigido`    | pessoa                          | corrigida (texto diferente do anterior) |

Regras testadas: rascunho entra sempre como `nao-revisado`; `revisado` e `corrigido` só vêm de
pessoa; rascunho novo **nunca sobrescreve** texto revisado ou corrigido; texto sem tradução não
tem status (aparece como "sem tradução" e o app mostra o inglês com selo). Se o inglês muda na
fonte, o `id` muda: a tradução antiga fica órfã (o `status` avisa) e o texto novo volta à fila.

## Como usar

```bash
pnpm pipeline:traducao status                # situação por gravidade
pnpm pipeline:traducao extrair               # lista as unidades em data/processed/traducao/<versão>/
pnpm pipeline:traducao exportar --lote 20    # grava data/traducao/lotes/lote-0001.json (mais grave primeiro)
pnpm pipeline:traducao importar resposta.json --modelo chat   # valida e grava
pnpm pipeline:traducao rascunhar --limite 200                 # pela API (ANTHROPIC_API_KEY)
pnpm pipeline:traducao validar               # confere a memória inteira (sai com 1 se houver erro)
pnpm pipeline:traducao validar --avisos      # idem, e lista os textos com aviso em data/traducao/avisos.md
pnpm pipeline:traducao mostrar <id>          # texto, histórico e nomes restaurados
```

### Por padrão de frase (o caminho mais rápido)

Quase todo texto do DDInter é um modelo com nomes de fármaco no meio. Depois que os nomes viram
marcadores, textos que só diferem nos nomes ficam idênticos: um **padrão**. Traduz-se o padrão uma
vez e a tradução vale para todos os textos dele.

```bash
pnpm pipeline:traducao padroes                          # mede (grava data/traducao/padroes.md)
pnpm pipeline:traducao exportar --padroes --lote 40 --limite 400   # 10 lotes de padrões
pnpm pipeline:traducao importar resposta.json --modelo chat
```

- O id de um padrão é o hash do texto com marcadores (se o texto não tem nome de fármaco, é o
  próprio id do texto). `exportar --padroes` ordena por gravidade e, dentro dela, pelos padrões que
  cobrem mais textos; cada item traz `n`, quantos textos a tradução vai cobrir.
- `importar` reconhece sozinho o id de padrão: valida **uma vez** contra o padrão (mesmas regras:
  marcadores, glossário) e grava a mesma tradução, como `nao-revisado`, em todos os textos dele.
  Tradução que reprova não é gravada em nenhum. Texto já `revisado` ou `corrigido` nunca é
  sobrescrito; rascunho anterior é substituído (a memória guarda a versão antiga), para o padrão
  ficar uniforme.
- Cada lote sai em dois arquivos: `lote-NNNN.json` (registro) e `lote-NNNN.txt`, que já tem
  instruções, glossário e itens e é só colar no chat. Peça a resposta em JSON, sem texto fora dele;
  se o chat cortar a resposta no meio, peça "continue a partir do item X" ou use `--lote` menor.
- Na revisão (P9), revisar um padrão revisa todos os textos dele: vale revisar por padrão, não por
  texto. Hoje a memória guarda uma tradução por texto; o agrupamento sai de `agruparPorPadrao`.
- O relatório `padroes` também estima o ganho de ir além, traduzindo frase a frase (útil para os
  textos de manejo, que são parágrafos). A estimativa só decide se vale; a tradução por frase não
  existe ainda.

### Os dois caminhos para o rascunho

Os dois usam a mesma validação:

1. **Lote por arquivo (sem custo de API):** `exportar` gera um JSON com as regras, os termos do
   glossário que aparecem e os itens (`i`, `id`, `en` já com marcadores), mais o `.txt` para colar.
   Quem traduz (por exemplo, um chat) devolve `[{"id": "...", "pt": "..."}]` ou `{"itens": [...]}`
   e `importar` liga **só pelo `id`** (as regras do lote em arquivo já pedem a resposta por `id`).
2. **API:** `rascunhar` manda lotes (padrão 20 textos) a uma API de modelo, grava cada lote ao
   terminar (pode interromper e retomar) e, em 429 ou 5xx, espera e tenta de novo (10, 20, 40 e 80 s)
   antes de parar sem insistir. Rode primeiro com `--limite 40` e confira a amostra.

### Sozinho, com várias chaves (ligar e esquecer)

`rascunhar` troca de chave e de modelo sozinho. Cada par chave × modelo tem cota própria nos planos
gratuitos: quando um bate o limite, o próximo assume o mesmo lote; o que bateu volta quando o
bloqueio vence.

1. **Pegar as chaves:** entre no Google AI Studio (`aistudio.google.com/apikey`) com cada conta
   Gmail e crie uma chave de API. Cada conta tem um projeto próprio, e a cota é por projeto: duas
   chaves da **mesma** conta dividem a mesma cota, então o ganho vem de contas diferentes.
2. **Onde colocar:** em `data/traducao/chaves.txt`, uma chave por linha (linha com `#` é
   comentário). O arquivo está no `.gitignore`, porque o repositório é público: **nunca** versione
   chave. Alternativa: a variável `GEMINI_API_KEY` com várias chaves separadas por vírgula, ou
   `--chaves <arquivo>` para outro caminho.
3. **Rodar** (modelos separados por vírgula; confira os nomes no AI Studio, eles mudam):

```powershell
pnpm pipeline:traducao rascunhar --provedor gemini --modelo "modelo-a,modelo-b" --padroes --lote 40 --ate-acabar --ate-nivel Major
```

- `--modelo`: vírgula entre os nomes, sem espaço depois dela, ou a lista entre aspas, como acima.
  (O PowerShell transforma `a, b` em um único argumento `a b`; o comando já separa nos dois casos,
  mas as aspas evitam surpresa.) Modelo que a API não aceita (nome errado, sem acesso) sai do
  rodízio com qualquer chave e a execução segue com os outros; se nenhum for aceito, ela para na
  hora dizendo isso.
- `--padroes`: um item por padrão de frase (menos chamadas); sem ele, um item por texto.
- `--ate-acabar`: não para no limite. Com limite por minuto, troca de chave; com o limite do dia
  em todas, espera (confere de novo a cada 30 min) e continua. Sem ele, a execução para no limite do
  dia e diz por quê; limite curto (por minuto) ela espera. Não combina com `--limite`.
- `--ate-nivel Major|Moderate|Minor`: só até esta gravidade. Comece por `Major`.
- Chave recusada pela API (401, 403, "API key not valid") sai do rodízio; se todas forem recusadas,
  a execução termina com erro. Falha de rede repetida bloqueia a chave por alguns minutos. Um lote
  cuja resposta não é JSON é descartado e volta na próxima execução; o que foi rejeitado volta em
  uma segunda passada e não insiste.
- Resposta vazia, cortada por tamanho ou que não é JSON (a API devolve 200, mas sem texto
  aproveitável: lote grande demais, filtro de segurança em texto clínico) é problema do lote, não da
  chave: o log mostra o motivo que a API deu (`MAX_TOKENS`, `SAFETY`...), o lote é dividido ao meio e
  cada metade é tentada de novo, até isolar o item que a API não traduz. Esse item continua
  pendente (o log mostra o id e o início do texto), não é tentado de novo nesta execução e pode
  ser traduzido pelo chat com `exportar --padroes`. Quem vê muitas divisões pode usar `--lote` menor.
- Cada lote é gravado ao terminar: pode interromper (Ctrl+C) e retomar quando quiser; `status`
  mostra o avanço. Nenhuma chave aparece na tela, só "chave 2 · modelo".
- O computador precisa ficar ligado e sem suspender enquanto roda (no Windows, ajuste o plano de
  energia).

### Sem plano pago

`rascunhar` aceita `--provedor anthropic` (padrão), `gemini` e qualquer API no formato
"chat/completions": `groq`, `cerebras`, `openrouter`, `github`, `mistral`, `openai` (ou `--url` para
outra). Fora da Anthropic, `--modelo` é obrigatório (os modelos gratuitos mudam de nome e de limite
com frequência; veja a lista no painel do provedor). A chave vem de `GEMINI_API_KEY` (Gemini),
`ANTHROPIC_API_KEY` (Anthropic) ou `LLM_API_KEY` (os demais), ou de outra variável por `--chave-env`.

```powershell
$env:GEMINI_API_KEY = "sua-chave"
pnpm pipeline:traducao rascunhar --provedor gemini --modelo <modelo> --limite 40 --pausa 13000
```

Planos gratuitos limitam pedidos por minuto e por dia: `--pausa` espaça os lotes e, ao bater o limite
do dia, a execução para com o progresso salvo; é só rodar de novo no dia seguinte. Pelo menos uma
fonte (OpenRouter, setembro de 2026) lista os limites gratuitos de Google AI Studio, Groq, Cerebras,
OpenRouter e GitHub Models, mas eles mudam: confira no painel de cada um. O texto enviado é público
(DDInter), então a política de uso de dados dos planos gratuitos não é um problema aqui.

**Qualidade:** a validação garante nomes de fármacos preservados e glossário, mas **não** garante a
correção clínica. Modelos gratuitos menores erram mais; teste com `--limite 40`, leia o resultado
(`mostrar <id>`) e use o modelo mais forte que o plano permitir. Em qualquer caso, tudo continua
`nao-revisado` até a revisão do P9. Também funciona colar os lotes de `exportar` em um chat gratuito
(use `--lote 40` para menos idas e vindas) e importar a resposta.

Tradução que falha na validação **não é gravada**; volta a ser pendente e aparece no resumo da
execução. Avisos (glossário proposto, proporção de tamanho) são gravados.

## Revisão pelo app (P9)

A farmacêutica revisa **dentro do app**; o pipeline só entrega e recebe arquivos. A memória de
tradução continua só no computador de quem roda o pipeline (está no `.gitignore`).

```
pnpm pipeline:traducao exportar-revisao [--ate-nivel Major] [--limite 200]
pnpm pipeline:traducao importar-revisao caminho/revisoes.json
```

1. `exportar-revisao` grava `data/traducao/revisao/pacote-NNNN.json`: os textos traduzidos e ainda
   `nao-revisado`, em ordem (gravidade; dentro dela, os com aviso da validação primeiro). Os nomes
   de fármaco já vêm escritos, sem `[[F1]]`; o item traz o mapa `nomes` para a volta e `seq`, a
   versão da tradução naquele momento.
2. No app, para cada texto ela escolhe **aprovar** (vira `revisado`), **corrigir** (escreve o texto
   novo; vira `corrigido`) ou **pular** (nada muda). O app devolve `revisoes.json`.
3. `importar-revisao` confere o arquivo (formato em `@doctorine/revisao`), volta os nomes para
   marcadores e roda a mesma validação do rascunho: correção que perdeu ou trocou um nome de
   fármaco, ou o termo do glossário aprovado, é **rejeitada** e o texto continua não revisado.
   Grava `revisor` e `nota` no evento da memória.
4. Se a tradução mudou desde a exportação (`seq` diferente), a decisão vira **conflito** e não vale;
   o texto volta no próximo pacote. Por isso importar o mesmo arquivo duas vezes não duplica nada.

Fica para depois: revisar por padrão de frase (hoje é por texto), aprovar o glossário e a tela do
app (entra com o P13).

## Limites

- Nada disto foi executado contra os dados reais (o clone do repositório não tem `data/processed`):
  o número de unidades e a taxa de rejeição só saem do primeiro `extrair` e do primeiro lote.
- A detecção de nomes só reconhece nomes que existem nas listas do DDInter. Um fármaco citado por
  outro nome (sinônimo, classe) fica como texto comum, e é por isso que o glossário e a revisão
  existem.
- Nome muito comum em inglês (por exemplo, `Iron`, `Insulin`) também vira marcador: é inofensivo
  (volta como estava ou como o mapeamento diz), mas o rascunho vê `[[F1]]` no lugar da palavra.
- A tradução por IA é rascunho. Ela não vira dado clínico confiável antes da revisão: a meta do
  plano é revisar todas as interações graves antes de qualquer uso real (o `status` mostra esse
  número) e uma amostra de 50 textos com taxa de erro registrada.

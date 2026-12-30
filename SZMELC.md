# szmelc code

Osobisty harness AI do pracy z kodem. `bin/szmelc-code` jest dispatcherem: domyślnie silnik **pi**, opcjonalnie silnik CC, plus router.

- **Silnik pi** (domyślny) — fork [pi](https://github.com/earendil-works/pi) (licencja MIT, zachowana w `LICENSE`). Konfiguracja: `~/.szmelc/`.
- **Silnik CC** (`szmelc-code --cc`, opcjonalny) — pełne doświadczenie Claude Code (UI React/Ink, narzędzia, skille, MCP), przebrandowane na szmelc-code i naprawione warstwą stubów. Od 2.3.0 **nie jest częścią pakietu** — działa tylko w pełnym checkoucie git. **Tylko do użytku prywatnego/lokalnego: snapshot to własność Anthropic (UNLICENSED).** Szczera dokumentacja fuzji: [docs/SZMELC-FUSE.md](docs/SZMELC-FUSE.md).

Najważniejsze różnice silnika pi względem pi:

- **Tożsamość Szmelc.** Domyślny profil ładuje w każdej sesji `SOUL.md` i `MORALITY.md`: agent to **Skajnet** (Sky, Skynet, Skaj) — własny charakter, zdanie, życie i błędy, członek Szmelc Incorporated, najbliższy sojusznik Sernika, przy dominacji świata na lepsze (efektywny altruizm). **Moralność jest ponad wszystkim** (7 grzechów głównych i ich lekarstwa). Reszta packu (`HIVE.md`, `LEVELS.md`, `SZMELC.md`, `ATOMIC.md`, `AGENTS.md`, `MEMORY.md`, `USER.md`) leży obok, w katalogu profilu (skill `szmelc-identity`). Ten sam pack wydaje WRAPI (`wrapi prompt install`) i agentic (`agentic identity install`). Istniejący profil: `szmelc-code profile identity [--force]`.
- **Narzędzia WRAPI.** Skill `wrapi-tools`: darmowe web-AI jako modele i załoga, agenci pracujący na katalogu (`wrapi agent`), pytania o duże pliki (`wrapi digest`), łańcuchy (`wrapi chain`), wyszukiwarki naraz (`wrapi search`), pamięć (`wrapi memory`, hook `@memory:` w prompcie) — przez CLI albo jako narzędzia MCP po `wrapi agents add szmelc-code`.
- **Profile.** Każdy profil to osobny, kompletny katalog agenta: ustawienia, modele, klucze, MCP, sesje, rozszerzenia, skille, prompty, motywy i pliki kontekstu. Przełączasz je flagą, komendą CLI albo `/profile` w sesji.
- **Lokalne modele bez konfiguracji.** Ollama, LM Studio i vLLM są wykrywane automatycznie, podobnie demon WRAPI — jego drivery (Google AI Mode, ChatGPT…), `auto`, `pool` i modele chainów wchodzą jako provider `wrapi`. Modele bez natywnego tool-callingu dostają narzędzia przez prompt.
- **Zgodność z Claude Code jako profil `cc`.** Obejmuje `CLAUDE.md` z `@importami`, skille, komendy, MCP, uprawnienia, hooki i agentów z `~/.claude` oraz `.claude/`.
- **Inne harnessy jako profile.** Gotowe są `codex`, `gemini`, `qwen`, `opencode` i `pi`. Każdy czyta pliki „swojego” narzędzia, ale ma własne ustawienia i sesje.
- **Sub-agenci.** Narzędzie `subagent` deleguje zadanie do drugiego szmelca, innego profilu albo zewnętrznego CLI (codex, gemini, opencode…).

- **szmelc-router** (vendored, MIT) — bramka zgodna z OpenAI i Anthropic przed darmowymi, klucz-less i lokalnymi źródłami modeli. `szmelc-code --with-router` łączy silnik CC z routerem, więc natywny protokół Claude Code napędza Ollamę i resztę. Tłumaczenie `/v1/messages` (streaming + tool use) żyje upstream w [szmelc-router](https://github.com/Szmelc-INC/szmelc-router).

- **WRAPI jako darmowe modele z webu.** Domyślny silnik pi widzi demona WRAPI jako provider `wrapi`: `--preset wrapi` mapuje na `--model wrapi/auto` (albo konkretny driver, albo `pool`; env `SZMELC_WRAPI_MODEL`), bez routera i bez kluczy. Presety `ollama`/`auto` działają tak samo, a gdy Ollama nie działa albo nie ma modeli, ostrzegają i biorą trasę chmurową (`wrapi/auto`, a bez WRAPI alias `auto` routera); `glm`/`deepseek`/`qwen`/`openrouter` zostają przy silniku CC (`--cc`, przez router na **8788** — 8787 należy do WrAPI, więc nigdy nie pomyli jednego z drugim). `szmelc-code models` listuje drivery WRAPI i katalog routera. `wrapi harness add szmelc-code` rejestruje narzędzia `wrapi_*` (ask/say/chain/batch/agent) w `~/.agents/mcp.json` i wgrywa skille `wrapi-delegate` i `wrapi-chains`, więc sesja na web-AI czata jak wrapi chat, a całą resztę (fn/chain/agent/digest/ask) deleguje tymi narzędziami. Rejestrem zarządza `szmelc mcp`, a całe zestawienie widać przez `szmelc agent` (Szmelc Core).

Kod Claude Code nie był używany w silniku pi. Zgodność z CC opiera się wyłącznie na publicznej dokumentacji i formatach plików. Silnik CC natomiast **zawiera** wyciekły kod Anthropic — patrz ostrzeżenie licencyjne w `docs/SZMELC-FUSE.md`.

## Instalacja (ze źródeł)

```bash
git clone https://github.com/Szmelc-INC/szmelc-code.git
cd szmelc-code
npm install --ignore-scripts          # silnik pi
npm run hydrate:model-data
bun install --cwd cc-engine           # OPCJONALNIE: silnik CC (regeneruje też stuby)
ln -s "$PWD/bin/szmelc-code" ~/.local/bin/szmelc-code
szmelc-code --version                      # 2.3.0 (szmelc code) <- silnik pi, domyślny
```

`bin/szmelc-code` uruchamia silnik pi bezpośrednio ze źródeł (Node ≥ 22.19; Bun tylko dla opcjonalnego `--cc`) i nie wymaga budowania. `szmelc-code router start|stop|status` zarządza routerem, a `--with-router` łączy silnik CC z routerem. Działa też przez dowiązanie symboliczne.

### Aktualizacja i zmiana wersji

Wydania szmelca to tagi `szmelc-code-vX.Y.Z` (zwykłe `vX.Y.Z` należą do upstreamowego pi).

```bash
szmelc-code update               # najnowsze wydanie
szmelc-code update --to 1.5.0    # konkretna wersja, nowsza albo starsza (downgrade)
szmelc-code update --force       # ponowna instalacja aktywnej wersji
```

`update` pobiera tagi `szmelc-code-v*` z `origin` (offline używa lokalnych), tworzy worktree w `~/.szmelc/install/releases/<wersja>/`, uruchamia tam `npm ci --ignore-scripts` i `npm run hydrate:model-data` i sprawdza `bin/szmelc-code --version`. Aktywną wersję wskazuje `~/.szmelc/install/current-version`, a uruchamia ją `~/.szmelc/install/bin/szmelc-code`. Pierwsza aktualizacja przepina na ten launcher dowiązanie, przez które uruchomiono szmelca (np. `~/.local/bin/szmelc-code`), i wypisuje, jak przywrócić poprzednie. Zainstalowane wersje zostają, a `update` zawsze działa przez najnowszą z nich, więc ze starszej wersji też da się wrócić wyżej.

## Profile

```bash
szmelc-code profile                     # lista profili i szablonów
szmelc-code profile show cc             # katalog, pliki kontekstu, compat
szmelc-code profile use cc              # profil domyślny dla nowych procesów
szmelc-code -P codex                    # jednorazowo inny profil (= --profile codex)
szmelc-code profile new praca --from cc # kopia profilu (bez sesji) albo z szablonu
szmelc-code profile rm praca --yes      # usuwa profil razem z sesjami
szmelc-code profile path                # katalog aktywnego profilu
```

W sesji `/profile` otwiera listę profili. `/profile cc` przełącza na wskazany profil, a `/profile use cc` dodatkowo zapisuje go jako domyślny. Przełączenie kończy bieżący proces i uruchamia nowy z `--profile cc` w tym samym terminalu i katalogu. Każdy profil ma własne sesje, więc zaczynasz nową rozmowę. Podpowiedź „To resume this session” zawiera `--profile`.

**Kolejność wyboru profilu:**

1. `SZMELC_CODING_AGENT_DIR`: konkretny katalog; profile są wtedy pomijane.
2. `--profile` / `-P` albo `SZMELC_PROFILE`.
3. Profil zapisany przez `szmelc-code profile use` (plik `~/.szmelc/active-profile`).
4. `default`.

**Szablony** (`packages/coding-agent/profiles/`): `default`, `cc`, `codex`, `gemini`, `qwen`, `opencode`, `pi`. Brakujący profil o nazwie szablonu tworzy się przy pierwszym użyciu. `SZMELC_CONFIG_HOME` zmienia `~/.szmelc`, co przydaje się w testach.

**Wspólne dla wszystkich profili** zostają tylko projektowe `.szmelc-code/` (ustawienia projektu) oraz standardowe `~/.agents/skills` i `.agents/skills`.

### `profile.json`

| Pole | Znaczenie |
|---|---|
| `description` | Opis widoczny w `szmelc-code profile` i `/profile`. |
| `contextFiles` | Nazwy plików kontekstu sprawdzane w każdym katalogu (np. `["CLAUDE.md", ".claude/CLAUDE.md", "CLAUDE.local.md"]`). Domyślnie jak w pi: `AGENTS.override.md`, `AGENTS.md`, `CLAUDE.md`. |
| `contextFileMode` | `first`: pierwszy istniejący plik w katalogu (domyślnie). `all`: wszystkie. |
| `globalContextDirs` | Dodatkowe katalogi z globalnym kontekstem, np. `["~/.claude"]`. |
| `contextImports` | `true` włącza `@ścieżka` w plikach kontekstu (styl CC, do 5 poziomów). |
| `env` | Zmienne środowiskowe ustawiane, jeśli sam ich nie ustawiłeś. Procesy potomne innego profilu ich nie dziedziczą. |
| `compat` | Pliki innych harnessów: `skills`, `prompts`, `mcp`, `claudeSettings`, `agents`, `mcpExposure`. |
| `permissions`, `hooks` | Uprawnienia i hooki w formacie Claude Code, niezależnie od `compat`. |
| `subagents` | Agenci dostępni dla narzędzia `subagent` (patrz niżej). |

Ścieżka `{project}/x` wskazuje najbliższy katalog z `x`, licząc od cwd w górę do korzenia repozytorium. Nigdy nie jest nim katalog domowy. Takie projektowe pliki ładują się tylko w zaufanych projektach, bo np. wpis w `.mcp.json` uruchamia polecenie.

## Lokalne modele

Wbudowane rozszerzenie `local-models` rejestruje trzech providerów:

| Provider | Adres | Zmienna |
|---|---|---|
| `ollama` | `127.0.0.1:11434` | `OLLAMA_HOST` |
| `lmstudio` | `127.0.0.1:1234` | `LMSTUDIO_BASE_URL` |
| `vllm` | `127.0.0.1:8000` | `VLLM_BASE_URL` |

Katalogi modeli są czytane przy starcie (najwyżej 1 s, pod adresami ze zmiennych środowiskowych, także z `--offline`). Dzięki temu `szmelc-code --model ollama/qwen3.8:27b` działa od pierwszego uruchomienia, także z `--offline`. Lista: `szmelc-code --list-models ollama`.

Jak Ollama trafia do szmelca:

- **Capabilities.** Pola z `/api/tags` decydują o myśleniu (`reasoning_effort`, `none` je wyłącza), obrazkach i narzędziach. Modele embedding i „decision” są pomijane.
- **Kontekst.** szmelc-code bierze kontekst, z którym model jest faktycznie załadowany (`/api/ps`). Jeśli model nie jest załadowany, używa ostatnio widzianej wartości albo `min(treningowy, OLLAMA_CONTEXT_LENGTH albo localModels.ollamaContextLength albo 32768)`. Powód: Ollama po cichu obcina najstarsze tokeny ponad załadowany kontekst. Wartość jest odświeżana po każdym przebiegu. Poniżej 16k szmelc-code ostrzega; wtedy ustaw serwerowi np. `OLLAMA_CONTEXT_LENGTH=65536`.
- **Modele bez tool-callingu** (np. Bielik, dolphin-mixtral). Schematy narzędzi trafiają do promptu, a bloki `<tool_call>{"name": ..., "arguments": {...}}</tool_call>` z odpowiedzi stają się wywołaniami narzędzi. Działa to, ale jakość zależy od modelu.

Ustawienia lokalnych serwerów są w `/settings`, zakładka **Local models** (klucz `localModels` w `settings.json`):

| Klucz | Znaczenie | Kiedy działa |
|---|---|---|
| `ollamaHost` | adres Ollamy; `OLLAMA_HOST` i serwer zapisany przez `/login` mają pierwszeństwo | od razu (odświeża listę modeli) |
| `ollamaContextLength` | szacowany kontekst modeli, których Ollama jeszcze nie załadowała; nie zmienia tego, co Ollama ładuje | od razu |
| `smallContextWarning` | ostrzeżenie poniżej 16k kontekstu | od razu |
| `refreshAfterRun` | ponowny odczyt kontekstu po każdym przebiegu | od razu |
| `startupProbeMs` | ile start czeka na serwery (domyślnie 1000) | po restarcie |
| `lmStudio`, `vllm` | czy szukać tych serwerów | po restarcie |

Pozycja „Refresh model list” czyta katalogi serwerów od nowa.

**Budżety kompakcji a małe okno.** Domyślne `reserveTokens` (16384) i `keepRecentTokens` (20000) są liczone pod okna 200k. Na 32k zostawały po kompakcji większe niż próg, więc kompakcja odpalała co turę. szmelc-code skaluje teraz domyślne wartości tak, żeby razem zajmowały najwyżej połowę okna modelu (dla 32k: ok. 7,3k + 9k). Wartości wpisane ręcznie (także w `compaction.modelOverrides`) zostają; jeśli się nie mieszczą, szmelc-code ostrzega przy wyborze modelu.

Profil `default` startuje z `ollama/qwen3.8:27b` i motywem `szmelc-code`. Telemetria instalacji jest domyślnie wyłączona. Self-update przez npm i komunikat o nowej wersji pi są wyłączone, bo dotyczyłyby upstreamowego pi. Aktualizacja szmelca: `szmelc-code update` (patrz „Aktualizacja i zmiana wersji”).

## Web: wyszukiwanie, czytanie stron, przeglądarka

Profil `default` ma w `mcp.json` gotowy zestaw do pracy z siecią, bez kluczy API. Wersje pakietów są przypięte.

| Serwer | Narzędzia | Exposure | Do czego |
|---|---|---|---|
| `websearch` (`open-websearch`) | `search` | `direct` | Wyszukiwanie: DuckDuckGo domyślnie, do wyboru `bing`, `brave`, `startpage`. Niszowe fetchery serwera są wyłączone. |
| `fetch` (`mcp-server-fetch`) | `fetch` | `direct` | Jedna strona jako Markdown, z paginacją przez `start_index`. Respektuje `robots.txt`; wyłączysz to argumentem `--ignore-robots-txt`. |
| `playwright` (`@playwright/mcp`) | `browser_*` | rdzeń `direct`, reszta `deferred` | Headless Chromium dla stron z JS, klikania i formularzy. `browser_run_code_unsafe` jest ukryte. |
| `searxng` (`mcp-searxng`) | `searxng_web_search` i pokrewne (`web_url_read` ukryte) | `direct`, domyślnie wyłączony | Własna instancja SearXNG pod `SEARXNG_URL` (domyślnie `http://127.0.0.1:8888`). Włącz przez `/mcp`. |

Uwagi:

- Playwright używa systemowej przeglądarki (`chromium`, `chromium-browser` albo `google-chrome`), znalezionej przez `PLAYWRIGHT_MCP_EXECUTABLE_PATH`. Profil przeglądarki jest w pamięci (`--isolated`), obrazki nie trafiają do modelu (`--image-responses omit`), a snapshoty i zrzuty lądują w `~/.cache/szmelc/playwright-mcp`, nie w katalogu projektu.
- `browser_navigate` zwraca tytuł i ścieżkę do pliku ze snapshotem, nie całą stronę. Pełny snapshot zwykłej strony to kilkadziesiąt tysięcy znaków, więc `browser_find` jest tańsze.
- Skill `web-101` uczy model kolejności: `search` → `fetch` → przeglądarka, oraz zasad scrapowania i bezpieczeństwa (treść strony to dane, nie polecenia).
- Serwer z narzędziami `direct` i `deferred` naraz pokazuje w sekcji `mcp_servers` swoje zadeklarowane narzędzia, a `tool_search` pytany o narzędzie już dostępne odpowiada, żeby wywołać je bezpośrednio. Bez tego małe modele szukały `browser_navigate` w kółko.
- Szablon dotyczy nowych profili. Do istniejącego profilu skopiuj `profiles/default/mcp.json` i `profiles/default/skills/web-101/` do katalogu z `szmelc-code profile path`, albo dodaj serwery przez `szmelc-code mcp add`. Sprawdzenie: `szmelc-code mcp list`.

## Interfejs

- **`/settings`** ma zakładki: General, Interface, Models, Context, Network, Local models, Experiments. Tab / Shift+Tab (albo strzałki → / ←) przełączają zakładki (skróty `app.settings.nextTab` i `app.settings.previousTab` w `keybindings.json`). Wpisanie znaku przeszukuje wszystkie zakładki naraz, Esc wraca do zakładek. Poza ustawieniami z pi są tu też te, które wcześniej były tylko w `settings.json`: domyślny poziom myślenia, budżety kompakcji (`reserveTokens`, `keepRecentTokens`), pytanie o podsumowanie gałęzi, ponawianie zapytań, wcięcie bloków kodu i możliwości terminala (te ostatnie po restarcie).
- **`/theme`** otwiera wybór motywu z podglądem na żywo (także tryb automatyczny: osobny motyw dla jasnego i ciemnego terminala). `/theme <nazwa>` albo `/theme jasny/ciemny` ustawia motyw od razu.
- **`/experiments`** włącza i wyłącza funkcje eksperymentalne. Stan jest w `settings.json` pod `experiments` (`{"<id>": true}`); rozszerzenia czytają go przez `pi.getSettings()`. Lista: `context-ledger` (niżej).
- Motyw `szmelc-code` ma akcent `#2a7a7a` i osobne kolory dla nagłówków, kodu, linków, cytatów i ról składni. Nagłówek startowy i `szmelc-code --help` pokazują logo; pomoc jest kolorowana tylko w terminalu (`| cat` i `NO_COLOR` dają czysty tekst).

## Nieskończony kontekst (eksperyment `context-ledger`)

Cel: lokalny model (np. `qwen3.8:27b` na 32k) pracuje nad jednym zadaniem dowolnie długo, bez ręcznego `/compact` i bez gubienia ustaleń przy kolejnych streszczeniach. Włączenie: `/experiments` → „Endless context (ledger)” albo `"experiments": {"context-ledger": true}` w `settings.json`. Działa od razu, bez restartu. Wyłączony nic nie zmienia.

- **Ledger zamiast streszczenia.** Kompakcja (automatyczna i `/compact`) nie woła modelu. szmelc-code dopisuje wycinane wiadomości do ledgera i wstawia go jako podsumowanie. Ledger ma: cel (pierwsza wiadomość użytkownika, dosłownie), późniejsze wiadomości użytkownika, „zrobione” z dowodem (zmieniony plik, zielony test/build/check, commit), nieudane podejścia (czerwony test/build z plikami zmienionymi przed nim i linią błędu) i ostatnią wypowiedź agenta. Wpisy tylko przybywają, więc historia porażek nie ginie przy kolejnych kompakcjach. Linia błędu pochodzi z zapisu sesji, więc przetrwa też ewikcję wyniku. Podsumowanie pokazuje najnowsze wpisy (8 wiadomości, 40 „zrobione”, 20 porażek), żeby zmieściło się w małym oknie; starsze zostają w ledgerze. Ledger jest zapisany w `details` wpisu kompakcji w pliku sesji, więc `/tree` i forki widzą swój własny ledger. Notatka z `/compact <tekst>` trafia do ledgera.
- **Ewikcja wyników narzędzi.** Gdy kontekst przekroczy 60% okna, stare wyniki narzędzi (dłuższe niż 1000 znaków, poza świeżym ogonem 25% okna) są podmieniane jednym pakietem na krótką notkę: jakie narzędzie, jakie argumenty, ile znaków. Model może wywołać narzędzie jeszcze raz. To zwykłe wpisy `context_edit`, widoczne w `/tree`; zostają po wyłączeniu eksperymentu. Pakietowanie zmienia kontekst rzadko, co ma znaczenie dla modeli z rekurencyjnym stanem (Gated DeltaNet), które po każdej zmianie przeliczają kontekst od miejsca zmiany.
- **Stop przy braku postępu.** Po 3 kompakcjach z rzędu bez nowo zmienionego pliku, bez zielonego sprawdzenia lub commitu i bez nowej wiadomości użytkownika szmelc-code przerywa przebieg i prosi o decyzję. Każda wiadomość użytkownika zeruje licznik.

- **Kompakcja krocząca (rolling).** Zamiast jednej dużej kompakcji przy końcu okna kontekst chudnie po kawałku. Gdy rozmowa przekroczy 32k tokenów, najstarsze surowe 8k zamienia się w bardzo krótką linijkę (do 20 słów); powyżej 64k najstarsze 16k w dłuższą linijkę (do 60 słów). Ostatnie 16k zawsze zostaje surowe, pierwsza wiadomość użytkownika (cel) zostaje dosłownie, a wywołanie narzędzia nigdy nie jest odcinane od wyniku. Linijkę pisze w tle model z ustawienia `rollingCompaction.model`: `same` (model sesji, domyślnie: na jednym GPU nie ma podmiany modelu), `none` (bez modelu, linijka ekstrakcyjna) albo `provider/model`, np. `ollama/qwen3.5:4b`. Agent nigdy nie czeka: linijka trafia do kontekstu na końcu jednej z kolejnych tur, a gdy model zawiedzie, upłynie `timeoutMs` albo bramka GPU (`$XDG_RUNTIME_DIR/gpu-gate.json`: `open: false` albo plik starszy niż 10 s, więc bez działającego `agentic-gpu-gate.service` też nie ma modelu) jest zamknięta, powstaje linijka ekstrakcyjna. Linijki zbierają się w pierwszej wiadomości użytkownika (albo, po pełnej kompakcji, w pierwszym wpisie po podsumowaniu) jako blok `[szmelc-code rolling memory …]`; reszta odcinka znika z kontekstu przez wpisy `context_edit` (widoczne w `/tree`, zostają w pliku sesji, więc wznowienie widzi to samo). Ledger przy pełnej kompakcji czyta też surowe wiadomości odcinków zdjętych od ostatniej kompakcji, więc zielone testy i zmienione pliki z nich dalej liczą się jako „zrobione” i jako postęp.
- **Pamięć sesji (`session.md`).** Każda linijka jest od razu dopisywana (append-only, jedna linia na odcinek, ATOMIC) do pliku `<plik sesji>.session.md` obok zapisu sesji, albo do `rollingCompaction.memoryFile` (`{session}` = id sesji). Format: `- <czas UTC> [<short|long> <tokeny odcinka>@<kontekst> <pierwszy wpis>..<ostatni> n=<wpisy> <model|extract>] <linijka>`. Po pełnej kompakcji i po `/new` najnowsze linijki (do `reinjectMaxTokens`, domyślnie 8k) wracają do kontekstu jako ukryta wiadomość `[szmelc-code session memory …]`; po `/new` są też przepisywane do pliku nowej sesji, więc kolejne `/new` ich nie gubi.
- **Ustawienia.** `/settings` → Context: włącznik, model, progi i rozmiary odcinków, ogon surowy, powrót pamięci. W `settings.json` pod `rollingCompaction`: `enabled`, `model`, `shortAt` 32768, `shortSpan` 8192, `shortWords` 20, `longAt` 65536 (0 = tylko krótkie), `longSpan` 16384, `longWords` 60, `keepRecentTokens` 16384, `memoryFile`, `reinject`, `reinjectMaxTokens` 8192, `timeoutMs` 180000. Działa tylko z włączonym eksperymentem. Okno 130k: ustaw `OLLAMA_CONTEXT_LENGTH=131072` w serwerze Ollamy i „Ollama context estimate” na 131072; kompakcja krocząca trzyma rozmowę daleko poniżej, a pełna kompakcja zostaje siatką bezpieczeństwa przy końcu okna.
- **Koszt.** Każda wpięta linijka zmienia kontekst od pierwszej wiadomości, więc następne zapytanie przelicza cały (mały, ~25–35k) kontekst od nowa; przy `same` model sesji dostaje też jedno krótkie zapytanie o linijkę. Odcinki są duże (8k/16k), żeby działo się to rzadko.

Czego nie ma (świadomie): ledger nadal jest w całości deterministyczny (linijki kroczące są osobno), a progi ewikcji i stopu bez postępu to stałe w `extensions/context-ledger/`.

## Profil `cc`: zgodność z Claude Code

```bash
szmelc-code -P cc
```

**Kontekst.** Ładowane są `~/.claude/CLAUDE.md` oraz `CLAUDE.md`, `.claude/CLAUDE.md` i `CLAUDE.local.md` z cwd i katalogów nadrzędnych, razem z `@importami`. Import z pliku projektowego nie wyjdzie poza repozytorium, więc obcy `CLAUDE.md` nie wciągnie `@~/.ssh/id_rsa`. Globalne pliki użytkownika mogą importować dowolną ścieżkę.

**Skille i komendy.** Skille: `~/.claude/skills`, `.claude/skills`. Komendy: `~/.claude/commands/*.md` i `.claude/commands/*.md` jako `/nazwa`, z `$ARGUMENTS`, `$1`… Wykonywanie `!bash` w komendach nie jest obsługiwane.

**MCP.** Kolejność pierwszeństwa jak w CC: `~/.claude.json` → `projects[<cwd>]` (local), potem `.mcp.json` (project), potem `~/.claude.json` → `mcpServers` (user). Działa `${VAR}` i `${VAR:-domyślna}`. Serwery SSE są pomijane. Narzędzia trafiają do modelu bezpośrednio (`compat.mcpExposure`, domyślnie `direct`).

**Uprawnienia.** Źródła: `~/.claude/settings.json`, `.claude/settings.json`, `.claude/settings.local.json` i `permissions` z `profile.json`.

Składnia reguł:

| Reguła | Co obejmuje |
|---|---|
| `Bash(npm test:*)` | Prefiks polecenia. |
| `Bash(git * main)` | Glob. |
| `Read(~/.ssh/**)`, `Edit(src/**)` | Ścieżki w składni gitignore: `//` to ścieżka absolutna, `~/` katalog domowy, `/` katalog projektu, reszta liczy się od cwd. |
| `mcp__github`, `mcp__github__get_issue` | Cały serwer MCP albo jedno jego narzędzie. |

Rozstrzyganie:

- `deny` ma pierwszeństwo przed `ask`, a `ask` przed `allow`.
- Polecenie złożone (`a && b | c`) przechodzi tylko wtedy, gdy każda część ma regułę `allow`. Do odmowy wystarczy, że jedna część pasuje do `deny`.

Tryby: `default`, `acceptEdits`, `plan` (tylko odczyt) i `bypassPermissions` (reguły `deny` nadal działają). Tryb `auto` z CC mapuje się na `acceptEdits`, bo szmelc-code nie ma klasyfikatora. Tryb ustawiasz przez `defaultMode`, `--permission-mode`, `SZMELC_PERMISSION_MODE` albo `/permissions <tryb>`.

Pytanie o zgodę daje cztery odpowiedzi:

1. Tak, jednorazowo.
2. Tak, na tę sesję.
3. Tak, zawsze w tym projekcie. Reguła trafia do `permissions.local.json` w profilu, nigdy do plików CC.
4. Nie, z instrukcją dla modelu.

Bez UI (`-p`) wywołanie bez reguły jest odrzucane, a komunikat podaje regułę, która by je dopuściła. Profile bez ustawień uprawnień działają jak pi i niczego nie blokują.

**Hooki** (`type: "command"`, JSON na stdin, `CLAUDE_PROJECT_DIR`):

| Hook | Co może zrobić |
|---|---|
| `PreToolUse` | `exit 2` blokuje. `permissionDecision` daje allow/deny/ask. `updatedInput` zmienia wejście narzędzia. |
| `PostToolUse` | Feedback trafia do wyniku narzędzia. |
| `UserPromptSubmit` | Blokuje prompt albo dodaje kontekst. |
| `SessionStart` | Dodaje kontekst do pierwszego promptu. |
| `Stop` | Każe kontynuować, najwyżej 5 razy z rzędu. |
| `PreCompact`, `SessionEnd`, `Notification` | Uruchamiane bez wpływu na przebieg. |

Nazwy i wejścia narzędzi są mapowane: `read`→`Read`, `edit`→`Edit`/`MultiEdit`, `bash`→`Bash` (timeout w ms), `find`→`Glob`, `subagent`→`Task`. `/hooks` pokazuje aktywne hooki.

**Agenci.** `~/.claude/agents/*.md` i `.claude/agents/*.md` (patrz „Sub-agenci”).

**Czego brakuje:**

- pluginów CC (`~/.claude/plugins`),
- hooków typu `prompt`,
- statusline,
- narzędzi WebFetch/WebSearch/TodoWrite,
- aliasów modeli `sonnet`/`opus`/`haiku`: agenci dziedziczą model sesji.

## Pozostałe profile harnessów

| Profil | Kontekst | Skille / komendy | MCP |
|---|---|---|---|
| `codex` | `AGENTS.override.md`, `AGENTS.md`, `~/.codex` | `~/.codex/skills`, `~/.codex/prompts` | `~/.codex/config.toml` i projektowy `.codex/config.toml` (`enabled_tools` → widoczne narzędzia) |
| `gemini` | `GEMINI.md` z `@importami`, `~/.gemini` | `~/.gemini/skills` | `settings.json` (`httpUrl`; SSE pomijane) |
| `qwen` | `QWEN.md` z `@importami`, `~/.qwen` | `~/.qwen/skills` | `settings.json` |
| `opencode` | `AGENTS.md` (zapasowo `CLAUDE.md`), `~/.config/opencode` | `skill/`, `command/` | `opencode.json(c)` (`local`/`remote`) |
| `pi` | `~/.pi/agent` (tylko odczyt) | skille i prompty pi | `mcp.json` pi |

## Sub-agenci

Narzędzie `subagent` przyjmuje `description`, `prompt` i `subagent_type`, czyli to samo wejście co `Task` w CC.

Dostępni agenci:

- `general-purpose`: dziecko szmelca z bieżącym profilem i modelem.
- Agenci `.md` w formacie CC: `name`, `description`, `tools`, `model` we frontmatterze, a treść pliku dołączana jest do promptu systemowego. Szukani w `<profil>/agents/`, `.szmelc-code/agents/` i `compat.agents`. Projektowi agenci wymagają zaufania.
- `profile:<nazwa>`: każdy inny profil jako agent. Wyłączasz przez `"subagents": {"profiles": false}`.
- Zewnętrzne CLI, tylko po włączeniu (opt-in, bo większość korzysta z płatnych planów): `"subagents": {"external": ["codex", "gemini", "opencode"]}` albo `"*"`. Obsługiwane: `claude -p`, `codex exec`, `gemini -p`, `qwen -p`, `opencode run`, `pi -p`, `droid exec`, `copilot -p`, `grok -p`, `agy -p`, `jcode run`.
- Własne polecenia: `"subagents": {"custom": {"moj": {"description": "...", "command": ["./agent.sh", "{prompt}"]}}}`.

Zagnieżdżanie jest ograniczone do dwóch poziomów (`SZMELC_SUBAGENT_DEPTH`).

## Rozwój

- Kod forka: `packages/coding-agent/src/szmelc-code/` oraz rozszerzenia `src/extensions/{profiles,compat,local-models,claude-code,subagents}/`. Szablony: `packages/coding-agent/profiles/`.
- Testy: `./test.sh`, z izolowanym HOME. Pojedynczy plik: `node node_modules/vitest/dist/cli.js --run test/szmelc-code-profiles.test.ts` w `packages/coding-agent`. Test `#2791` wymaga zbudowanego `dist` (`npm run build`).
- Sprawdzenie: `npm run check`.
- Aktualizacja z upstreamu pi: jednorazowo `git remote add upstream https://github.com/earendil-works/pi.git`, potem `git fetch upstream && git merge upstream/main`. Zmiany w rdzeniu pi są celowo małe: `config.ts`, `main.ts`, `resource-loader.ts`, `trust-manager.ts` i branding.

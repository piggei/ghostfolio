# Ghostfolio-NG — Analisi tecnica IBKR e tastytrade

Data: 29 novembre 2026. Fase: analisi e progettazione, senza implementazione.

Repository: `ghostfolio-all-pr`, branch `integration/ghostfolio-all-pr`, commit `604d05a4c346e97c156cd9976961e3166a9410a0`. Working tree inizialmente pulito. L'analisi riguarda NG locale, non il port upstream.

Nota di avanzamento: questa relazione conserva l'audit precedente all'implementazione.
La successiva fase 1 autorizzata introduce esclusivamente parsing e preview IBKR,
descritti in [ng-ibkr-flex-import.md](ng-ibkr-flex-import.md). Nessuna persistenza,
associazione Conid durevole o contabilità multivaluta è stata introdotta.

## 1. Executive summary

L'estensione è fattibile, ma non basta aggiungere parser. Il writer transazionale e Cash Management sono riutilizzabili; contratti, planner e resolver conservano assunzioni Directa: formato unico, ISIN obbligatorio di fatto, EUR, commissioni come righe separate e corrispondenza semplice operazione/cash.

**Raccomandazione: iniziare da IBKR Activity Flex CSV, con configurazione controllata e dettaglio esecuzione, limitando il primo incremento a operazioni ordinarie long su azioni/ETF e una sola valuta per conto NG.** Servono prima estensioni condivise mirate. Il Trades fornito manca della valuta. Anche il Flex è incompleto: ha valuta e Conid, ma non account, settlement date o riferimenti che colleghino cash ed esecuzioni.

Nessuno dei quattro file è oggi importabile dall'adattatore NG. Nessuna delle nove righe Trades è un'esecuzione azionaria ordinaria inequivocabile: sei opzioni, una FX, una consegna da assegnazione e una vendita C;O. Le due TRNT Flex sono BookTrade con note Ex/A. Servono nuovi campioni positivi.

Per tastytrade mancano account e ID transazione; Order # è incompleto e può identificare più gambe/fill. Non promettere dedup di periodi sovrapposti senza identificativi aggiuntivi o riconciliazione. Le opzioni non devono diventare azioni moltiplicando quantità per 100. NG possiede già AssetProfileSplit per split azionari semplici, ma non per cambi di deliverable delle opzioni.

La [PR #8491](https://github.com/ghostfolio/ghostfolio/pull/8491) è la proposta upstream con ambito contabile ridotto, non prova di supporto ai nuovi broker. L'incarico produce soltanto questa relazione, senza implementare né modificare database, schema, workflow o release.

## 2. Metodo e provenienza

Il repository [broker-export-formats](https://github.com/wrench7/broker-export-formats) è stato clonato fuori da Ghostfolio in `/tmp/ng-broker-export-formats-analysis`, commit `39660291dd9677c8638a13b728281995489e84c5`. Licenza CC0 letta. I quattro CSV sono stati esaminati integralmente. Il README descrive estratti anonimizzati orientati alle opzioni: non rappresentano tutti gli export dei broker.

Controlli locali con parsing CSV e aritmetica decimale esatta: larghezze, header, popolamento, categorie, date, ID ripetuti e relazioni monetarie. Nessun test applicativo o database eseguito. I test del codice citati sotto sono copertura esaminata, non rieseguita.

| Campione relativo a samples/   | SHA-256                                                            | Struttura                                                 | Periodo                                                                   |
| ------------------------------ | ------------------------------------------------------------------ | --------------------------------------------------------- | ------------------------------------------------------------------------- |
| ibkr/trades.csv                | `8211f3fc3f1acc6b9cc329aff5164eb13bd00048a1ec8943cfe6abcdf9f21283` | 21 colonne; header + 9 dati                               | 1–19 giugno 2026                                                          |
| ibkr/flex.csv                  | `1256be47aae2a50a1f0767a6d01ee3757ff2ea750874ad111a95ec66ae5c4ebc` | 3 header + 4 dati; larghezze 11/24/13 inclusi descrittori | TRNT/STFU 4 aprile 2025; CORP evento 14 novembre, report 17 novembre 2025 |
| tastytrade/cash-settlement.csv | `72ded6c2775239a9c857409e1a74c22b508c9690e28d91ca40fb448f2e5d0765` | 21 colonne; header + 30 dati                              | 13 aprile–16 settembre 2026                                               |
| tastytrade/settlements.csv     | `1f41b976adbfd94b4ed9d5c97ad2b0f192ae1a541cb9f6774a8e7db8a7f7440a` | 21 colonne; header + 30 dati                              | 3 agosto 2021–17 luglio 2026                                              |

CSV con virgola, quoting valido, punto decimale e migliaia con virgola dentro campi quotati. Larghezze corrette; i campi vuoti vanno conservati. Nessun CSV copiato nel repository applicativo; nessun riferimento di conto o descrizione di trasferimento riprodotto.

Legenda: **S** verificato nel campione; **DOC** documentato ufficialmente ma assente nel campione; **P** informazione parziale; **N** non disponibile nel campione/schema, senza generalizzare al broker; **V** da verificare. Sono stati della fonte, non supporto NG già disponibile.

## 3. Audit dell'architettura NG

Percorsi relativi alla radice applicativa; funzioni da usare nella successiva implementazione.

| Componente / funzione                                                                                                      | Riutilizzabile                                                            | Estensione generica                                                     | Specificità o limite                                                                                                  |
| -------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- | ----------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| apps/api/src/services/import/broker/broker-adapter.ts, BrokerAdapter                                                       | Separazione riconoscimento/parsing                                        | Formato estensibile, account/versione/capacità/copertura                | format ammette solo DIRECTA; schemi/codici/date spettano all'adattatore                                               |
| directa.adapter.ts, recognizes/parse/italiana/incomeGroup                                                                  | Baseline Directa                                                          | Limiti e diagnostica strutturale estraibili                             | Semicolon, 12 colonne, Conto, date/numeri italiani, famiglie fiscali specifiche                                       |
| broker-import.service.ts, BrokerImportService.run                                                                          | Preview, digest, confronto output, atomicità e invalidazione              | Registry, identità, componenti, ordinamento, controlli separati         | Gate DIRECTA/EUR/originalAmount zero; commento Directa CSV; diagnostica in parte da stringhe inglesi                  |
| broker-import.dto.ts; libs/common/src/lib/interfaces/broker-import.interface.ts                                            | Limiti input, scelte, consenso e digest                                   | Broker/formato, identità non ISIN, timestamp, componenti/capacità       | identitySource solo PROTOCOL/ORDER_REFERENCE; kind senza INTEREST, FX o corporate actions                             |
| cost-association.ts, compatibleCost/automaticallyMatchesCost                                                               | Compatibilità, unicità e blocco ambiguità                                 | Costi incorporati, riferimenti nativi, valuta per componente            | Stessa data/valuta e ISIN o ordine; ritenute incomeGroup/valueDate. Ordine multi-fill non identifica execution        |
| broker-instrument-resolver.service.ts, resolve/published/figi/quote                                                        | Verifica separata dalla ricerca, scelte valide, cache/timeout, isolamento | Identificativi tipizzati e prove Conid/CUSIP/listing                    | Raggruppa per ISIN; Borsa/justETF/OpenFIGI attuale orientati all'ISIN; ticker non è prova                             |
| apps/api/src/app/endpoints/import/broker-import.controller.ts, preview/import/run                                          | JWT, permessi/scope, gate NG, restricted/impersonazione                   | Nuovi DTO e binding                                                     | Mantenere POST /import/broker/preview e POST /import/broker senza bypass                                              |
| apps/client/src/app/components/broker-import-dialog/, payload/loadPreview/template/messages                                | Preview, scelte, consensi, blocchi/esclusioni e traduzioni                | Sorgente, account verificato/dichiarato, identità generiche e copertura | payload fissa DIRECTA; template e scelte usano ISIN                                                                   |
| prisma/schema.prisma, BrokerImportRecord; brokerOutputFingerprint                                                          | Audit/fingerprint/provenienza esportabile                                 | Namespace/alias/versione e evento → più output                          | PK accountId/userId/key, orderId opzionale e un cashReference; non basta per FX su due saldi                          |
| apps/api/src/app/account-balance/cash-management.service.ts, runInAccounts/importBrokerBatch                               | Lock, transazioni, intervallo, sequenza, deficit, revisione/proiezione    | Writer multicomponente dove necessario                                  | AccountCashState ha una valuta; batch richiede netto senza fee extra e valida attività/cash                           |
| Stesso servizio, orderAmount/transfer; cash-event-classifier.ts                                                            | Principale meno fee/tax e classificazioni                                 | Trasferimenti storici con due controparti/importi espliciti             | transfer usa oggi e cambio del servizio; classificatore blocca settlement FX non verificabile                         |
| apps/api/src/services/exchange-rate-data/exchange-rate-data.service.ts, toCurrencyAtDate/toCurrency                        | Conversioni valutative                                                    | Separarle dal regolamento del broker                                    | Storico anche via base, oggi usa toCurrency; non prova il cambio eseguito                                             |
| AssetProfileSplit; services/asset-profile-split/, upsert/adjustActivityBySplits; services/activities/activities.service.ts | Rapporto esatto e rettifica quantità/prezzi                               | Split semplici verificati, provenienza/conflitti                        | Metadato condiviso del profilo; non modificarlo globalmente da un estratto senza prova; non copre opzioni rettificate |

### 3.1 Invarianti contabili

BrokerImportService.run parse e risolve strumenti, poi usa runInAccounts con isolamento Serializable. Preview chiama importBrokerBatch(..., true) senza persistere profili/attività/cash. Commit ricalcola, verifica digest e scrive profili/ordini, cash netto e BrokerImportRecord insieme. Non aprire il ledger né cambiare preferenze per far passare il file.

amount è principale firmato; fee/tax sono addebiti separati; net è somma. BUY/SELL richiedono quantità positiva, distinta dal segno del cash. Prezzo derivato da principale/quantità con riproduzione dei centesimi. Dividendo Directa come unità di reddito: non inventare quantità azionarie per altri export.

L'attività è salvata in account.currency anche con listing in altra valuta. Quotazione USD e cash EUR non creano saldo USD. La quadratura partiziona righe in importabili/duplicate/escluse/irrisolte, non prova completezza; nel Flex non sommare automaticamente TRNT e STFU.

### 3.2 Provenienza e test esistenti

Chiave attuale: brokerHash([input.format, parsed.sourceAccount, row.protocol]). Fingerprint dei campi normalizzati salvo line; input o output modificati bloccano il reimport. orderIdentity impedisce doppioni nel cambio protocollo/ordine ma non risolve automaticamente formati differenti. Costi tardivi su attività importate restano bloccati.

broker-import.integration.spec.ts contiene prove PostgreSQL di preview pura, ritenute, esclusioni, reimport/overlap, FX bloccato, output modificati/cancellati, rollback/concorrenza, permessi e backup/restore. directa.adapter.spec.ts, cost-association.spec.ts, broker-instrument-resolver.service.spec.ts e test del dialogo coprono gli altri confini. Questa è la baseline da mantenere, non evidenza automatica per nuovi broker; non è stata rieseguita qui.

## 4. Inventario IBKR Trades

File monosezione, 21 campi. DateTime usa yyyyMMdd;HHmmss; TradeDate/Expiry yyyyMMdd. Nessun timezone dichiarato. Un conto pseudonimizzato, nove TransactionID distinti, sei IBOrderID compilati. Tutti i dati sono execution-level.

| Colonna             | Contenuto verificato                    | Uso / cautela                                                     |
| ------------------- | --------------------------------------- | ----------------------------------------------------------------- |
| ClientAccountID     | 9/9, un conto                           | Binding al conto NG, evitare log in chiaro                        |
| AssetClass          | OPT 6, STK 2, CASH 1                    | Discriminante; CASH non è un titolo                               |
| Symbol              | 9/9, azioni/opzioni/coppia FX           | Hint, non prova d'identità                                        |
| Description         | 9/9                                     | Presentazione, non regole dal testo libero                        |
| UnderlyingSymbol    | 8/9                                     | Sottostante, non contratto/listing                                |
| Multiplier          | 100 per sei opzioni; 1 per gli altri    | Unità contrattuale, non cash da moltiplicare sempre               |
| Strike              | 6/9                                     | Identità opzione                                                  |
| Expiry              | 6/9                                     | Scadenza contrattuale                                             |
| Put/Call            | 6/9, P/C                                | Identità opzione                                                  |
| DateTime            | 9/9, senza offset                       | Richiedere configurazione timezone                                |
| TradeDate           | 9/9                                     | Giorno operativo, coerenza con timestamp                          |
| TransactionType     | ExchTrade 6, BookTrade 3                | BookTrade contiene ciclo vita, non tutte normali execution        |
| Quantity            | Firmata, coerente con BUY/SELL nei dati | Interpretare con azione/open-close                                |
| TradePrice          | Zero in due rimozioni opzione           | Non è compravendita gratuita ordinaria                            |
| IBCommission        | Negativa o zero                         | Incorporata; valuta assente                                       |
| Open/CloseIndicator | 8/9, O/C/C;O                            | C;O attraversa chiusura/apertura, non semplice vendita long       |
| Notes/Codes         | 4/9, A/Ep/P                             | Assegnazione/scadenza/esecuzione parziale secondo guida ufficiale |
| Buy/Sell            | 9/9                                     | Verificare con segno quantità                                     |
| TransactionID       | 9/9 distinti                            | Candidato ID nativo, equivalenza cross-format non dimostrata      |
| IBOrderID           | 6/9                                     | Ordine raggruppa execution, non dedup per solo ordine             |
| LevelOfDetail       | EXECUTION 9/9                           | Non sommare execution e order summary                             |

Mancano valuta transazione/commissione, ISIN, CUSIP, Conid, mercato, settlement date, principale/netto esplicito, saldi e imposte. Simboli statunitensi o EUR.USD non provano le valute di tutti i campi. SPY è sottostante di opzione: nessun ETF ordinario verificato.

Osservati: vendita put e assegnazione con consegna azioni; acquisto call e scadenza; acquisto/vendita put; FX; vendita azionaria C;O. La formula teorica -quantity × TradePrice × Multiplier + IBCommission è un controllo dimensionale, non autorizza cash senza valuta e classificazione dell'evento.

[IBKR Trades Flex](https://www.ibkrguides.com/reportingreference/reportguide/tradesfq.htm) documenta campi valutari/monetari/identificativi aggiuntivi e diversi livelli di dettaglio. La capacità documentata non sana le assenze del CSV. Un adattatore Trades dovrebbe richiedere un export arricchito, non chiedere di indovinare USD.

## 5. Inventario IBKR Flex

### 5.1 Schemi effettivi

Primo campo HEADER/DATA, secondo codice sezione. Non esiste un header unico per il file.

| Sezione | Tutti i campi dopo i due descrittori                                                                                                                                                                                                                                             | Dati verificati e assenze                                                                                                                                                                                                  |
| ------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| STFU    | CurrencyPrimary, AssetClass, Symbol, Description, Conid, Date, ActivityCode, ActivityDescription, Amount                                                                                                                                                                         | Una riga USD/STK SELL positiva; nessun account, TransactionID, TradeID, settlement o saldo                                                                                                                                 |
| TRNT    | CurrencyPrimary, AssetClass, SubCategory, Symbol, Description, UnderlyingSymbol, Conid, Multiplier, Strike, Expiry, Put/Call, DateTime, TradeDate, TransactionType, Quantity, TradePrice, IBCommission, Open/CloseIndicator, Notes/Codes, Buy/Sell, TransactionID, LevelOfDetail | Due righe USD STK/ETF, stesso Conid/timestamp, quantità opposte; BookTrade Ex/A, execution, due ID distinti. Strike/Expiry/PutCall vuoti, multiplier 1. Mancano account, IBOrderID, ISIN, mercato, valuta fee e settlement |
| CORP    | CurrencyPrimary, AssetClass, Symbol, Description, Conid, Report Date, Date/Time, Quantity, Type, ActionID, LevelOfDetail                                                                                                                                                         | Una riga USD/OPT, quantità negativa, FS, ActionID, DETAIL. Report date diversa dall'evento; ISIN solo in descrizione. Mancano rapporto strutturato, gamba ricevuta, importi e TransactionID                                |

TRNT e CORP sono documentati nella [configurazione Flex](https://www.ibkrguides.com/reportingreference/reportguide/delivery%20configuration%20and%20general%20configuration.htm). STFU ha campi coerenti con lo [Statement of Funds](https://www.ibkrguides.com/reportingreference/reportguide/statement%20of%20fundsfq.htm), ledger per valuta. **STFU è un codice osservato, non elencato nella pagina generale consultata:** il mapping semantico deriva dai campi e non prova stabilità universale del codice.

[Corporate Actions](https://www.ibkrguides.com/reportingreference/reportguide/corporate%20actionsfq.htm) conferma FS come forward split e distingue report date/event date. Una sola gamba negativa OPT, anche con descrizione 10 for 1, non determina contratto ricevuto, quantità o deliverable. L'ISIN nel testo non è un ID strutturato affidabile del contratto.

### 5.2 Relazioni contabili

STFU riporta 53.000 di vendita. La prima TRNT ha quantità -100 e prezzo 530, stesso lordo, con fee -1,49. La seconda è acquisto 100 a 545. Il cash teorico complessivo dei due trade sarebbe -1.501,49, assumendo stessa valuta fee; STFU contiene solo 53.000. È un estratto incompleto. Non sommare STFU e TRNT né dedurre un link dalla coincidenza data/Conid/importo.

Ex/A e O/C richiedono contesto delle opzioni: non qualificano un normale round-trip ETF long. CORP riguarda altro strumento/data, senza collegamento dimostrato alle execution.

### 5.3 Progetto del parser multi-schema

1. Parser CSV lessicale con quoting/BOM, righe fisiche/logiche e limiti risorse; niente split su virgola né unico header globale.
2. Registry di schema per sezione/blocco/account. HEADER registra campi, ordine, duplicati, obbligatori/versione; DATA richiede schema noto e larghezza corretta.
3. Riordinamento di colonne riconosciute accettabile; campi mancanti non diventano zero. Header ripetuti/account concatenati richiedono gestione esplicita. Altri ordini descrittore/codice solo come profili riconosciuti, non correzioni euristiche.
4. BOF/BOA/BOS/EOS/EOA/EOF, se presenti, vanno verificati con account, periodo e checksum. Sono documentati ma assenti nel campione. Senza account serve binding dichiarato e confermato, non nome file.
5. Separare eventi da controlli di saldo e informazioni strumento. Sezioni ignote potenzialmente finanziarie rendono incompleta la copertura; non ignorarle.
6. Leggere tutte le sezioni prima del join per riferimenti provati. Una fonte autoritativa per componente monetaria, le altre come controllo: nessun doppio cash/fee.
7. Diagnostici con sezione/riga/campo. Bloccare l'intero gruppo con dipendenze a exercise/assignment/corporate action irrisolte.

### 5.4 Configurazione da qualificare

Primo subset: account/periodo, timezone/date, TRNT execution, identità strumento verificabile, valuta, principale esatto, commissione con valuta e ID nativi. Richiedere TransactionID e, ove disponibili, TradeID/ExecutionID e riferimenti originali di correzione. I nomi reali degli header CSV vanno confermati con export: le etichette della guida non sono una specifica universale di serializzazione.

Per completezza: informazioni strumenti, [Cash Transactions](https://www.ibkrguides.com/reportingreference/reportguide/cash%20transactionsfq.htm), Statement of Funds non aggregato con link, saldi per valuta, trasferimenti e corporate actions dettagliate. [Financial Instrument Information](https://www.ibkrguides.com/reportingreference/reportguide/financialinstrumentinformationfq.htm) descrive security ID/listing/attributi contrattuali; disponibilità di alcuni identificativi dipende dal prodotto/servizio.

Richiedere campioni di dividendo/ritenuta, interessi, versamento/prelievo, due gambe FX, saldi e correzione. Assenza di una sezione non significa zero movimenti. Questo è un profilo proposto da validare, non supporto già implementato.

## 6. Inventario tastytrade

Schema identico a 21 colonne nei due file: riconoscere header, non nome file. Ordinamento discendente; timestamp con +0100 e +0000.

### 6.1 Tutte le colonne

| Colonna           | cash-settlement / settlements           | Regola                                                             |
| ----------------- | --------------------------------------- | ------------------------------------------------------------------ |
| Date              | 30/30 entrambi, timestamp con offset    | Conservare timestamp/offset e giorno contabile                     |
| Type              | Trade, Money Movement, Receive Deliver  | Classificare insieme a Sub Type/Action                             |
| Sub Type          | 11 / 9 valori distinti                  | Receive Deliver non equivale a normale Trade                       |
| Action            | 18/30 / 24/30                           | BUY_TO_OPEN ecc.; vuoto non significa senza effetto                |
| Symbol            | 22/30 / 29/30                           | Titolo/contratto; identità da provare                              |
| Instrument Type   | Equity Option / Equity Option ed Equity | ETF non distinto nel secondo                                       |
| Description       | Sempre presente                         | Prezzi arrotondati/testo libero, solo diagnostica                  |
| Value             | Sempre presente, firmato                | Principale o valore trasferito, non sempre cash                    |
| Quantity          | Sempre presente, non negativa           | Lato da Action; zero per denaro                                    |
| Average Price     | 22/30 / 29/30                           | Spesso importo già moltiplicato per contratto, firmato/arrotondato |
| Commissions       | Zero/negativo oppure --                 | Distinguere non applicabile e zero                                 |
| Fees              | Zero/negativo                           | Distinto dalla commissione, non risottrarre dopo Total             |
| Multiplier        | 22/30 / 19/30, 100 se compilato         | Non moltiplicare ancora Value/Average Price                        |
| Root Symbol       | 22/30 / 19/30                           | Può differire dal simbolo rettificato                              |
| Underlying Symbol | 22/30 / 19/30                           | Sottostante, non contratto                                         |
| Expiration Date   | 22/30 / 19/30, M/d/yy                   | Regola secolo esplicita o anno a quattro cifre                     |
| Strike Price      | 22/30 / 19/30                           | Identità contratto, non prezzo execution                           |
| Call or Put       | PUT / CALL e PUT                        | Identità contratto                                                 |
| Order #           | 18/30 / 13/30                           | Nove ordini hanno due righe nel primo; non è ID evento             |
| Total             | Sempre presente, firmato                | Somma aritmetica verificata, non prova cash                        |
| Currency          | USD 30/30 entrambi                      | Nessuna prova di report multivaluta/valuta costi distinta          |

Mancano account, ID transazione, ISIN/CUSIP, mercato, saldi, settlement date separata e FX rate.

### 6.2 Categorie e differenze

| File            | Tipo e sottotipo                                                |        Numero | Evidenza                                            |
| --------------- | --------------------------------------------------------------- | ------------: | --------------------------------------------------- |
| cash-settlement | Trade Buy to Open / Sell to Open / Buy to Close / Sell to Close | 5 / 5 / 4 / 4 | 18 trade opzioni, più gambe per ordine              |
| cash-settlement | Money Movement Credit Interest / Balance Adjustment / Transfer  |     5 / 2 / 1 | Interessi, rettifiche fee e trasferimento monetario |
| cash-settlement | Receive Deliver Exercise / Assignment                           |         1 / 1 | Rimozioni opzioni a zero                            |
| cash-settlement | Receive Deliver Cash Settled Exercise / Cash Settled Assignment |         1 / 1 | Cash settlement con fee separata dalla rimozione    |
| settlements     | Trade Buy to Open / Sell to Open / Sell to Close                |     5 / 6 / 2 | 13 trade: 11 opzioni, 2 Equity ordinari             |
| settlements     | Receive Deliver Exercise / Assignment                           |         1 / 3 | Rimozioni opzioni                                   |
| settlements     | Receive Deliver Buy to Open / Sell to Close                     |         3 / 2 | Consegne azioni e una liquidazione cash merger      |
| settlements     | Receive Deliver Reverse Split                                   |             4 | Coppie close/open Equity e contratto rettificato    |
| settlements     | Receive Deliver Expiration / Transfer                           |         2 / 1 | Scadenze e ricezione titoli senza basis             |
| settlements     | Money Movement Balance Adjustment                               |             1 | Rettifica negativa fee                              |

Nessun dividendo, ritenuta, prelievo esplicito o FX. Il Transfer monetario positivo non prova se la controparte sia un altro conto dello stesso utente: classificare deposito esterno senza prova altera i flussi di performance.

### 6.3 Verifica di Total e moltiplicatori

Tutte le **60/60 righe** soddisfano esattamente `Total = Value + Commissions + Fees`, trattando -- come componente non numerica/non applicabile ai soli fini del controllo. Non significa che ogni riga sia cash. I Reverse Split trasferiscono valori fra posizioni; registrarli come cash genera movimenti fittizi, soprattutto se si importa una sola gamba. Ricezione titoli a Total zero modifica quantità ma non fornisce basis. Rimozione opzione a zero modifica posizione. Cash settlement e rimozione sono distinti, non due chiusure da registrare.

Nel primo file ogni Average Price compilato riproduce Value × 1/Quantity: per quattro contratti è già importo per contratto. Moltiplicare ancora per 100 sovrastima di cento volte. Il premio unitario della descrizione è una grandezza differente.

Nel secondo esistono **cinque scostamenti** di Value da Quantity × Average Price: due rettifiche opzioni (un centesimo ciascuna), i due trade Equity (0,45 e 0,29) e cash merger (1,35). Prezzi/descrizioni arrotondati non ricostruiscono cash esatto. Solo per eventi finanziariamente qualificati derivare prezzo da principale/quantità conservando prezzo sorgente e diagnostica; non usare questo per trasformare rettifiche in trade.

Il [supporto ufficiale CSV](https://support.tastytrade.com/support/s/solutions/articles/43000435389) descrive l'export della cronologia nell'indice di ricerca, ma il corpo restituisce una schermata di caricamento: non ricavarne una specifica universale delle colonne. L'[API Transactions](https://developer.tastytrade.com/reference/transactions/getAccountsAccountNumberTransactionsId/) documenta account/ID e importi con effetto Debit/Credit/None. Non dedurre che il CSV esponga quegli ID o le stesse convenzioni di segno.

## 7. Matrice comparativa obbligatoria

Directa indica formato qualificato e codice/documentazione NG: non è stato riletto l'export finanziario privato. Gli stati riguardano la fonte, non la capacità attuale dell'importatore.

| Dimensione                 | Directa                                       | IBKR Trades                                  | IBKR Flex                                         | tastytrade                                                   |
| -------------------------- | --------------------------------------------- | -------------------------------------------- | ------------------------------------------------- | ------------------------------------------------------------ |
| Riconoscimento formato     | S: 12 colonne semicolon/metadato              | S: 21 header; V varianti                     | S: HEADER/DATA, tre schemi                        | S: header 21 comune, nome irrilevante                        |
| Identificativi account     | S: Conto                                      | S: ClientAccountID                           | N nel file; DOC selezionabili                     | N nei CSV; DOC nell'API                                      |
| Identificativi transazioni | S: protocollo/fallback ordine-ruolo limitato  | S: TransactionID; P ordine incompleto        | P: ID TRNT, ActionID CORP, niente STFU            | P: Order # incompleto/multi-gamba; N ID nativo               |
| ISIN                       | S: colonna                                    | N; DOC nel Flex                              | P: solo testo CORP; DOC strutturato configurabile | N                                                            |
| Ticker                     | S: hint con ISIN                              | S: titoli/contratti/FX                       | S: simbolo e Conid                                | S: simbolo, root, sottostante                                |
| Mercato                    | P: listing verificato esternamente            | N                                            | N nel file; DOC selezionabile                     | N                                                            |
| Valuta                     | S: EUR cash; listing può differire            | N: anche commissione ignota                  | S: USD; P valuta fee                              | S: USD; P valuta costi distinta                              |
| Data operazione            | S: giorno italiano                            | S: data/ora; P timezone                      | S: giorno/ora/report date; P timezone             | S: timestamp con offset                                      |
| Data valuta                | S: conservata, booking operativo con consenso | N                                            | N nel file; DOC regolamento                       | N: timestamp non prova settlement                            |
| Acquisti e vendite         | S: BUY/SELL                                   | S; P nessuna azione ordinaria inequivocabile | S: STK/ETF ma BookTrade Ex/A                      | S: opzioni, due trade Equity ordinari, altre consegne        |
| Dividendi                  | S: lordo                                      | N                                            | DOC sezioni monetarie; N nel campione             | N nei CSV; DOC eventi API                                    |
| Ritenute                   | S: associazione provata/scelta valida         | N                                            | DOC codici fiscali; N nel campione                | N; V schema CSV                                              |
| Commissioni                | S: righe separate                             | S: incorporate; P valuta                     | S: TRNT; P completezza/valuta                     | S: Commissions/Fees, -- non è numero                         |
| Depositi e prelievi        | S                                             | N                                            | DOC; N nel campione                               | P: Transfer positivo; N prelievo esplicito                   |
| Conversioni FX             | P: colonna divisa; blocco NG se nonzero       | P: coppia/prezzo, valute cash mancanti       | DOC FOREX; N nel campione                         | N; V export FX                                               |
| Interessi                  | N nel mapping attuale                         | N                                            | DOC CINT/DINT; N nel campione                     | S: cinque Credit Interest nel primo                          |
| Trasferimenti titoli       | N nel mapping                                 | N                                            | DOC sezione trasferimenti; N nel campione         | S: ricezione Equity a zero; P basis                          |
| Split                      | N nel mapping                                 | N                                            | P: gamba OPT FS; DOC corporate                    | S: coppie Equity/Option; P deliverable/metadati              |
| Opzioni                    | N nel formato qualificato                     | S: attributi                                 | P: CORP OPT, campi TRNT vuoti                     | S: attributi, moltiplicatore e valore per contratto          |
| Esercizi e assegnazioni    | N nel mapping                                 | S: A/Ep e consegna; P relazioni              | S: Ex/A; P gambe mancanti                         | S: rimozioni/consegne/cash settlement; P link                |
| Quadratura                 | S: partizione/proiezione; P completezza       | P: quantità/prezzo/fee; manca cash/currency  | P: ledger incompleto, potenziale doppione sezioni | S: equazione riga; P non tutti Total sono cash, niente saldi |
| Deduplicazione             | S: persistente e qualificata                  | P: ID; V equivalenza formati                 | P: ID TRNT, N STFU; V alias                       | P: file identico; V identità evento per overlap              |

## 8. Matrice delle operazioni contabili NG

**A** rappresentabile con servizi esistenti senza perdita di significato; **B** estensione generica senza nuovo modello finanziario; **C** nuova modellazione; **D** informazioni insufficienti. A non significa che il parser nuovo esista già. Le condizioni sono parte della classificazione.

| Operazione                                                                      | Classe                                                             | Impatto e condizione                                                                                                                                    |
| ------------------------------------------------------------------------------- | ------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| BUY/SELL ordinario long, principale/costi nella valuta conto e identità provata | A; nuovo instradamento B                                           | Attività e cash netto esistenti; quantità/prezzo/storia da verificare, niente opening position inventata                                                |
| Trade ordinario USD su conto NG USD gestito                                     | B nel planner, A finanziaria                                       | Estendere il gate EUR e precisione, senza convertire in EUR                                                                                             |
| Fee/commissione incorporata                                                     | B                                                                  | Una sola normalizzazione; non fee separata più Total già netto                                                                                          |
| Dividendo lordo/ritenuta con link provato                                       | A writer, B associazione                                           | Nessun esempio nuovo: D per qualificare il mapping. Mantenere fee/tax distinti                                                                          |
| Versamento/prelievo esterno stessa valuta                                       | A                                                                  | EXTERNAL_CAPITAL; Transfer tastytrade D finché controparte/natura ignote                                                                                |
| Interesse creditore cash-only                                                   | B                                                                  | INCOME esiste; nuovo kind/mapping. Enum INTEREST esiste ma il planner non lo tratta; eventuale attività senza titolo fittizio                           |
| Interesse debitore/costo finanziamento certo                                    | B                                                                  | Spesa, non prelievo di capitale; campioni necessari                                                                                                     |
| Rettifica fee positiva/negativa                                                 | B se provata, altrimenti D                                         | EXPENSE firmata esiste; rimborso non automaticamente reddito/fee negativa di ordine                                                                     |
| Correzione/cancellazione trade importato                                        | B per riconciliazione, D senza link                                | Mai overwrite; audit, riferimento originale e rollback                                                                                                  |
| Short azionario puro/crossing C;O del campione                                  | D per qualifica end-to-end                                         | BUY/SELL e test ROAI short BTC esistono; non provano margine, prestito o parità di tutti i calcolatori. Qualificare prima di decidere B per subset puro |
| Short con margine/prestito/collaterale                                          | C                                                                  | Il solo SELL non modella debiti, prestiti e flussi di margine                                                                                           |
| Opzioni long/short                                                              | C                                                                  | Identità derivato, quantità contratti, multiplier, scadenza/valutazione. Non esiste AssetSubClass OPTION né writer di ciclo vita                        |
| Exercise/assignment fisica                                                      | C                                                                  | Gruppo indivisibile: opzione, consegna, premio/costo, fee/tax e cash. Solo gamba azionaria altera basis e P&L                                           |
| Scadenza opzione                                                                | C                                                                  | Estinzione quantità/costo e P&L senza necessaria cassa; non BUY/SELL gratuito                                                                           |
| Cash settlement opzione                                                         | C                                                                  | Cash più estinzione contratto, senza doppia chiusura                                                                                                    |
| Split/reverse split azionario puro provato                                      | B                                                                  | Riutilizzare AssetProfileSplit; costo totale costante; conflitti, doppia rettifica e metadato globale da governare                                      |
| Rettifica contratto/deliverable non standard                                    | C                                                                  | Non split del sottostante; multiplier 100 non basta                                                                                                     |
| Trasferimento titoli con basis/lotti ignoti                                     | D, supporto generale C                                             | Zero cash non dà costo storico; vietati BUY a zero e deposito equivalente al valore di mercato                                                          |
| Trasferimento titoli con costo/lotti provati                                    | C completo                                                         | Trasferire posizione/basis senza P&L di vendita e con flussi corretti                                                                                   |
| Cash merger con cessazione titolo                                               | D nel campione; B subset provato                                   | Disposizione a controvalore esatto solo con storia, quantità e identità provate; non prezzo arrotondato in descrizione                                  |
| Merger titoli/spin-off/distribuzione in natura                                  | C                                                                  | Allocazione basis e conversione fra strumenti; assenti nei campioni                                                                                     |
| FX fra saldi distinti                                                           | B con conti separati/writer storico; C wallet nello stesso account | Entrambe le gambe/date/valute/costi/link; Trades fornito D                                                                                              |
| Saldo iniziale/finale                                                           | A come controllo                                                   | Non movimento, deposito o apertura automatica                                                                                                           |

Cash quadrato non prova quantità/basis/P&L. Esclusioni di derivati e consegne possono lasciare cash e posizioni incompleti anche se un subset si importa: mostrare copertura parziale, bloccare le dipendenze e non presentare performance complete né inventare posizioni iniziali.

ROI/ROAI, TWR/MWR, calendario P&L e patrimonio storico dipendono da classificazione e confini dei conti. Il campo Tax non garantisce parità fiscale di ogni metrica: preservare i limiti documentati e qualificare le metriche interessate.

## 9. Identificazione strumento e listing

Proporre InstrumentIdentity con identificativi tipizzati/namespace: ISIN, CUSIP, FIGI, Conid IBKR, simbolo broker, asset class; per derivati sottostante verificato, expiry, strike, call/put, multiplier e deliverable. Mai ISIN fittizio per soddisfare l'interfaccia corrente.

- **Strumento:** identità economica/contratto. Conid è nel namespace IBKR, non equivale a ISIN né prova un listing Yahoo.
- **Listing:** strumento su mercato/valuta/provider determinati. Mercato di execution e listing di riferimento possono differire.
- **Sottostante:** non è l'opzione; root/ticker/testo sono indizi.

Trades manca di ID forti del titolo; Flex ha Conid ma non ISIN strutturato/mercato; tastytrade soltanto simboli/attributi. Ricerca ticker produce candidati, non prova identità. Primo IBKR: richiedere ISIN o metadata verificabili e listing; Conid come alias con provenienza. Eventuali servizi autenticati broker richiedono decisione separata.

Il simbolo opzione contiene attributi ma non basta per contratti rettificati. Root e simbolo differiscono nel campione: non rimuovere suffissi “2” o sostituire col sottostante. UI su chiave interna, non symbols[isin], mantenendo AUTOMATIC, CONFIRMATION_REQUIRED/CONFIRMED e UNRESOLVED. Conferma solo fra alternative verificate: digitare ticker non crea prove.

## 10. Multivaluta

Distinguere valuta base broker, valuta listing, valuta principale trade, valuta commissione e valuta cash. Conservare importi/valute originali e relazione di settlement. FX to base valutativo non è necessariamente cambio eseguito.

AccountCashState contiene un solo saldo/valuta per accountId/userId; CashEvent eredita quella valuta. **NG oggi non rappresenta EUR e USD come saldi distinti nello stesso account gestito.** L'array reconciliation della preview non aggiunge supporto di persistenza.

| Alternativa                            | Vantaggio                                            | Costo/limite                                                              | Scelta                                                   |
| -------------------------------------- | ---------------------------------------------------- | ------------------------------------------------------------------------- | -------------------------------------------------------- |
| Conto NG separato per valuta broker    | Riusa ledger e servizi, niente conversioni implicite | Binding a più conti, dedup fra destinazioni, atomicità multi-account e UX | Prima fase, mapping esplicito senza creazione automatica |
| Wallet per valuta nello stesso account | Fedeltà al conto broker                              | Nuovo modello, restore/proiezioni/API/P&L/UI                              | Progetto distinto                                        |
| Conto base con importi convertiti      | Vista valutativa possibile                           | Perde saldi nativi e inventa cash se usato come ledger                    | Non scorciatoia di import                                |

Prima fase: principale, fee, tax e settlement nella valuta del conto. USD/USD richiede estensione del gate EUR/precisione, non FX. Valute con unità minime differenti vanno qualificate separatamente.

FX storico: due componenti collegate con importi/valute espliciti, commissione separata, mapping nel digest. Il rapporto fra importi può controllare l'esecuzione con rounding dichiarato, non essere inventato da quotazione corrente. Non riusare transfer() tale e quale: usa data di oggi e conversione del servizio. Futuro writer storico con importi/date sorgente e lock di tutti i conti, proiezioni nella stessa transazione.

ToCurrencyAtDate è per valutazione, non per colmare valute/importi mancanti. Il classificatore ORDER_FX_SETTLEMENT_UNVERIFIABLE conferma il limite del collegamento cross-currency. Commissioni in terza valuta bloccate inizialmente.

## 11. Deduplicazione fra formati e periodi

### 11.1 IBKR

I campioni non hanno transazioni sovrapposte: Trades 2026, TRNT 2025. TransactionID compare in entrambi, ma nessuna coppia dimostra equivalenza. STFU manca di ID; ActionID CORP può raggruppare più gambe. Non equiparare TransactionID, TradeID, IBOrderID e ActionID.

Separare broker IBKR, formato TRADES_CSV/ACTIVITY_FLEX_CSV e versione. Estendere alla cieca la formula attuale inserendo due formati nella chiave consentirebbe doppioni.

Identità canonica proposta, dopo qualifica dei namespace:

`hash(identityVersion, broker, sourceAccountKey, nativeIdNamespace, nativeId, componentRole)`.

Non eliminare namespace perché le colonne hanno stesso nome: servono overlap e semantica documentata. Ordine raggruppa fill, ID execution/transaction identifica fill. Il ruolo di costo incorporato deriva dall'esecuzione, non dalla riga.

Fingerprint finanziario su contenuto canonico/versionato: identità, tempo contabile, quantità, componenti/valute/tipo. Riga, ordine colonne e sezioni di controllo non devono cambiarlo. Nuovi campi facoltativi richiedono policy di arricchimento, senza overwrite di importi o false correzioni. Correzioni/cancellazioni e output modificati restano bloccati fino a riconciliazione.

TRNT/STFU: evidenze distinte verso lo stesso evento/output, non due cash. Senza relazione provata soltanto candidato manuale/blocco. Non importare summary insieme a execution.

### 11.2 tastytrade

Primo file: nove ordini su due righe, 12 righe senza ordine. Secondo: 17 senza ordine. Un ordine singolo nel campione può comunque avere multi-fill nel completo. Timestamp/simbolo/quantità/Total possono coincidere per due eventi legittimi.

Hash dell'intero file riconosce reupload identico, non overlap, correzioni o eventi identici. Indice di occorrenza/numero riga è instabile. Multinsieme di fingerprint aiuta diagnosi delle cardinalità, non prova identità.

Percorso affidabile: export con ID evento o, in progetto opzionale separato, enrichment API con account/ID e link verificabili. Nessuna API o credenziale richiesta qui. Senza ID: preview con riconciliazione degli overlap, non promessa di dedup equivalente a Directa.

### 11.3 BrokerImportRecord e backup

Subset monovaluta con ID forte: tabella attuale utilizzabile con chiavi canoniche e details versionati, ma estendere interfacce, validatori restore e fingerprint; non basta JSON arbitrario.

Alias multipli/eventi con più cash/attività/FX: preferibili entità evento sorgente, alias di evidenza e relazioni output, senza sovraccaricare orderId/cashReference. Unicità nel dominio broker/account deve impedire reimport scegliendo altro conto NG: la PK account-scoped attuale non lo garantisce.

Mantenere compatibilità Directa, backup/restore e cancellazioni tramite alias legacy/versione, senza ricalcolo retroattivo delle chiavi. La scelta details versionati contro nuove relazioni dipende dal perimetro approvato; nessuna migrazione fatta qui.

## 12. Modifiche architetturali necessarie

Contratto concettuale proposto, non nuove API implementate:

- **Report:** broker, formato/versione, account verificati/dichiarati, periodo, timezone, generazione, sezioni/livelli inclusi e completezza.
- **Evento:** identità canonica/alias/prove, classe economica, gruppo/dipendenze, strumento, giorno operativo, timestamp e settlement distinti.
- **Componenti:** quantità e lato posizione separati; principale, fee/tax con valuta propria; cash esplicito o marcatura non monetaria.
- **Controlli:** saldi, totali di sezione e relazioni fra evidenze; non movimenti da creare automaticamente.
- **Capacità:** subset ammessi per formato, precisione e diagnostici. Riconosciuto ma non supportato deve rimanere visibile e bloccare il gruppo dipendente.

Preservare Directa con test di parità; estrarre soltanto ciò che serve al primo IBKR. Non inferire le capacità dal nome broker né progettare subito un motore finanziario universale.

Modifiche future: registry/DTO; componenti monetarie incorporate; binding account; resolver tipizzato; distinzione effetti/controlli; diagnostici tipizzati invece di testo inglese; writer semplice invariato ove possibile; provenienza/versione/restore; selettore sorgente/UI e traduzioni.

## 13. Strategie e piano per fasi

### 13.1 Confronto delle strategie richieste

| Criterio          | A: Trades, Flex, tastytrade                                      | B: estensioni comuni, primo IBKR, tastytrade, completamento Flex          |
| ----------------- | ---------------------------------------------------------------- | ------------------------------------------------------------------------- |
| Complessità       | Parser iniziale semplice, ma fonte senza valuta/prove            | Progettazione iniziale maggiore, meno contratti specifici                 |
| Riuso             | Rischio rifare binding, componenti e dedup nel Flex              | Alto se guidato dalle esigenze reali del primo IBKR                       |
| Rischio contabile | Alto usando prezzo×quantità per campi mancanti                   | Inferiore con capability/blocchi; alto tentando modello universale subito |
| Campioni          | Trades ricco di opzioni ma nessun caso azionario positivo sicuro | Flex con valuta/Conid ma servono casi positivi e controlli                |
| Copertura         | Esecuzioni, non cronologia cash                                  | Può distinguere eventi/controlli dall'inizio                              |
| Collaudo          | Rapido sui parsing negativi, insufficiente su saldo/performance  | Più esplicito su completezza, dipendenze e ID                             |
| Dati              | Rischio ordine come ID e unico amount                            | Alias/componenti prima di consolidare schema                              |
| Priorità IBKR     | Rispettata, ma possibile parser senza import sicuro              | tastytrade completo prima della quadratura IBKR diluisce priorità         |

**Scelta: B con ordine corretto per la priorità IBKR.** Fondazione condivisa minima e parser Activity Flex per sole execution ordinarie; completare poi la cassa IBKR supportata; tastytrade dopo decisione sugli ID. Non rimandare ogni parte Flex dietro tastytrade e non rendere le opzioni prerequisito implicito.

### 13.2 Prima fase concreta da approvare

**Obiettivo:** un profilo IBKR Activity Flex CSV, un account sorgente, un conto NG e una valuta. Soltanto BUY/SELL ordinari long Equity/ETF, multiplier 1, execution non derivata da esercizio/assegnazione, senza crossing short/correzioni/FX; commissioni nella stessa valuta; strumenti verificati e ID forte. Ledger già attivo, cash su trade date con consenso, settlement conservato solo se presente.

**Prerequisito:** estratto anonimizzato con normale acquisto/vendita, fee, account/currency, security identity/ID, evidenza monetaria e saldo di controllo del subset. I CSV attuali restano casi negativi/complessi, non fixture di successo da far passare. Se manca un prerequisito, preview bloccata, non import stimato.

1. Fissare profilo export e semantica ID con campione positivo; timezone, precisione e campi obbligatori.
2. Discriminanti/binding generici senza alterare Directa; normalizzazione fee incorporate e controlli distinti dagli eventi.
3. Parser multi-schema Flex e resolver con prova d'identità; mostrare eventi non supportati/dipendenze e bloccare gruppi completi.
4. Riutilizzare writer atomico monovaluta e digest; namespace ID indipendente dal formato con legacy preservato. Nessuna promessa Trades/Flex senza overlap qualificato.
5. Sorgente IBKR in UI, diagnostici/preview di quantità, cash e copertura, traduzioni. Nessuna apertura automatica ledger/saldo.
6. Qualifica con campioni positivi, estratti completi anonimizzati e test mirati persistenza/reimport, non solo sintetici.

**Criteri d'uscita:** cash nativo e quantità corretti, fee/tax una volta, identità/listing provati, origine/versione conservate, zero scritture preview, rollback, digest e concorrenza, reimport/overlap con ID dimostrati, esclusioni/incompletezza visibili e parità Directa. Non misurare successo soltanto dal numero di righe accettate.

### 13.3 Fasi successive

| Fase                          | Contenuto                                                                              | Gate                                                                                |
| ----------------------------- | -------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| 2: cash IBKR                  | Depositi/prelievi, spese/interessi, dividendi/ritenute, collegamento TRNT/cash e saldi | Campioni e classificazione economica, controparte trasferimenti                     |
| 3: alias/storico              | Trades/Flex, correzioni/cancellazioni e configurazioni differenti                      | Overlap degli stessi eventi, ID qualificati, audit/restore                          |
| 4: tastytrade semplice        | Equity ordinarie e movimenti cash senza dipendenze derivati                            | Account e ID evento; non solo Order #                                               |
| 5: FX/trasferimenti storici   | Due conti valutari e importi espliciti, atomicità                                      | Entrambe le gambe/costi, provenance cambio e test performance; writer storico       |
| Progetto finanziario distinto | Opzioni, margine/short completo, corporate actions complesse                           | Modello, fonti di valutazione/lotti e test quantitativi prima del parser produttivo |

## 14. Rischi, campioni aggiuntivi e decisioni aperte

### 14.1 Campioni necessari

| Priorità      | Materiale                                                                                                                                       | Prova richiesta                                             |
| ------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------- |
| P0 IBKR       | Flex buy/sell long ordinario Equity/ETF, account, valute, security metadata/ID; cash e saldi                                                    | Percorso positivo senza eventi derivati                     |
| P0 identità   | Stesse execution in Trades/Flex; due Flex con colonne/sezioni diverse                                                                           | Namespace ID, stabilità e multi-fill                        |
| P1 cash       | Dividendo/ritenuta, interessi credit/debit, versamento/prelievo/trasferimento, fee tardiva                                                      | Link, date, classificazione e assenza doppio cash           |
| P1 robustezza | Due eventi identici con ID diversi, annullamento/correzione con originale, overlap e parziali                                                   | Identità distinta da uguaglianza economica, audit/conflitti |
| P1 tastytrade | Export identici e sovrapposti, multi-fill, variante con account/ID o API associabile                                                            | Sufficienza ID/binding e limiti CSV                         |
| P1 valuta     | Due valute, FX completo, commission currency, saldi; fee in terza valuta                                                                        | Entrambe le gambe senza cambio implicito                    |
| P2 complessi  | Cicli opzioni long/short, exercise fisico/cash, assignment, expiry, adjusted deliverable, cash-in-lieu, trasferimento con lotti, crossing short | Quantità/basis/P&L e margine se applicabile                 |
| P2 corporate  | Merger cash completo, cambio titoli/spin-off, revisione/cancellazione                                                                           | Rapporti/identità, basis e assenza doppio split             |

Fixture future sintetiche minime: header, numeri, ID artificiali, due fill stesso ordine, due eventi identici con ID distinti, fee incorporata/separata, controllo saldo, relazione ambigua. Campioni di qualifica anonimizzati fuori repository finché esaminati. CC0 non garantisce assenza di dati personali: non copiare descrizioni libere, nomi o riferimenti di conto.

### 14.2 Decisioni prima di sviluppare

1. Confermare Activity Flex CSV come primo formato, invece di forzare il Trades incompleto.
2. Approvare profilo obbligatorio e policy per sezioni mancanti/account dichiarato/periodo incompleto. Default raccomandato: blocco, eventuale subset delimitato senza dipendenze irrisolte.
3. Confermare conti NG separati per valuta; wallet interni e FX separati dalla prima fase.
4. Scegliere prove accessibili per Conid → strumento → listing senza hardcode/ticker-only.
5. Decidere persistenza di ID/versioni/alias, dominio di unicità e compatibilità restore/mapping a più conti.
6. Decidere tastytrade preview-only senza ID forti oppure studio separato di fonte arricchita/API.
7. Confermare esclusioni: opzioni e consegne dipendenti, short non qualificato, FX e corporate complesse. Saldo negativo ammesso non prova supporto al margine.

**Raccomandazione finale:** approvare prima IBKR Flex con perimetro stretto, estensioni comuni guidate da prove e campioni positivi aggiuntivi. Non avviare due importer completi né promettere opzioni, multivaluta e dedup cross-format dai soli estratti. Attendere revisione/approvazione di questa analisi prima dell'implementazione.

## 15. Fonti e verifiche riproducibili

Fonti primarie consultate il 29 novembre 2026:

- [Campioni e licenza al commit esaminato](https://github.com/wrench7/broker-export-formats/tree/39660291dd9677c8638a13b728281995489e84c5): quattro file integralmente letti; schema/valori derivano dai file, non dal README.
- [IBKR Flex Queries](https://www.ibkrguides.com/complianceportal/flexqueries.htm): configurazione per campo, non formato fisso universale.
- [IBKR Delivery/General Configuration](https://www.ibkrguides.com/reportingreference/reportguide/delivery%20configuration%20and%20general%20configuration.htm): codici/descrittori, configurazione account/date.
- [IBKR Trades Flex](https://www.ibkrguides.com/reportingreference/reportguide/tradesfq.htm): campi opzionali e livelli di dettaglio, non tutti presenti nei campioni.
- [IBKR Statement of Funds](https://www.ibkrguides.com/reportingreference/reportguide/statement%20of%20fundsfq.htm): ledger valutario/codici cash; STFU associato per inferenza dai campi, non tabella codici consultata.
- [IBKR Corporate Actions](https://www.ibkrguides.com/reportingreference/reportguide/corporate%20actionsfq.htm): FS/RS, date e identificativi.
- [IBKR Cash Transactions](https://www.ibkrguides.com/reportingreference/reportguide/cash%20transactionsfq.htm): informazioni monetarie/account/valute/relazioni.
- [IBKR Financial Instrument Information](https://www.ibkrguides.com/reportingreference/reportguide/financialinstrumentinformationfq.htm): identificativi e attributi contrattuali.
- [IBKR Codes](https://www.ibkrguides.com/reportingreference/reportguide/codes_quarterly.htm): A/Ex/Ep/P e apertura/chiusura.
- [tastytrade CSV export](https://support.tastytrade.com/support/s/solutions/articles/43000435389): disponibilità export; corpo non leggibile nello strumento web, non usato come specifica di colonne.
- [tastytrade Transaction By ID](https://developer.tastytrade.com/reference/transactions/getAccountsAccountNumberTransactionsId/): account/ID ed effetti monetari API, non equivalenza automatica con CSV.

Verifiche locali: 4 letture integrali/hash, 9 + 4 + 30 + 30 record dati, tre schemi Flex, larghezze coerenti, 60 equazioni Total, cinque discrepanze di prezzo medio, ID/account CSV tastytrade assenti e nessun overlap delle execution IBKR. Le somme dei Total non sono saldi certificati.

Controlli di consegna: formattazione/struttura Markdown, riferimenti locali e stato Git limitato a questo nuovo documento. Nessun test pesante necessario/eseguito, nessuna nuova qualifica finanziaria dichiarata. Nessun commit, push o pubblicazione.

### Riferimenti diretti al codice

- [Contratto adattatori](../apps/api/src/services/import/broker/broker-adapter.ts): BrokerAdapter.
- [Contratti condivisi](../libs/common/src/lib/interfaces/broker-import.interface.ts): BrokerSourceRow, BrokerImportInput/Preview/Provenance e identità/diagnostici.
- [Planner e writer](../apps/api/src/services/import/broker/broker-import.service.ts): BrokerImportService.run, brokerHash, brokerOutputFingerprint.
- [Adattatore Directa](../apps/api/src/services/import/broker/directa.adapter.ts): recognizes, parse, italiana, incomeGroup.
- [Costi](../apps/api/src/services/import/broker/cost-association.ts): compatibleCost e automaticallyMatchesCost.
- [Resolver](../apps/api/src/services/import/broker/broker-instrument-resolver.service.ts): resolve, published, figi, quote.
- [DTO](../apps/api/src/services/import/broker/broker-import.dto.ts) ed [endpoint](../apps/api/src/app/endpoints/import/broker-import.controller.ts): validazione e gate di accesso.
- [Ledger](../apps/api/src/app/account-balance/cash-management.service.ts): runInAccounts, importBrokerBatch, orderAmount, transfer, exportBrokerProvenance.
- [Classificatore cash](../apps/api/src/app/account-balance/cash-event-classifier.ts): flussi esterni/reddito/spese e settlement non verificabile.
- [Schema](../prisma/schema.prisma): BrokerImportRecord, AccountCashState, CashEvent, AssetProfileSplit, Type e AssetSubClass.
- [Cambio](../apps/api/src/services/exchange-rate-data/exchange-rate-data.service.ts): toCurrencyAtDate e toCurrency.
- [Split](../apps/api/src/services/asset-profile-split/asset-profile-split.helper.ts) e [servizio](../apps/api/src/services/asset-profile-split/asset-profile-split.service.ts): adjustActivityBySplits e upsert; [lettura attività](../apps/api/src/services/activities/activities.service.ts) applica le rettifiche.
- [Dialogo](../apps/client/src/app/components/broker-import-dialog/broker-import-dialog.component.ts) e [template](../apps/client/src/app/components/broker-import-dialog/broker-import-dialog.html): payload, loadPreview e scelte per ISIN.
- [Integrazione Directa](../apps/api/src/services/import/broker/broker-import.integration.spec.ts): baseline transazionale e reimport da preservare.
- [Test short ROAI](../apps/api/src/services/portfolio/calculator/roai/portfolio-calculator-btcusd-short.spec.ts): evidenza limitata, non qualifica completa short/margine.
- [Guida tecnica Directa](ng-directa-import.md) e [qualifica fase 2](ng-directa-phase2-validation.md): baseline NG e limitazioni già documentate.

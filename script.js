'use strict';

// Depende de regras.js (TIPO, PROXIMO_TIPO, normalizarLista, ...) e de metricas.js
// (Metricas), carregados antes.

Metricas.marcar('script_inicio');
Metricas.observar();

// ---------------------------------------------------------------------------
// Ambiente e endpoints
// ---------------------------------------------------------------------------
// No app (Tauri), a ponte com o lado nativo é injetada antes de qualquer script da página.
const ponteNativa = window.__TAURI_INTERNALS__;
const isApp = typeof ponteNativa?.invoke === 'function';
// App, não navegador: sem seleção de texto fora dos campos (style.css, html.app).
if (isApp) document.documentElement.classList.add('app');

// Um único pedido traz os dois pares (na Binance, "symbols" com 1 a 20 pares pesa 2,
// o mesmo que um par só).
const SIMBOLO_BRL = 'BTCBRL';
const SIMBOLO_USDT = 'BTCUSDT';
const URL_TICKERS = `https://api.binance.com/api/v3/ticker/24hr?symbols=${encodeURIComponent(JSON.stringify([SIMBOLO_BRL, SIMBOLO_USDT]))}`;
// WebSocket da Binance (stream combinado <par>@miniTicker): preço a cada ~1 s, sem requisições.
// O miniTicker traz só o que a tela usa (fechamento, abertura, máxima e mínima de 24 h), em
// menos da metade dos bytes do <par>@ticker; a variação percentual é calculada aqui, pela
// abertura (variacaoPercentual, em regras.js).
// O REST acima busca o 1º preço na abertura e serve de reserva quando o WebSocket cai.
// O BTC/USDT só é assinado com a página visível (ver ajustarAssinaturas).
const STREAM_BRL = `${SIMBOLO_BRL.toLowerCase()}@miniTicker`;
const STREAM_USDT = `${SIMBOLO_USDT.toLowerCase()}@miniTicker`;
const URL_WS_BASE = 'wss://stream.binance.com:9443/stream?streams=';
const URL_USD_BRL = 'https://economia.awesomeapi.com.br/json/last/USD-BRL';
const URL_TAXAS = 'https://mempool.space/api/v1/fees/precise';
// Gráfico: o iframe do widget "symbol-overview" do TradingView, com as opções (bloco
// .grafico-opcoes do index.html) codificadas depois do "#". Nenhum script do TradingView
// roda na página: ele teria acesso à ponte com o lado nativo (window.__TAURI_INTERNALS__).
const URL_GRAFICO = 'https://s.tradingview.com/embed-widget/symbol-overview/?locale=br#';

const CHAVE_ALERTAS = 'alertasjson';
const CHAVE_ESTADO = 'ultimoEstado';     // último estado exibido (ver "Último estado salvo")
const CHAVE_COMPACTO = 'modoCompacto';   // só no navegador; no app, o modo fica no .ini (lado nativo)

// ---------------------------------------------------------------------------
// Tempos (ms). Cada ciclo espera "mínimo + aleatório(0..variação)" entre as
// atualizações, para não sincronizar picos de requisição.
// ---------------------------------------------------------------------------
const PRECO_INTERVALO_MIN = 3000;
const PRECO_INTERVALO_VARIACAO = 3000;
// Taxas: o intervalo acompanha a atividade recente (intervaloPorAtividade, em regras.js).
// Vai de 1 min, quando as últimas TAXAS_JANELA consultas mudaram, a 5 min, quando nenhuma
// mudou. "Mudar" é alguma taxa se afastar TAXAS_LIMIAR_VARIACAO (5%) do valor da última mudança.
const TAXAS_INTERVALO_MIN = 60000;
const TAXAS_INTERVALO_MAX = 300000;
const TAXAS_INTERVALO_VARIACAO = 10000;
const TAXAS_JANELA = 4;
const TAXAS_LIMIAR_VARIACAO = 0.05;
// Dólar comercial: a AwesomeAPI sem chave mantém cache de 1 min e tem cota mensal, então
// nunca menos que 60 s. Fora do pregão a cotação não muda: depois de DOLAR_TOLERANCIA
// consultas iguais, o intervalo dobra a cada consulta, até 10 min; a 1ª mudança volta aos
// 60 s (intervaloComRecuo, em regras.js).
const DOLAR_INTERVALO_MIN = 60000;
const DOLAR_INTERVALO_MAX = 600000;
const DOLAR_INTERVALO_VARIACAO = 10000;
const DOLAR_TOLERANCIA = 3;

const WS_LIMITE_SILENCIO = 10000;  // nenhuma mensagem (BRL ou USDT) por 10 s: conexão considerada perdida
const WS_ESPERA_SONDA = 5000;      // só com BTC/BRL assinado: silêncio que leva a perguntar se a conexão vive
const WS_RECONEXAO_MIN = 1000;     // espera da 1ª reconexão; dobra a cada tentativa
const WS_RECONEXAO_MAX = 60000;
const TIMEOUT_REQUISICAO = 8000;
const ESPERA_REPETIR_ESTADO_JANELA = 10000; // espera longa do estado da janela falhou: tenta de novo
const ESPERA_AVISO_ATALHO = 15000;          // aviso de atalho global em uso fecha sozinho
const ESPERA_1A_ATUALIZACAO = 60000;         // versão nova: 1 min depois de abrir, para não pesar na abertura...
const INTERVALO_ATUALIZACAO = 24 * 60 * 60 * 1000; // ...e uma vez por dia
const ESPERA_RESULTADO_VERSAO = 5000;         // resultado da procura pelo clique; depois, volta a versão
const ESPERA_REPETIR_ALERTAS = 1000;         // leitura dos alertas falhou: tenta mais uma vez
const SILENCIO_PADRAO = 15000;
const SILENCIO_APOS_CARREGAR = 5000;
// Alarme: o som toca TOQUES_ALARME vezes quando o diálogo aparece e para. Sem movimento
// (mouse, tecla ou clique) por ESPERA_OCULTAR_ALARME depois do último toque, o diálogo sai
// da tela sem desativar o alerta; o 1º movimento o traz de volta com TOQUES_AO_REAPARECER,
// e daí ele fica até o OK.
const TOQUES_ALARME = 3;
const TOQUES_AO_REAPARECER = 1;
const ESPERA_OCULTAR_ALARME = 2 * 60 * 1000;
const LIMITE_INATIVIDADE = 1000 * 1000; // ~17 min sem mouse/teclado pausa o monitoramento
const INTERVALO_VERIFICAR_INATIVIDADE = 1000;
const INTERVALO_SALVAR_ESTADO = 30000;  // no máximo uma gravação do último estado a cada 30 s
const ESPERA_OCIOSA_GRAFICO = 300;      // prazo máximo do requestIdleCallback que monta o gráfico
// Geometria do gráfico: o quadro (fundo preto opaco) cobre a tabela de máximas/mínimas/
// taxas com SOBRA_GRAFICO px a mais de cada lado. A borda de cima fica sobre a linha
// separadora da tabela, então a distância até a data e hora é a mesma de sem o gráfico.
// A altura é a da tabela (o gráfico ocupa a mesma área que as taxas: a janela do app termina
// logo abaixo dela nos dois casos), sem passar do fim da janela. O widget usa "autosize" e
// preenche o quadro.
const SOBRA_GRAFICO = 2;
const INTERVALO_RELATORIO_METRICAS = 5 * 60 * 1000;
const ESPERA_MAX_RELATORIO_ABERTURA = 15000; // após o 1º preço, se o gráfico não carregar antes
const MAX_FALHAS = 10;             // falhas seguidas da cotação BTC/BRL antes de pausar (só sem alertas cadastrados)
// Falhas seguidas da fonte de um campo em que o último valor (salvo ou novo) continua na tela.
// Vale para todos: preço BRL e USDT (Binance), dólar comercial (AwesomeAPI) e taxas (mempool.space).
// Sem nenhum valor na tela (1ª execução), a 1ª falha já mostra "Sem Dados".
const CICLOS_ANTES_SEM_DADOS = 3;

// ---------------------------------------------------------------------------
// Formatadores (criados uma vez só)
// ---------------------------------------------------------------------------
const formatoBRL = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });
const formatoUSD = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'USD' });
const formatoTaxa = new Intl.NumberFormat('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
// Valor do alerta no campo de edição: "500.000,5" (sem "R$"), lido de volta por converterValor.
const formatoEdicao = new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 2 });
const formatoData = new Intl.DateTimeFormat('pt-BR', { day: '2-digit', month: '2-digit', year: '2-digit' });
const formatoHora = new Intl.DateTimeFormat('pt-BR', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });

// O espaço antes da seta e a largura dela vêm do style.css (#info-seta), não do texto.
const SETA_POR_DIRECAO = { [-1]: '↓', 0: '↔', 1: '↑' };
const SEM_VALOR = '—';
// Web Animations API: reinicia o "surgimento" da seta sem forçar reflow.
const ANIMACAO_SETA = [{ opacity: 0 }, { opacity: 1 }];
const DURACAO_ANIMACAO_SETA = 1000;

// ---------------------------------------------------------------------------
// Estado
// ---------------------------------------------------------------------------
let ativo = false;
let pausaManual = false;          // pausa pelo botão ou por falhas: só retoma com clique
let geracaoCiclo = 0;             // invalida respostas de ciclos já encerrados
let controleCiclo = new AbortController(); // cancela as requisições em andamento ao pausar
let carregado = false;            // já chegou o 1º preço novo
let conteudoVisivel = false;      // a tela de carregamento já saiu (estado salvo ou 1º preço)
let exibindoEstadoSalvo = false;  // a tela mostra o último estado salvo, ainda sem dados novos
let estadoAtual = null;           // último estado com dados novos, para gravar
let ultimaGravacaoEstado = 0;

// Últimos valores válidos. Continuam na tela por CICLOS_ANTES_SEM_DADOS falhas.
let ultimoPrecoBRL = NaN;
let ultimoPrecoUSD = NaN;
let ultimaCotacaoDolar = NaN;
let precoAnterior = NaN;          // referência da seta de direção
let falhasBRL = 0;
let falhasUSD = 0;
let falhasDolar = 0;
let falhasTaxas = 0;
// Valores na tela (salvos ou novos; NaN/false em "Sem Dados"). Só para exibição: o estado
// salvo nunca entra nos alarmes, que usam ultimoPrecoBRL.
let precoBRLExibido = NaN;
let precoUSDExibido = NaN;
let taxasNaTela = false;
// Grupos de campos que ainda mostram o valor do estado salvo: ficam esmaecidos até a fonte
// deles responder (ou até virarem "Sem Dados"). Ver marcarSalvo/marcarAtualizado.
const gruposSalvos = new Set();

// Cadeias que ligam e desligam conforme a necessidade (ver ajustarFontes).
let precosLigados = false;        // REST + WebSocket de preços
const fontes = {
	// "respondidaEm": Date.now() da última resposta boa (ver esperaDoIntervaloMinimo).
	taxas: { ligada: false, geracao: 0, respondidaEm: 0 },
	dolar: { ligada: false, geracao: 0, respondidaEm: 0 },
};
// Ritmo das consultas (regras.js): o dólar recua quando a cotação para; as taxas seguem a atividade.
let ritmoDolar = { intervalo: DOLAR_INTERVALO_MIN, semMudanca: 0 };
let cotacaoDolarConsultada = NaN; // última cotação recebida (para saber se mudou)
let historicoTaxas = [];          // por consulta: true se as taxas mudaram além do limiar
let referenciaTaxas = null;       // taxas da última mudança (ou da 1ª leitura)

let ws = null;                    // conexão atual com o stream da Binance
let wsSaudavel = false;           // recebendo BTC/BRL pelo WebSocket: o polling REST fica parado
let wsTentativas = 0;             // reconexões seguidas sem receber preço (define a espera)
let wsComUsdt = false;            // a conexão atual assina o BTC/USDT (false: só o BTC/BRL)
let wsIdControle = 0;             // id da última mensagem de controle enviada (SUBSCRIBE etc.)
let cadeiaRestAtiva = false;      // há uma consulta REST de preço agendada ou em andamento
let ultimaMensagemBRL = 0;        // performance.now() da última mensagem de BTC/BRL pelo WebSocket

let alertas = [];                 // lista em memória (normalizada e ordenada): fonte da verdade no JS
let alarmesSilenciados = false;
// Alarmes disparados que ainda esperam o OK, por id do alerta:
// { alerta, situacao: 'fila' | 'tela' | 'oculto', reapareceu, fimDosToques }.
// Os da fila e da tela impedem novos disparos (um alarme por vez); os ocultos não.
const alarmesPendentes = new Map();
let audioAlerta = null;
let controleSom = null;           // AbortController da sequência de toques em andamento
let ultimoMovimento = 0;          // Date.now() do último mouse/tecla/clique do usuário
let ultimaPosicaoMouse = null;    // "screenX,screenY" do último mousemove que contou

let graficoVisivel = false;       // escolha do usuário pelo botão ⇄ (padrão: atributo "hidden" de #grafico no HTML)
let graficoLiberado = false;      // a abertura já passou do ponto em que o gráfico pode ser montado (aposCarregarPagina)
let compacto = false;             // modo compacto: classe "compacto" no <html> (no app, vem do protocolo do app na abertura)
let filaCompacto = Promise.resolve(); // pedidos de redimensionamento ao lado nativo, na ordem dos cliques
// Camada da janela no app: 'normal', 'topo' (fixada acima das outras) ou 'fundo' (atrás das
// outras e fora da barra de tarefas; src/fundo.rs). O lado nativo decide e devolve a real.
let camada = 'normal';
let camadaPedida = 'normal';          // a do último clique (vários cliques seguidos seguem dela)
let filaCamada = Promise.resolve();   // pedidos ao lado nativo, na ordem dos cliques
let pedidosCamada = 0;                // pedidos na fila ainda sem resposta
let monitorarInatividade = true;  // só na camada normal (fixada ou no fundo, o app fica à vista)
// Estado da janela na camada fundo, calculado pelo lado nativo (src/vigia.rs):
// - coberta por outras janelas: conta como oculta (liga só o que liga minimizada);
// - usuário ausente (sem tecla nem mouse em lugar nenhum há ~17 min): pausa como na
//   inatividade, e a 1ª tecla ou movimento em qualquer janela retoma.
let janelaCoberta = false;
let usuarioAusente = false;
// Na camada fundo, com alarme na tela uma faixa fica acima de todas as janelas (destacar_alarme).
let destaquePedido = false;
let textoDestaquePedido = '';
let filaDestaque = Promise.resolve();
let ultimaInteracao = Date.now();
// Um alarme disparou e ainda não houve atividade depois dele: a inatividade não pausa até o
// usuário voltar (e só conta os ~17 min a partir dessa atividade).
let alarmeSemAtividade = false;

const timers = { relogio: 0, preco: 0, taxas: 0, dolar: 0, silencio: 0, ocultarAlarme: 0, wsVigia: 0, wsSonda: 0, wsReconexao: 0 };

const el = id => document.getElementById(id);

/** Elementos usados com frequência, capturados uma vez no carregamento. */
let ui = null;

function capturarElementos() {
	ui = {
		preco: el('info-price'),
		usdt: el('info-usdt'),
		dolarImplicito: el('dolar-implicito'),
		dolarComercial: el('dolar-comercial'),
		sinal: el('info-sinal'),
		percentual: el('info-percent'),
		seta: el('info-seta'),
		horario: el('info-time'),
		maxima: el('highPrice'),
		minima: el('lowPrice'),
		faixaMaxima: el('faixaMaxima'),
		faixaMinima: el('faixaMinima'),
		maximaUSD: el('highPriceDol'),
		minimaUSD: el('lowPriceDol'),
		taxas: Object.fromEntries(CAMPOS_TAXAS.map(campo => [campo, el(campo)])),
		overlay: el('overlay'),
		grafico: el('grafico'),
		tabelaInfo: document.querySelector('.bottom-left-info table'),
		separadorInfo: document.querySelector('.bottom-left-info .separator'),
		graficoModelo: el('grafico-modelo'),
		modal: el('modalAlerta'),
		darkback: el('darkback'),
		campoValor: el('valorAlerta'),
		corpoTabela: el('alertasTabela').tBodies[0],
	};
	ui.grupos = {
		brl: [ui.preco, document.querySelector('.percentual'), ui.maxima, ui.minima, ui.faixaMaxima, ui.faixaMinima],
		usdt: [ui.usdt, ui.maximaUSD, ui.minimaUSD],
		dolarImplicito: [ui.dolarImplicito],
		dolarComercial: [ui.dolarComercial],
		taxas: Object.values(ui.taxas),
	};
}

/** O grupo passa a mostrar o valor do estado salvo (esmaecido). */
function marcarSalvo(grupo) {
	gruposSalvos.add(grupo);
	for (const elemento of ui.grupos[grupo]) elemento.classList.add('desatualizado');
}

/** A fonte do grupo respondeu (ou o grupo virou "Sem Dados"): sai o esmaecimento. */
function marcarAtualizado(grupo) {
	if (!gruposSalvos.delete(grupo)) return; // só mexe no DOM uma vez
	for (const elemento of ui.grupos[grupo]) elemento.classList.remove('desatualizado');
}

/** Só altera o DOM quando o texto muda (atribuir textContent sempre invalida o layout). */
function definirTexto(elemento, texto) {
	if (elemento.textContent !== texto) elemento.textContent = texto;
}

// ---------------------------------------------------------------------------
// Rede
// ---------------------------------------------------------------------------

/** Sinal que aborta por timeout ou quando o monitoramento é pausado. */
function sinalRequisicao() {
	const limite = AbortSignal.timeout(TIMEOUT_REQUISICAO);
	return typeof AbortSignal.any === 'function' ? AbortSignal.any([controleCiclo.signal, limite]) : limite;
}

async function buscarJSON(url) {
	const resposta = await fetch(url, { signal: sinalRequisicao(), cache: 'no-store' });
	if (!resposta.ok) throw new Error(`HTTP ${resposta.status} em ${url}`);
	return resposta.json();
}

function paraNumero(valor, campo) {
	const numero = parseFloat(valor);
	if (!Number.isFinite(numero)) throw new Error(`Campo "${campo}" inválido: ${valor}`);
	return numero;
}

/**
 * Preço do par: além de número, positivo. Um "0.00000000" (par suspenso, resposta degradada)
 * dispararia todos os alertas "menor"; conta como falha da fonte, como um campo inválido.
 */
function paraPreco(valor, campo) {
	const preco = paraNumero(valor, campo);
	if (preco <= 0) throw new Error(`Campo "${campo}" sem preço positivo: ${valor}`);
	return preco;
}

/**
 * Variação percentual de 24 h pela abertura, a mesma conta no REST e no WebSocket (o
 * miniTicker não traz o percentual pronto). Sem abertura válida, vale o percentual que
 * a Binance mandou, se houver.
 */
function lerVariacao(preco, abertura, campoAbertura, percentualPronto) {
	const calculada = variacaoPercentual(preco, parseFloat(abertura));
	if (Number.isFinite(calculada)) return calculada;
	if (percentualPronto !== undefined) return paraNumero(percentualPronto, 'priceChangePercent');
	throw new Error(`Campo "${campoAbertura}" inválido: ${abertura}`);
}

function lerTicker(dados) {
	const preco = paraPreco(dados.lastPrice, 'lastPrice');
	return {
		preco,
		variacao: lerVariacao(preco, dados.openPrice, 'openPrice', dados.priceChangePercent),
		maxima: paraNumero(dados.highPrice, 'highPrice'),
		minima: paraNumero(dados.lowPrice, 'lowPrice'),
	};
}

/** Lê o ticker de uma mensagem do WebSocket (campos c, o, h, l do miniTicker da Binance). */
function lerTickerWs(dados) {
	const preco = paraPreco(dados.c, 'c');
	return {
		preco,
		variacao: lerVariacao(preco, dados.o, 'o', dados.P),
		maxima: paraNumero(dados.h, 'h'),
		minima: paraNumero(dados.l, 'l'),
	};
}

/**
 * Extrai um par da resposta da Binance. Um campo inválido afeta só aquele par.
 * @returns {{ticker?: object, erro?: Error}}
 */
function extrairTicker(porSimbolo, simbolo, erroRede) {
	if (erroRede) return { erro: erroRede };
	const dados = porSimbolo.get(simbolo);
	if (!dados) return { erro: new Error(`Par ${simbolo} ausente na resposta da Binance`) };
	try {
		return { ticker: lerTicker(dados) };
	} catch (erro) {
		return { erro };
	}
}

// ---------------------------------------------------------------------------
// Ciclos de atualização (cadeias de setTimeout: a próxima execução só é
// agendada quando a atual termina, então requisições nunca se sobrepõem)
// ---------------------------------------------------------------------------

/** A cadeia de preços (REST e WebSocket) desta geração ainda é a que vale. */
function cicloAtual(geracao) {
	return ativo && geracao === geracaoCiclo;
}

/** O mesmo para as cadeias do dólar comercial e das taxas, que ligam e desligam à parte. */
function fonteAtual(nome, geracao) {
	return ativo && fontes[nome].ligada && geracao === fontes[nome].geracao;
}

function agendar(nome, funcao, minimo, variacao, geracao) {
	clearTimeout(timers[nome]);
	const espera = minimo + Math.floor(Math.random() * (variacao + 1));
	const previsto = performance.now() + espera;
	timers[nome] = setTimeout(() => {
		// Atraso em relação ao previsto: revela timers estrangulados (ex.: janela minimizada).
		Metricas.registrar(`atraso_timer:${nome}`, performance.now() - previsto, { comTempo: true });
		funcao(geracao);
	}, espera);
}

function iniciarCiclos() {
	ativo = true;
	controleCiclo = new AbortController();
	ajustarFontes();
}

function pararCiclos() {
	ativo = false;
	controleCiclo.abort();
	desligarPrecos();
	desligarFonte('taxas');
	desligarFonte('dolar');
}

// ---------------------------------------------------------------------------
// Fontes ligadas só quando são necessárias (banda)
//
// fontesNecessarias (regras.js) diz o que buscar: preços com a página visível ou, oculta,
// com algum alerta ativo; dólar comercial só com ela visível; taxas só visível e fora do
// modo compacto; o gráfico idem (ver atualizarGrafico). ajustarFontes liga e desliga cada
// cadeia quando algo disso muda: visibilidade, modo compacto, alertas, pausa. Com a página
// oculta e um alerta ativo, o WebSocket assina só o BTC/BRL (ver ajustarAssinaturas).
//
// Uma fonte religada mostra o último valor esmaecido até responder, como o estado salvo.
// Preços desligados nunca entram nos alarmes: ultimoPrecoBRL vira NaN.
// ---------------------------------------------------------------------------

/**
 * A página conta como visível? No navegador, sempre: a aba em segundo plano mostra o preço
 * no título. No app (o título da janela é fixo), vale a visibilidade real, mas só depois do
 * 1º preço: a abertura nunca espera por ela. Coberta por outras janelas (camada fundo, avisado
 * pelo lado nativo) conta como oculta: o Chromium só vê "hidden" com a janela minimizada.
 */
function paginaVisivel() {
	if (!isApp || !carregado) return true;
	return document.visibilityState === 'visible' && !janelaCoberta;
}

function necessidades() {
	return fontesNecessarias({ ativo, visivel: paginaVisivel(), compacto, alertaAtivo: existeAlertaAtivo(alertas) });
}

function ajustarFontes() {
	const precisa = necessidades();
	if (precisa.precos !== precosLigados) {
		if (precisa.precos) ligarPrecos();
		else desligarPrecos();
	}
	for (const nome of ['taxas', 'dolar']) {
		if (precisa[nome] === fontes[nome].ligada) continue;
		if (precisa[nome]) ligarFonte(nome);
		else desligarFonte(nome);
	}
	ajustarAssinaturas();
	atualizarGrafico();
	conferirAtualizacao();
	atualizarRelogio();
}

function ligarPrecos() {
	precosLigados = true;
	Metricas.contar('fonte:ligada:precos');
	const geracao = ++geracaoCiclo;
	// Valores que ficaram na tela enquanto a fonte esteve desligada: esmaecidos até o novo chegar.
	if (Number.isFinite(precoBRLExibido)) {
		exibindoEstadoSalvo = true;
		marcarSalvo('brl');
	}
	if (Number.isFinite(precoUSDExibido)) marcarSalvo('usdt');
	if (Number.isFinite(precoBRLExibido / precoUSDExibido)) marcarSalvo('dolarImplicito');
	cadeiaRestAtiva = true;
	atualizarPrecos(geracao); // REST: 1º preço rápido
	conectarWebSocket(geracao);
}

function desligarPrecos() {
	if (precosLigados) Metricas.contar('fonte:desligada:precos');
	precosLigados = false;
	geracaoCiclo++;
	fecharWebSocket();
	wsTentativas = 0;
	cadeiaRestAtiva = false;
	// Só exibição daqui em diante: um preço parado não pode disparar alarme.
	ultimoPrecoBRL = NaN;
	ultimoPrecoUSD = NaN;
	for (const nome of ['preco', 'wsReconexao']) {
		clearTimeout(timers[nome]);
		timers[nome] = 0;
	}
}

/** Quanto falta (ms) para a fonte poder ser consultada de novo; 0 = já pode. */
function esperaDoIntervaloMinimo(nome) {
	const minimo = nome === 'taxas' ? TAXAS_INTERVALO_MIN : DOLAR_INTERVALO_MIN;
	const decorrido = Date.now() - fontes[nome].respondidaEm;
	// Negativo: o relógio do computador voltou; consulta em vez de esperar demais.
	return decorrido >= 0 && decorrido < minimo ? minimo - decorrido : 0;
}

function ligarFonte(nome) {
	const fonte = fontes[nome];
	fonte.ligada = true;
	Metricas.contar(`fonte:ligada:${nome}`);
	const geracao = ++fonte.geracao;
	const espera = esperaDoIntervaloMinimo(nome);
	if (espera > 0) {
		// Minimizar e restaurar não fura o intervalo mínimo da API: o valor na tela ainda vale.
		agendar(nome, nome === 'taxas' ? atualizarTaxas : atualizarDolar, espera, 0, geracao);
		return;
	}
	if (nome === 'taxas') {
		if (taxasNaTela) marcarSalvo('taxas');
		atualizarTaxas(geracao);
	} else {
		if (Number.isFinite(ultimaCotacaoDolar)) marcarSalvo('dolarComercial');
		atualizarDolar(geracao);
	}
}

function desligarFonte(nome) {
	const fonte = fontes[nome];
	if (fonte.ligada) Metricas.contar(`fonte:desligada:${nome}`);
	fonte.ligada = false;
	fonte.geracao++; // a resposta em andamento é descartada
	clearTimeout(timers[nome]);
	timers[nome] = 0;
}

// No app, o lado nativo pede o 1º preço logo ao abrir, antes de a página existir
// (src/preco.rs). O protocolo do app (src/pagina.rs) o entrega dentro do HTML, num
// bloco de dados, se já o tiver quando a página é pedida; senão, em /preco-inicial. Assim o
// preço não depende do "load". Vale só para a 1ª consulta.
const ID_PRECO_NO_HTML = 'preco-inicial';
const URL_PRECO_INICIAL = '/preco-inicial';
let precoNativoPendente = isApp && location.protocol === 'http:';

/** Preço que o protocolo do app pôs no HTML (lido uma vez; o bloco sai da página). */
function lerPrecoNoHtml() {
	const bloco = document.getElementById(ID_PRECO_NO_HTML);
	if (!bloco) return null;
	bloco.remove();
	try {
		const dados = JSON.parse(bloco.textContent);
		return Array.isArray(dados) ? dados : null;
	} catch {
		return null;
	}
}

async function buscarPrecoInicial() {
	Metricas.marcar('preco_inicial_pedido');
	const resposta = await fetch(URL_PRECO_INICIAL, { signal: sinalRequisicao(), cache: 'no-store' });
	Metricas.marcar('preco_inicial_resposta');
	if (resposta.status !== 200) throw new Error(`O app não tem o 1º preço (HTTP ${resposta.status})`);
	const dados = await resposta.json();
	Metricas.marcar('preco_inicial_dados');
	if (!Array.isArray(dados)) throw new Error('1º preço do app em formato inesperado');
	return dados;
}

/**
 * Tickers da Binance pelo REST. Na 1ª consulta do app, usa o preço que o lado nativo pôs no
 * HTML; sem ele, corre /preco-inicial contra o REST e usa o que chegar antes (se os dois
 * falharem, vale o erro do REST).
 */
function buscarTickers() {
	if (!precoNativoPendente) return buscarJSON(URL_TICKERS);
	precoNativoPendente = false;
	const noHtml = lerPrecoNoHtml();
	if (noHtml) {
		// Recém-buscado pelo lado nativo: não precisa de REST nem de /preco-inicial.
		Metricas.marcar('preco_no_html');
		Metricas.contar('primeiro_preco:html');
		return Promise.resolve(noHtml);
	}
	const rest = buscarJSON(URL_TICKERS);
	const peloApp = buscarPrecoInicial().then(dados => ({ origem: 'python', dados }));
	const peloRest = rest.then(dados => ({ origem: 'rest', dados }));
	return Promise.any([peloApp, peloRest]).then(
		({ origem, dados }) => {
			Metricas.contar(`primeiro_preco:${origem}`);
			return dados;
		},
		() => rest,
	);
}

async function atualizarPrecos(geracao) {
	const inicio = performance.now();
	let porSimbolo = null;
	let erroRede = null;
	try {
		const dados = await buscarTickers();
		Metricas.marcar('precos_continuacao'); // o código volta a rodar com os dados em mãos
		if (!Array.isArray(dados)) throw new Error('Resposta da Binance não é uma lista');
		porSimbolo = new Map(dados.map(item => [item?.symbol, item]));
	} catch (erro) {
		erroRede = erro;
	}
	if (!cicloAtual(geracao)) return; // pausado enquanto esperava a resposta
	const fimRede = performance.now();
	Metricas.registrar('espera:precos', fimRede - inicio);
	Metricas.marcar('primeira_resposta_binance');
	if (erroRede) Metricas.contar('falha:binance');
	processarPrecos(geracao, porSimbolo, erroRede);
	Metricas.registrar('processamento:precos', performance.now() - fimRede);
}

function processarPrecos(geracao, porSimbolo, erroRede) {
	// O WebSocket assumiu enquanto esta consulta estava em andamento: os dados dele são mais novos.
	if (wsSaudavel) {
		cadeiaRestAtiva = false;
		return;
	}
	const brl = extrairTicker(porSimbolo, SIMBOLO_BRL, erroRede);
	const usd = extrairTicker(porSimbolo, SIMBOLO_USDT, erroRede);

	if (brl.ticker) Metricas.medir('render:brl', () => aplicarBRL(brl.ticker));
	else registrarFalhaBRL(brl.erro);
	if (usd.ticker) aplicarUSD(usd.ticker);
	else registrarFalhaUSD(usd.erro);
	depoisDeAtualizarPrecos(geracao, { ...(brl.ticker && { brl: brl.ticker }), ...(usd.ticker && { usdt: usd.ticker }) });

	// Com alertas cadastrados nunca pausa: quando a internet voltar, os alertas precisam
	// estar sendo checados. O preço já mostra "Sem Dados" e o ciclo segue tentando.
	if (falhasBRL >= MAX_FALHAS && alertas.length === 0) {
		console.warn(`${MAX_FALHAS} falhas consecutivas: pausando monitoramento.`);
		pausar(true);
		return;
	}
	agendar('preco', atualizarPrecos, PRECO_INTERVALO_MIN, PRECO_INTERVALO_VARIACAO, geracao);
}

function aplicarBRL(ticker) {
	falhasBRL = 0;
	ultimoPrecoBRL = ticker.preco;
	exibirBRL(ticker);
}

function aplicarUSD(ticker) {
	falhasUSD = 0;
	ultimoPrecoUSD = ticker.preco;
	exibirUSD(ticker);
}

function registrarFalhaBRL(erro) {
	console.error('Erro ao buscar BTC/BRL na Binance:', erro);
	Metricas.contar('falha:brl');
	falhasBRL++;
	// Mantém o último preço na tela por alguns ciclos (inclusive o do estado salvo).
	if (falhasBRL >= CICLOS_ANTES_SEM_DADOS || !Number.isFinite(precoBRLExibido)) {
		ultimoPrecoBRL = NaN;
		exibirSemDadosBRL();
	}
}

function registrarFalhaUSD(erro) {
	console.error('Erro ao buscar BTC/USDT na Binance:', erro);
	Metricas.contar('falha:usdt');
	falhasUSD++;
	if (falhasUSD >= CICLOS_ANTES_SEM_DADOS || !Number.isFinite(precoUSDExibido)) {
		ultimoPrecoUSD = NaN;
		exibirSemDadosUSD();
	}
}

/** Passos comuns após qualquer atualização de preço (REST ou WebSocket). */
function depoisDeAtualizarPrecos(geracao, parteEstado) {
	exibirDolar();
	if (Object.keys(parteEstado).length) atualizarEstado(parteEstado);
	concluirCarregamento(); // antes de checar os alarmes: o silêncio inicial já vale
	// Na hora, a cada atualização: checar depois perderia um pico que voltasse antes da checagem.
	if (cicloAtual(geracao)) checarAlarmes();
}

// ---------------------------------------------------------------------------
// WebSocket da Binance
//
// Depois do 1º BTC/BRL, o polling REST fica parado. Se a conexão fechar ou ficar
// WS_LIMITE_SILENCIO sem nenhuma mensagem (BRL ou USDT), o REST volta na hora e o app
// tenta reconectar com espera crescente (1 s, 2 s, 4 s... até 60 s, com variação
// aleatória). Pausar fecha a conexão; retomar abre de novo.
//
// O BTC/USDT só é exibido, nunca dispara alarme: com a página oculta (e um alerta ativo
// mantendo os preços ligados), a conexão fica só com o BTC/BRL. A troca é feita na conexão
// aberta, com SUBSCRIBE/UNSUBSCRIBE; uma conexão nova já nasce com a URL certa.
// Sem o BTC/USDT (1 mensagem por segundo), o silêncio deixa de indicar queda: o BTC/BRL
// passa de 5 a 16 s calado. Aí, a cada WS_ESPERA_SONDA sem mensagem, o app envia
// LIST_SUBSCRIPTIONS; a resposta conta como sinal de vida, e a falta dela cai na vigia.
// ---------------------------------------------------------------------------

function urlDoWebSocket(comUsdt) {
	return URL_WS_BASE + (comUsdt ? [STREAM_BRL, STREAM_USDT] : [STREAM_BRL]).join('/');
}

function enviarControle(metodo, parametros) {
	const mensagem = { method: metodo, id: ++wsIdControle };
	if (parametros) mensagem.params = parametros;
	ws.send(JSON.stringify(mensagem));
	Metricas.contar(`ws:controle:${metodo}`);
}

/** Assina ou cancela o BTC/USDT na conexão aberta, conforme a página esteja visível. */
function ajustarAssinaturas() {
	if (!ws || ws.readyState !== WebSocket.OPEN) return; // ao abrir, a URL já veio certa
	const comUsdt = necessidades().usdt;
	if (comUsdt === wsComUsdt) return;
	wsComUsdt = comUsdt;
	enviarControle(comUsdt ? 'SUBSCRIBE' : 'UNSUBSCRIBE', [STREAM_USDT]);
	if (comUsdt) {
		clearTimeout(timers.wsSonda);
		timers.wsSonda = 0;
		// O dólar da tela é de quando a página foi ocultada: esmaecido até o BTC/USDT chegar.
		if (Number.isFinite(precoUSDExibido)) marcarSalvo('usdt');
		if (Number.isFinite(precoBRLExibido / precoUSDExibido)) marcarSalvo('dolarImplicito');
	} else {
		rearmarSonda();
	}
}

/**
 * Só com o BTC/BRL assinado: agenda a pergunta "a conexão vive?". É sempre chamada a partir
 * de uma mensagem recebida (ou da troca de assinatura), nunca do próprio timer: timers
 * encadeados são atrasados para 1 por minuto com a página oculta.
 */
function rearmarSonda() {
	clearTimeout(timers.wsSonda);
	timers.wsSonda = 0;
	if (wsComUsdt) return;
	const socket = ws;
	timers.wsSonda = setTimeout(() => {
		timers.wsSonda = 0;
		if (ws === socket && socket.readyState === WebSocket.OPEN && !wsComUsdt) enviarControle('LIST_SUBSCRIPTIONS');
	}, WS_ESPERA_SONDA);
}

/**
 * Resposta a uma mensagem de controle: {"result": ..., "id": N}, ou um erro da Binance
 * ({"code": N, "msg": "..."}, com ou sem "error" em volta). O erro derruba a conexão: a
 * nova nasce com as assinaturas certas.
 */
function aoReceberControleWs(mensagem, geracao) {
	if (mensagem.error || 'code' in mensagem) {
		console.warn('O WebSocket da Binance recusou uma mensagem de controle:', mensagem);
		perderWebSocket(geracao, 'controle');
		return;
	}
	Metricas.contar('ws:controle:respostas');
	rearmarVigia(geracao);
	rearmarSonda();
}

function conectarWebSocket(geracao) {
	if (!cicloAtual(geracao) || typeof WebSocket !== 'function') return;
	fecharWebSocket();
	Metricas.contar('ws:conexoes');
	const comUsdt = necessidades().usdt;
	let socket;
	try {
		socket = new WebSocket(urlDoWebSocket(comUsdt));
	} catch (erro) {
		console.warn('Não foi possível abrir o WebSocket da Binance:', erro);
		agendarReconexao(geracao);
		return;
	}
	ws = socket;
	wsComUsdt = comUsdt;
	const inicio = performance.now();
	socket.addEventListener('open', () => {
		if (ws !== socket) return;
		Metricas.registrar('ws:conexao', performance.now() - inicio);
		Metricas.marcar('ws_conectado');
		rearmarVigia(geracao); // aberto mas mudo também conta como perdido
		rearmarSonda();
		ajustarAssinaturas();  // a visibilidade pode ter mudado enquanto a conexão abria
	});
	socket.addEventListener('message', evento => {
		if (ws === socket && cicloAtual(geracao)) aoReceberMensagemWs(evento.data, geracao);
	});
	// "error" é sempre seguido de "close".
	socket.addEventListener('close', () => {
		if (ws === socket) perderWebSocket(geracao, 'fechado');
	});
}

function fecharWebSocket() {
	const socket = ws;
	ws = null;
	wsSaudavel = false;
	for (const nome of ['wsVigia', 'wsSonda']) {
		clearTimeout(timers[nome]);
		timers[nome] = 0;
	}
	if (socket && socket.readyState <= WebSocket.OPEN) socket.close();
}

/** A conexão caiu ou ficou muda: volta ao REST e agenda uma nova tentativa. */
function perderWebSocket(geracao, motivo) {
	fecharWebSocket();
	Metricas.contar(`ws:queda:${motivo}`);
	Metricas.evento('ws', { estado: motivo });
	if (!cicloAtual(geracao)) return;
	if (!cadeiaRestAtiva) {
		cadeiaRestAtiva = true;
		atualizarPrecos(geracao);
	}
	agendarReconexao(geracao);
}

function agendarReconexao(geracao) {
	const base = Math.min(WS_RECONEXAO_MAX, WS_RECONEXAO_MIN * 2 ** wsTentativas);
	const espera = Math.round(base * (0.5 + Math.random() / 2)); // variação para não sincronizar
	wsTentativas++;
	clearTimeout(timers.wsReconexao);
	timers.wsReconexao = setTimeout(() => {
		timers.wsReconexao = 0;
		conectarWebSocket(geracao);
	}, espera);
}

function rearmarVigia(geracao) {
	clearTimeout(timers.wsVigia);
	timers.wsVigia = setTimeout(() => perderWebSocket(geracao, 'silencio'), WS_LIMITE_SILENCIO);
}

function aoReceberMensagemWs(texto, geracao) {
	let dados;
	let ticker;
	try {
		const mensagem = JSON.parse(texto);
		if (mensagem && mensagem.data === undefined && ('id' in mensagem || 'code' in mensagem || 'error' in mensagem)) {
			aoReceberControleWs(mensagem, geracao);
			return;
		}
		dados = mensagem.data;
		ticker = lerTickerWs(dados);
	} catch (erro) {
		Metricas.contar('ws:mensagem_invalida');
		console.warn('Mensagem inválida do WebSocket:', erro);
		return;
	}
	const inicio = performance.now();
	Metricas.contar('ws:mensagens');
	if (Number.isFinite(dados.E)) Metricas.registrar('ws:idade_evento', Date.now() - dados.E); // inclui diferença de relógio

	if (dados.s !== SIMBOLO_BRL && dados.s !== SIMBOLO_USDT) return;
	// Qualquer par mantém a conexão viva: o BTC/BRL tem pouca negociação e a Binance só
	// envia o ticker quando algo muda (silêncios de 5 a 16 s são normais). O BTC/USDT
	// chega a cada ~1 s; se os dois calarem por WS_LIMITE_SILENCIO, a conexão caiu.
	rearmarVigia(geracao);
	rearmarSonda();
	wsTentativas = 0;

	if (dados.s === SIMBOLO_BRL) {
		if (ultimaMensagemBRL) Metricas.registrar('ws:intervalo_brl', inicio - ultimaMensagemBRL);
		ultimaMensagemBRL = inicio;
		// O polling REST só para quando chega o 1º BTC/BRL (é ele que dispara os alarmes).
		if (!wsSaudavel) {
			wsSaudavel = true;
			Metricas.marcar('ws_primeiro_preco');
			Metricas.evento('ws', { estado: 'recebendo' });
			clearTimeout(timers.preco); // o polling REST para; a consulta em andamento é descartada
			timers.preco = 0;
			cadeiaRestAtiva = false;
		}
		Metricas.medir('render:brl', () => aplicarBRL(ticker));
		depoisDeAtualizarPrecos(geracao, { brl: ticker });
	} else {
		aplicarUSD(ticker);
		depoisDeAtualizarPrecos(geracao, { usdt: ticker });
	}
	Metricas.registrar('processamento:ws', performance.now() - inicio);
}

async function atualizarDolar(geracao) {
	const inicio = performance.now();
	let cotacao = NaN;
	let falha = null;
	try {
		const dados = await buscarJSON(URL_USD_BRL);
		const compra = paraPreco(dados.USDBRL?.bid, 'USDBRL.bid');
		const venda = paraPreco(dados.USDBRL?.ask, 'USDBRL.ask');
		cotacao = (compra + venda) / 2;
	} catch (erro) {
		falha = erro;
	}
	if (!fonteAtual('dolar', geracao)) return;
	Metricas.registrar('ciclo:dolar', performance.now() - inicio);
	let espera = DOLAR_INTERVALO_MIN; // depois de uma falha, tenta de novo no intervalo mínimo
	if (falha) {
		console.error('Erro ao buscar USD/BRL na AwesomeAPI:', falha);
		Metricas.contar('falha:dolar');
		falhasDolar++;
		// Mantém a última cotação (salva ou nova) por alguns ciclos, como o preço.
		if (falhasDolar >= CICLOS_ANTES_SEM_DADOS || !Number.isFinite(ultimaCotacaoDolar)) {
			ultimaCotacaoDolar = NaN;
			marcarAtualizado('dolarComercial');
		}
	} else {
		falhasDolar = 0;
		fontes.dolar.respondidaEm = Date.now();
		ultimaCotacaoDolar = cotacao;
		marcarAtualizado('dolarComercial');
		atualizarEstado({ dolar: cotacao });
		// Cotação parada (fora do pregão): consulta cada vez menos, até mudar de novo.
		ritmoDolar = intervaloComRecuo(ritmoDolar, cotacao !== cotacaoDolarConsultada,
			{ minimo: DOLAR_INTERVALO_MIN, maximo: DOLAR_INTERVALO_MAX, tolerancia: DOLAR_TOLERANCIA });
		cotacaoDolarConsultada = cotacao;
		espera = ritmoDolar.intervalo;
	}
	exibirDolar();
	Metricas.registrar('intervalo:dolar', espera);
	agendar('dolar', atualizarDolar, espera, DOLAR_INTERVALO_VARIACAO, geracao);
}

async function atualizarTaxas(geracao) {
	const inicio = performance.now();
	let valores = null;
	let falha = null;
	try {
		const dados = await buscarJSON(URL_TAXAS);
		// Valida todos os campos antes de escrever: nunca deixa a tela meio atualizada.
		valores = CAMPOS_TAXAS.map(campo => paraNumero(dados[campo], campo));
	} catch (erro) {
		falha = erro;
	}
	if (!fonteAtual('taxas', geracao)) return;
	Metricas.registrar('ciclo:taxas', performance.now() - inicio);
	let espera = TAXAS_INTERVALO_MIN; // depois de uma falha, tenta de novo no intervalo mínimo
	if (falha) {
		console.error('Erro ao buscar taxas na mempool.space:', falha);
		Metricas.contar('falha:taxas');
		falhasTaxas++;
		// Mantém as últimas taxas (salvas ou novas) por alguns ciclos, como o preço.
		if (falhasTaxas >= CICLOS_ANTES_SEM_DADOS || !taxasNaTela) exibirSemDadosTaxas();
	} else {
		falhasTaxas = 0;
		fontes.taxas.respondidaEm = Date.now();
		const taxas = Object.fromEntries(CAMPOS_TAXAS.map((campo, indice) => [campo, valores[indice]]));
		exibirTaxas(taxas);
		atualizarEstado({ taxas });
		// Mais mudanças recentes, consultas mais próximas (1 min); taxas paradas, até 5 min.
		const mudou = variouAlemDoLimiar(referenciaTaxas, valores, TAXAS_LIMIAR_VARIACAO);
		if (mudou) referenciaTaxas = valores;
		historicoTaxas = [...historicoTaxas, mudou].slice(-TAXAS_JANELA);
		espera = intervaloPorAtividade(historicoTaxas,
			{ minimo: TAXAS_INTERVALO_MIN, maximo: TAXAS_INTERVALO_MAX, janela: TAXAS_JANELA });
	}
	Metricas.registrar('intervalo:taxas', espera);
	agendar('taxas', atualizarTaxas, espera, TAXAS_INTERVALO_VARIACAO, geracao);
}

// ---------------------------------------------------------------------------
// Exibição
// ---------------------------------------------------------------------------

/**
 * Relógio: a hora do computador, na virada de cada segundo, com ou sem preço novo e também
 * na pausa. Com a janela oculta ou coberta ele para; ajustarFontes o religa quando ela volta.
 */
function atualizarRelogio() {
	clearTimeout(timers.relogio);
	if (!paginaVisivel()) return;
	const agora = new Date();
	definirTexto(ui.horario, `${formatoData.format(agora)} - ${formatoHora.format(agora)}`);
	timers.relogio = setTimeout(atualizarRelogio, 1000 - agora.getMilliseconds());
}

/** Máxima e mínima de 24 h em BRL: na tabela (modo completo) e no rodapé do modo compacto. */
function exibirMaximaMinimaBRL(maxima, minima) {
	definirTexto(ui.maxima, maxima);
	definirTexto(ui.minima, minima);
	definirTexto(ui.faixaMaxima, maxima);
	definirTexto(ui.faixaMinima, minima);
}

function exibirBRL({ preco, variacao, maxima, minima }) {
	const precoFormatado = formatoBRL.format(preco);
	const { sinal, numero } = partesDoPercentual(variacao);

	// No app o título nativo não acompanha o document.title (sempre "BTC Status").
	if (!isApp) document.title = `${precoFormatado} | ${sinal}${numero}`;
	sairDoEstadoSalvo();
	precoBRLExibido = preco;
	definirTexto(ui.preco, precoFormatado);
	exibirMaximaMinimaBRL(formatoBRL.format(maxima), formatoBRL.format(minima));
	exibirPercentual(sinal, numero);

	// A seta mostra a direção da última MUDANÇA de preço: com o WebSocket chegam
	// atualizações a cada ~1 s e o preço muitas vezes se repete; nesse caso a seta fica.
	const direcao = direcaoPreco(precoAnterior, preco);
	precoAnterior = preco;
	if (direcao === 0 && ui.seta.textContent !== '') return;
	ui.seta.classList.toggle('seta-neutra', direcao === 0);
	ui.seta.textContent = SETA_POR_DIRECAO[direcao];
	ui.seta.animate(ANIMACAO_SETA, DURACAO_ANIMACAO_SETA);
}

/** Sinal (+, - ou nada) e número da variação: o sinal fica ao lado, fora do centro. */
function exibirPercentual(sinal, numero) {
	definirTexto(ui.sinal, sinal);
	definirTexto(ui.percentual, numero);
}

function exibirSemDadosBRL() {
	if (!isApp) document.title = 'Sem Dados';
	sairDoEstadoSalvo();
	precoBRLExibido = NaN;
	definirTexto(ui.preco, '▶Sem Dados◀');
	exibirMaximaMinimaBRL(SEM_VALOR, SEM_VALOR);
	exibirPercentual('', SEM_VALOR);
	ui.seta.textContent = '';
	precoAnterior = NaN; // ao voltar, a seta recomeça neutra
}

function exibirUSD({ preco, maxima, minima }) {
	precoUSDExibido = preco;
	marcarAtualizado('usdt');
	definirTexto(ui.usdt, formatoUSD.format(preco));
	definirTexto(ui.maximaUSD, formatoUSD.format(maxima));
	definirTexto(ui.minimaUSD, formatoUSD.format(minima));
}

function exibirSemDadosUSD() {
	precoUSDExibido = NaN;
	marcarAtualizado('usdt');
	definirTexto(ui.usdt, 'Sem Dados');
	definirTexto(ui.maximaUSD, SEM_VALOR);
	definirTexto(ui.minimaUSD, SEM_VALOR);
}

/**
 * Mostra "dólar implícito (BTC/BRL ÷ BTC/USDT) | dólar comercial", com os valores que estão
 * na tela (salvos ou novos). O implícito só deixa de estar esmaecido quando BRL e USDT
 * já são novos (ou quando vira "Sem Dados").
 */
function exibirDolar() {
	const formatar = valor => (Number.isFinite(valor) ? formatoBRL.format(valor) : 'Sem Dados');
	const implicito = precoBRLExibido / precoUSDExibido;
	definirTexto(ui.dolarImplicito, formatar(implicito));
	definirTexto(ui.dolarComercial, formatar(ultimaCotacaoDolar));
	if (!Number.isFinite(implicito) || (!gruposSalvos.has('brl') && !gruposSalvos.has('usdt'))) {
		marcarAtualizado('dolarImplicito');
	}
}

function exibirTaxas(taxas) {
	taxasNaTela = true;
	marcarAtualizado('taxas');
	for (const campo of CAMPOS_TAXAS) definirTexto(ui.taxas[campo], `${formatoTaxa.format(taxas[campo])} sat/vB`);
}

function exibirSemDadosTaxas() {
	taxasNaTela = false;
	marcarAtualizado('taxas');
	for (const campo of CAMPOS_TAXAS) definirTexto(ui.taxas[campo], SEM_VALOR);
}

/** Esconde a tela de carregamento (ao exibir o estado salvo ou a 1ª resposta de preço). */
function mostrarConteudo() {
	if (conteudoVisivel) return;
	conteudoVisivel = true;
	el('tela-carregamento').style.display = 'none';
	el('conteudo').style.display = 'block';
	Metricas.marcar('conteudo_visivel');
}

// ---------------------------------------------------------------------------
// Último estado salvo
//
// Ao abrir, a tela mostra os últimos valores recebidos (esmaecidos) até
// chegarem dados novos. Eles NUNCA entram nos alarmes:
// só os campos de texto são preenchidos; ultimoPrecoBRL continua NaN.
// No app, depende do perfil persistente do WebView2 (localStorage entre execuções).
// ---------------------------------------------------------------------------

function restaurarEstadoSalvo() {
	let estado;
	try {
		estado = validarEstadoSalvo(JSON.parse(localStorage.getItem(CHAVE_ESTADO) ?? 'null'));
	} catch (erro) {
		console.warn('Último estado salvo inválido:', erro);
		return;
	}
	if (!estado) return;
	estadoAtual = estado; // base para as próximas gravações
	Metricas.medir('render:estado_salvo', () => exibirEstadoSalvo(estado));
	Metricas.marcar('estado_restaurado');
	mostrarConteudo();
}

function exibirEstadoSalvo({ brl, usdt, dolar, taxas }) {
	exibindoEstadoSalvo = true;

	if (!isApp) document.title = `${formatoBRL.format(brl.preco)} (salvo)`;
	definirTexto(ui.preco, formatoBRL.format(brl.preco));
	exibirMaximaMinimaBRL(formatoBRL.format(brl.maxima), formatoBRL.format(brl.minima));
	const { sinal, numero } = partesDoPercentual(brl.variacao);
	exibirPercentual(sinal, numero);
	// Seta neutra já com o número: o 1º preço novo a mantém até o preço mudar (exibirBRL).
	ui.seta.classList.add('seta-neutra');
	ui.seta.textContent = SETA_POR_DIRECAO[0];
	precoBRLExibido = brl.preco; // só exibição: ultimoPrecoBRL continua NaN
	marcarSalvo('brl');
	if (usdt) {
		exibirUSD(usdt);
		marcarSalvo('usdt');
	}
	// O dólar comercial salvo segue a mesma regra das falhas (só exibição).
	if (dolar !== null) ultimaCotacaoDolar = dolar;
	exibirDolar();
	if (Number.isFinite(precoBRLExibido / precoUSDExibido)) marcarSalvo('dolarImplicito');
	if (dolar !== null) marcarSalvo('dolarComercial');
	if (taxas) {
		exibirTaxas(taxas);
		marcarSalvo('taxas');
	}
}

/** Chamado quando chega dado novo de BRL (ou quando ele falha de vez). */
function sairDoEstadoSalvo() {
	if (!exibindoEstadoSalvo) return;
	exibindoEstadoSalvo = false;
	marcarAtualizado('brl');
}

/** Junta dados novos ao estado e grava (no máximo a cada INTERVALO_SALVAR_ESTADO). */
function atualizarEstado(parte) {
	estadoAtual = { ...(estadoAtual ?? {}), ...parte, versao: VERSAO_ESTADO };
	if (parte.brl) estadoAtual.salvoEm = Date.now();
	gravarEstado(false);
}

function gravarEstado(forcar) {
	if (!estadoAtual?.brl || !Number.isFinite(estadoAtual.salvoEm)) return;
	const agora = Date.now();
	if (!forcar && agora - ultimaGravacaoEstado < INTERVALO_SALVAR_ESTADO) return;
	ultimaGravacaoEstado = agora;
	try {
		localStorage.setItem(CHAVE_ESTADO, JSON.stringify(estadoAtual));
	} catch (erro) {
		console.warn('Não foi possível gravar o último estado:', erro);
	}
}

/** Fim do carregamento: chegou a 1ª resposta de preço (com ou sem sucesso). */
function concluirCarregamento() {
	if (carregado) return;
	carregado = true;
	ajustarFontes(); // daqui em diante a visibilidade da janela conta (ver paginaVisivel)
	mostrarConteudo();
	silenciarAlarmes(SILENCIO_APOS_CARREGAR); // evita disparo imediato ao abrir
	Metricas.marcar('primeiro_preco');
	enviarRelatorioAbertura(); // se a abertura já terminou (ver aberturaConcluida), o relatório sai agora
	setTimeout(() => enviarRelatorioAbertura(true), ESPERA_MAX_RELATORIO_ABERTURA);
	setInterval(() => enviarMetricas('periodico'), INTERVALO_RELATORIO_METRICAS);
}

// ---------------------------------------------------------------------------
// Métricas: envio dos relatórios ao lado nativo (ver metricas.js)
// ---------------------------------------------------------------------------

let relatorioAberturaEnviado = false;

/** Envia o relatório do período. Fora do app, só mostra no console. */
async function enviarMetricas(motivo) {
	if (!Metricas.ATIVAS) return;
	const relatorio = Metricas.relatorio(motivo);
	if (isApp) await chamarApi('registrar_metricas', relatorio);
	else console.info(`[métricas] ${motivo}`, relatorio);
}

let sincronizacaoAlertasConcluida = false; // no app, carregar_alerta já respondeu (ou falhou)

/**
 * A abertura terminou: o relatório pode ser montado. Metricas.relatorio zera os dados ao
 * montar, então tudo o que for marcado depois só aparece no relatório seguinte.
 * - gráfico visível: quando ele carrega;
 * - gráfico oculto, no app: quando os alertas foram lidos do disco (logo depois da ponte);
 * - gráfico oculto, no navegador: depois do "load".
 */
function aberturaConcluida() {
	if (graficoVisivel && !compacto) return 'grafico_carregado' in Metricas.marcos;
	return isApp ? sincronizacaoAlertasConcluida : document.readyState === 'complete';
}

/** O relatório da abertura sai quando a abertura termina ou, no máximo, 15 s após o 1º preço. */
function enviarRelatorioAbertura(forcar = false) {
	if (relatorioAberturaEnviado || !carregado) return;
	if (!forcar && !aberturaConcluida()) return;
	relatorioAberturaEnviado = true;
	enviarMetricas('abertura');
}

// ---------------------------------------------------------------------------
// Gráfico (widget do TradingView)
// ---------------------------------------------------------------------------

/**
 * O widget só existe enquanto está visível e o monitoramento está ativo.
 * Ocultar ou pausar remove o iframe (para CPU, memória e rede); exibir clona de
 * novo o <template> com o iframe do gráfico.
 */
function atualizarGrafico() {
	// Com a janela do app oculta o gráfico também sai (ele tem a própria rede); volta ao reaparecer.
	// Na abertura só entra depois do "load" (graficoLiberado).
	const mostrar = graficoLiberado && graficoVisivel && necessidades().grafico;
	ui.grafico.style.display = mostrar ? 'flex' : 'none';
	ui.grafico.hidden = !mostrar; // mantém o atributo do HTML coerente com o que está na tela
	if (!mostrar) {
		observadorGrafico?.disconnect();
		ui.grafico.replaceChildren();
	} else if (!ui.grafico.firstElementChild) {
		posicionarGrafico();
		const inicio = performance.now();
		Metricas.contar('grafico:montagens');
		observarCargaGrafico(inicio);
		Metricas.medir('grafico:montar', () => ui.grafico.append(criarGrafico()));
	}
}

/** Clona o <template> do gráfico e aponta o iframe para o widget com as opções do bloco JSON. */
function criarGrafico() {
	const quadro = document.importNode(ui.graficoModelo.content, true);
	const opcoes = JSON.parse(quadro.querySelector('.grafico-opcoes').textContent);
	// O src entra antes de o iframe ir para a página: uma carga só.
	quadro.querySelector('iframe').src = URL_GRAFICO + encodeURIComponent(JSON.stringify(opcoes));
	return quadro;
}

let observadorGrafico = null;

/** Mede da montagem até o "load" do iframe do TradingView. */
function observarCargaGrafico(inicio) {
	observadorGrafico?.disconnect();
	observadorGrafico = new MutationObserver(() => {
		const iframe = ui.grafico.querySelector('iframe');
		if (!iframe) return;
		observadorGrafico.disconnect();
		iframe.addEventListener('load', () => {
			Metricas.registrar('grafico:montagem_ate_carga', performance.now() - inicio);
			Metricas.marcar('grafico_carregado');
			enviarRelatorioAbertura();
		}, { once: true });
	});
	observadorGrafico.observe(ui.grafico, { childList: true, subtree: true });
}

/** Põe o gráfico sobre a tabela de máximas/mínimas/taxas, cobrindo-a por inteiro. */
function posicionarGrafico() {
	const tabela = ui.tabelaInfo.getBoundingClientRect();
	if (tabela.width <= 0) return; // conteúdo ainda não exibido
	const topo = Math.round((ui.separadorInfo ?? ui.tabelaInfo).getBoundingClientRect().top);
	const esquerda = Math.floor(tabela.left - SOBRA_GRAFICO);
	const largura = Math.ceil(tabela.right + SOBRA_GRAFICO) - esquerda;
	const altura = Math.min(Math.ceil(tabela.bottom + SOBRA_GRAFICO) - topo, window.innerHeight - topo); // até o fim da tabela
	Object.assign(ui.grafico.style, { top: `${topo}px`, left: `${esquerda}px`, width: `${largura}px`, height: `${altura}px` });
}

let reposicionamentoPendente = false;

/**
 * Reposiciona no próximo quadro (várias mudanças seguidas viram um só cálculo).
 * Chamado pelo ResizeObserver do bloco de informações: a tabela desce quando os textos
 * acima dela são preenchidos (1º preço, "Sem Dados") e quando a janela muda de tamanho.
 */
function aoRedimensionar() {
	if (reposicionamentoPendente || !ui.grafico.firstElementChild) return;
	reposicionamentoPendente = true;
	requestAnimationFrame(() => {
		reposicionamentoPendente = false;
		if (ui.grafico.firstElementChild) posicionarGrafico();
	});
}

function alternarGrafico() {
	graficoVisivel = !graficoVisivel;
	atualizarGrafico();
}

// ---------------------------------------------------------------------------
// Modo compacto
//
// A classe "compacto" no <html> define o layout (style.css). No app, o lado nativo
// também redimensiona a janela (definir_compacto) e guarda o modo no .ini; na
// abertura e no ↻, o protocolo do app já entrega o HTML com a classe. No navegador,
// só o layout muda e o modo fica no localStorage. A escolha do ⇄ é mantida: o gráfico sai
// no modo compacto e volta, se estava aberto, no modo completo.
// ---------------------------------------------------------------------------

function alternarCompacto() {
	compacto = !compacto;
	Metricas.evento('compacto', { ativo: compacto });
	aplicarCompacto();
	if (!isApp) {
		gravarCompactoLocal(compacto);
		return;
	}
	const pedido = compacto;
	// Em fila: os comandos nativos podem rodar em paralelo, e dois cliques
	// seguidos poderiam redimensionar a janela fora de ordem.
	filaCompacto = filaCompacto
		.then(() => chamarApi('definir_compacto', pedido)) // chamarApi nunca rejeita
		.then(resultado => {
			if (resultado !== true) console.warn('Falha ao redimensionar a janela para o modo', pedido ? 'compacto' : 'completo');
		});
}

/** No navegador, o modo fica no localStorage (no app, no .ini, pelo lado nativo). */
function lerCompactoLocal() {
	try {
		return localStorage.getItem(CHAVE_COMPACTO) === '1';
	} catch (erro) {
		console.warn('Não foi possível ler o modo compacto salvo:', erro);
		return false;
	}
}

function gravarCompactoLocal(ativo) {
	try {
		localStorage.setItem(CHAVE_COMPACTO, ativo ? '1' : '0');
	} catch (erro) {
		console.warn('Não foi possível salvar o modo compacto:', erro);
	}
}

function aplicarCompacto() {
	document.documentElement.classList.toggle('compacto', compacto);
	atualizarBotaoCompacto();
	ajustarFontes(); // as taxas só são buscadas fora do modo compacto; o gráfico idem
}

function atualizarBotaoCompacto() {
	const botao = el('compacto-btn');
	const rotulo = compacto ? 'Modo completo' : 'Modo compacto';
	botao.textContent = compacto ? '⊞' : '⊟';
	botao.title = rotulo;
	botao.setAttribute('aria-label', rotulo);
}

// ---------------------------------------------------------------------------
// Pausa, retomada e inatividade
// ---------------------------------------------------------------------------

function pausar(manual) {
	if (!ativo) return;
	pausaManual = manual;
	Metricas.evento('pausa', { manual });
	pararCiclos();
	ui.overlay.style.display = 'flex';
	atualizarBotaoPausa();
	atualizarGrafico();
}

function retomar({ silenciar }) {
	if (ativo) return;
	pausaManual = false;
	Metricas.evento('retomada', { silenciar });
	falhasBRL = 0;
	falhasUSD = 0;
	falhasDolar = 0;
	falhasTaxas = 0;
	ultimaInteracao = Date.now();
	ui.overlay.style.display = 'none';
	iniciarCiclos();
	if (silenciar) silenciarAlarmes();
	atualizarBotaoPausa();
	atualizarGrafico();
}

function pararIniciar() {
	if (ativo) pausar(true);
	else retomar({ silenciar: true });
}

function atualizarBotaoPausa() {
	const rotulo = ativo ? 'Pausar' : 'Retomar';
	const botao = el('pausar-btn');
	botao.title = rotulo;
	botao.setAttribute('aria-label', rotulo);
}

/** Conta como atividade sem retomar nada (os cliques têm as ações deles: ⏸, ■, OK...). */
function registrarAtividade() {
	ultimaInteracao = Date.now();
	ultimoMovimento = ultimaInteracao;
	alarmeSemAtividade = false;
	// Alarme na tela esperando para sair: o prazo recomeça. Armado a partir do evento, nunca
	// de dentro de outro timer (timers aninhados são estrangulados com a página oculta).
	if (timers.ocultarAlarme) armarOcultacaoDoAlarme();
	reaparecerAlarmes();
}

function registrarInteracao() {
	registrarAtividade();
	if (!ativo && !pausaManual) retomar({ silenciar: false });
}

/**
 * Só conta o mousemove em que o ponteiro mudou de lugar: um evento sem deslocamento (ex.:
 * gerado pelo navegador quando o conteúdo sob o cursor parado muda, como o diálogo saindo
 * da tela) traria o alarme de volta na hora.
 */
function aoMoverMouse(evento) {
	const posicao = `${evento.screenX},${evento.screenY}`;
	if (posicao === ultimaPosicaoMouse) return;
	ultimaPosicaoMouse = posicao;
	registrarInteracao();
}

function verificarInatividade() {
	if (!ativo) return;
	// Com algum alerta ativo, nunca pausa: é com o usuário longe que o alerta mais importa.
	if (existeAlertaAtivo(alertas)) return;
	// Depois de um alarme, só volta a contar a partir da próxima atividade do usuário.
	if (alarmeSemAtividade) return;
	// No fundo quase ninguém mexe na janela: vale o ócio do sistema, avisado pelo lado nativo.
	if (camada === 'fundo') {
		if (usuarioAusente) pausar(false);
		return;
	}
	if (!monitorarInatividade) return;
	if (Date.now() - ultimaInteracao >= LIMITE_INATIVIDADE) pausar(false);
}

// ---------------------------------------------------------------------------
// Ponte com o lado nativo (Tauri)
// ---------------------------------------------------------------------------

// Argumentos de cada comando nativo, na ordem em que chamarApi os recebe (o invoke do Tauri
// recebe um objeto com os nomes). Comando sem entrada aqui não tem argumentos.
const ARGUMENTOS_DOS_COMANDOS = {
	registrar_metricas: ['relatorio'],
	definir_compacto: ['ativo'],
	definir_camada: ['camada'],
	aguardar_estado_janela: ['versao'],
	destacar_alarme: ['ativo', 'texto'],
	salvar_alerta: ['alertas'],
};

// A ponte existe desde o 1º script: pronta na hora.
// O marco mantém o nome antigo (as ferramentas de medição o leem).
const apiPronta = isApp ? Promise.resolve(ponteNativa) : new Promise(() => {});
if (isApp) Metricas.marcar('api_python_pronta');

/** Chama um comando nativo. Retorna undefined fora do app ou em caso de erro (nunca rejeita). */
async function chamarApi(metodo, ...argumentos) {
	if (!isApp) return undefined;
	const inicio = performance.now();
	try {
		const nomes = ARGUMENTOS_DOS_COMANDOS[metodo] ?? [];
		const objeto = Object.fromEntries(nomes.map((nome, i) => [nome, argumentos[i]]));
		return await ponteNativa.invoke(metodo, objeto);
	} catch (erro) {
		Metricas.contar(`falha:python:${metodo}`);
		console.error(`Erro no comando nativo "${metodo}":`, erro);
		return undefined;
	} finally {
		// Ida e volta pela ponte (inclui o tempo do comando no lado nativo). O prefixo
		// "python:" fica pelas ferramentas de medição.
		Metricas.registrar(`python:${metodo}`, performance.now() - inicio);
	}
}

// ---------------------------------------------------------------------------
// Controles da janela
// ---------------------------------------------------------------------------

async function reiniciar() {
	gravarEstado(true);
	await enviarMetricas('recarga');
	// Fixada, desafixa (como sempre); no fundo, continua no fundo (a janela não muda).
	if (camada === 'topo') await chamarApi('definir_camada', 'normal');
	location.reload();
}

// Botão da camada: o ícone mostra a camada atual; a dica, o que o clique faz.
const PROXIMA_CAMADA = { normal: 'topo', topo: 'fundo', fundo: 'normal' };
const BOTAO_CAMADA = {
	normal: { icone: '△', rotulo: 'Fixar no topo' },
	topo: { icone: '▲', rotulo: 'Fixada no topo: enviar para o fundo' },
	fundo: { icone: '▼', rotulo: 'No fundo: voltar ao normal' },
};

/** normal → topo → fundo → normal. Em fila: os comandos nativos podem rodar em paralelo. */
function alternarCamada() {
	camadaPedida = PROXIMA_CAMADA[camadaPedida];
	const pedido = camadaPedida;
	pedidosCamada++;
	filaCamada = filaCamada
		.then(() => chamarApi('definir_camada', pedido)) // chamarApi nunca rejeita
		.then(resultado => {
			pedidosCamada--;
			if (resultado !== pedido) console.warn('A janela não foi para a camada', pedido, '- ficou em', resultado);
			// Falha na chamada (undefined): a janela continua na camada que estava.
			aplicarCamada(Object.hasOwn(BOTAO_CAMADA, resultado) ? resultado : camada);
		});
}

async function sincronizarCamada() {
	aplicarCamada(await chamarApi('camada_atual'));
}

/**
 * Estado da janela publicado pelo lado nativo (coberta ou não), por espera longa: ele só
 * responde quando ele muda (ou a cada ~25 s), e cada resposta já pede a próxima. Repetir a
 * partir da resposta, nunca de dentro de um timer encadeado (armadilha 19).
 */
async function vigiarEstadoJanela(versao = -1) {
	const estado = await chamarApi('aguardar_estado_janela', versao);
	if (!estado || !Number.isInteger(estado.versao)) {
		setTimeout(() => vigiarEstadoJanela(versao), ESPERA_REPETIR_ESTADO_JANELA);
		return;
	}
	aplicarEstadoJanela({ coberta: estado.coberto === true, ausente: estado.ausente === true });
	vigiarEstadoJanela(estado.versao);
}

/**
 * Atalho global (src/atalho.rs): se uma combinação estava em uso por outro
 * programa, avisa qual ficou valendo (ou que ficou sem atalho). O lado nativo só responde
 * na 1ª chamada da execução: o ↻ não repete o aviso.
 */
async function avisarAtalho() {
	const situacao = await chamarApi('aviso_do_atalho');
	if (!situacao || typeof situacao !== 'object' || !Array.isArray(situacao.em_uso)) return;
	const emUso = situacao.em_uso.filter(nome => typeof nome === 'string');
	if (emUso.length === 0) return;
	const lista = emUso.join(' e ');
	const verbo = emUso.length > 1 ? 'estão' : 'está';
	const mensagem = typeof situacao.ativo === 'string'
		? `${lista} já ${verbo} em uso por outro programa. Para trazer ou esconder o BTC Status, use ${situacao.ativo}.`
		: `${lista} já ${verbo} em uso por outros programas. O BTC Status ficou sem atalho global nesta execução.`;
	aviso('ATALHO', mensagem, ESPERA_AVISO_ATALHO);
}

let atualizacaoVencida = false; // chegou a hora de procurar uma versão nova

function agendarAtualizacao(esperaMs) {
	setTimeout(() => {
		atualizacaoVencida = true;
		conferirAtualizacao();
	}, esperaMs);
}

/**
 * Versão nova (src/atualizacao.rs): o lado nativo baixa, confere a assinatura e troca o .exe;
 * aqui só aparece o aviso. Oculta, coberta ou pausada, a janela não usa a rede: a procura
 * espera ela voltar (ajustarFontes chama de novo).
 */
async function conferirAtualizacao() {
	if (!atualizacaoVencida || !ativo || !paginaVisivel()) return;
	atualizacaoVencida = false;
	if (!mostrarVersaoNova(await chamarApi('verificar_atualizacao'))) agendarAtualizacao(INTERVALO_ATUALIZACAO);
}

/** Mostra o botão da versão nova no lugar da instalada. Retorna false se não houver nova. */
function mostrarVersaoNova(nova) {
	if (typeof nova?.versao !== 'string') return false;
	const manual = nova.manual === true;
	el('atualizacao-versao').textContent = `Versão ${nova.versao}`;
	el('atualizacao-acao').textContent = manual ? 'Baixar' : 'Reiniciar';
	const botao = el('atualizacao-btn');
	botao.title = manual
		? 'Não foi possível trocar o arquivo do app nesta pasta. Clique para abrir a página do download.'
		: 'Já instalada. Clique para reiniciar o app agora; senão, ela vale na próxima abertura.';
	botao.hidden = false;
	const instalada = el('versao-btn');
	const tinhaFoco = document.activeElement === instalada;
	instalada.hidden = true;
	if (tinhaFoco) botao.focus();
	return true;
}

let versaoInstalada = '';

async function mostrarVersaoInstalada() {
	const versao = await chamarApi('versao_do_app');
	if (typeof versao !== 'string') return;
	versaoInstalada = `v${versao}`;
	el('versao-texto').textContent = versaoInstalada;
	el('versao-btn').hidden = !el('atualizacao-btn').hidden;
}

/**
 * Clique na versão instalada: procura na hora, também com o monitoramento pausado (foi um
 * pedido). Não mexe no prazo da procura automática. Cliques durante a procura ou o
 * resultado não fazem nada.
 */
async function procurarPeloClique() {
	const botao = el('versao-btn');
	if (botao.classList.contains('ocupado')) return;
	const texto = el('versao-texto');
	botao.classList.add('ocupado');
	texto.textContent = 'Procurando…';
	const resposta = await chamarApi('verificar_atualizacao');
	if (mostrarVersaoNova(resposta)) return;
	texto.textContent = resposta?.atual === true ? 'Já é a mais nova' : 'Não deu para verificar';
	setTimeout(() => {
		texto.textContent = versaoInstalada;
		botao.classList.remove('ocupado');
	}, ESPERA_RESULTADO_VERSAO);
}

async function aplicarAtualizacao() {
	gravarEstado(true); // o app pode fechar em seguida
	if (await chamarApi('aplicar_atualizacao') !== true) {
		aviso('ATUALIZAÇÃO', 'Não foi possível concluir. Feche e abra o BTC Status para usar a versão nova.');
	}
}

function aplicarEstadoJanela({ coberta, ausente }) {
	if (coberta !== janelaCoberta) {
		janelaCoberta = coberta;
		Metricas.evento('cobertura', { coberta });
		if (coberta) gravarEstado(true); // como ao ocultar
		ajustarFontes();
	}
	if (ausente !== usuarioAusente) {
		usuarioAusente = ausente;
		Metricas.evento('ausencia', { ausente });
		// Voltou (tecla ou mouse em qualquer janela): desfaz só a pausa por inatividade.
		if (ausente) verificarInatividade();
		else if (!ativo && !pausaManual) retomar({ silenciar: false });
	}
}

/**
 * Na camada fundo, enquanto houver alarme na tela ou na fila, o lado nativo mostra uma faixa
 * acima de todas as janelas (sem roubar o foco) com o texto do alarme; sem alarme, a faixa
 * some e a janela volta ao fundo. Pedidos em fila, como os da camada. Outro alarme na
 * vez (OK no primeiro, com ocultos reaparecendo) troca o texto.
 */
function atualizarDestaqueDoAlarme() {
	const desejado = isApp && camada === 'fundo' && existeAlarmeVisivel();
	const texto = desejado ? textoDoDestaque() : '';
	if (desejado === destaquePedido && texto === textoDestaquePedido) return;
	destaquePedido = desejado;
	textoDestaquePedido = texto;
	filaDestaque = filaDestaque.then(() => chamarApi('destacar_alarme', desejado, texto)); // nunca rejeita
}

/** Texto da faixa: o alarme no diálogo ou, sem ele, o 1º da fila. */
function textoDoDestaque() {
	let pendente = alarmeNaTela();
	if (!pendente) {
		for (const candidato of alarmesPendentes.values()) {
			if (candidato.situacao !== 'oculto') {
				pendente = candidato;
				break;
			}
		}
	}
	return pendente ? textoDoAviso(pendente.alerta, valor => formatoBRL.format(valor)) : '';
}

function aplicarCamada(nova) {
	if (!Object.hasOwn(BOTAO_CAMADA, nova)) return; // falha na chamada: mantém o que está
	const mudou = nova !== camada;
	camada = nova;
	// Com cliques ainda na fila, o próximo clique segue do último pedido; senão, da real.
	if (pedidosCamada === 0) camadaPedida = nova;
	monitorarInatividade = nova === 'normal';
	ultimaInteracao = Date.now();
	document.documentElement.classList.toggle('fundo', nova === 'fundo');
	if (nova !== 'fundo') { // fora do fundo o lado nativo não mantém destaque
		destaquePedido = false;
		textoDestaquePedido = '';
	}
	atualizarDestaqueDoAlarme();
	const { icone, rotulo } = BOTAO_CAMADA[nova];
	const botao = el('fixar-btn');
	botao.textContent = icone;
	botao.title = rotulo;
	botao.setAttribute('aria-label', rotulo);
	if (!mudou) return;
	Metricas.evento('camada', { camada: nova });
}

function configurarBotoesJanela() {
	if (isApp) {
		for (const botao of document.querySelectorAll('.btns')) botao.style.display = 'flex';
		return;
	}
	// No navegador só fazem sentido Alertas, Gráfico, Modo compacto (só o layout) e Pausar
	// (os demais controlam a janela do app).
	const posicoes = {
		'alerta-btn': { left: '0px' },
		'grafico-btn': { left: '40px' },
		'pausar-btn': { left: 'unset', right: '0px' },
		'compacto-btn': { right: '40px' },
	};
	for (const [id, posicao] of Object.entries(posicoes)) {
		Object.assign(el(id).style, posicao, { display: 'flex' });
	}
}

/** Controles com ação própria ao pressionar: não arrastam a janela. */
const SELETOR_SEM_ARRASTE = 'button, input, select, textarea, a, label';

/** Clique na barra de rolagem de um elemento (ex.: lista de alertas), que não é arraste. */
function cliqueNaBarraDeRolagem(evento) {
	const alvo = evento.target;
	return (alvo.scrollHeight > alvo.clientHeight && evento.offsetX >= alvo.clientWidth)
		|| (alvo.scrollWidth > alvo.clientWidth && evento.offsetY >= alvo.clientHeight);
}

/**
 * Só no app: o botão principal pressionado na região de arrasto pede ao lado nativo que mova a
 * janela até o botão ser solto, encaixando nas bordas da tela (src/arraste.rs). Os
 * controles e as barras de rolagem ficam de fora.
 */
function aoPressionarParaArrastar(evento) {
	if (evento.button !== 0) return;
	const alvo = evento.target;
	if (!(alvo instanceof Element) || !alvo.closest('.regiao-arraste')) return;
	if (alvo.closest(SELETOR_SEM_ARRASTE) || cliqueNaBarraDeRolagem(evento)) return;
	chamarApi('iniciar_arraste');
}

// ---------------------------------------------------------------------------
// Diálogo (substitui o jquery-confirm). Mensagens ficam em fila.
// ---------------------------------------------------------------------------

const filaDialogos = [];
let dialogoAtual = null;

/**
 * Alarmes (opcoes.alarme = id do alerta) passam à frente dos avisos na fila, na ordem em
 * que chegaram: o som só toca quando o diálogo aparece.
 * @param {{titulo: string, linhas: string[], autoFecharMs?: number, alarme?: string,
 *          aoFechar?: (ocultado: boolean) => void}} opcoes
 */
function mostrarDialogo(opcoes) {
	const antesDe = opcoes.alarme ? filaDialogos.findIndex(d => !d.alarme) : -1;
	if (antesDe < 0) filaDialogos.push(opcoes);
	else filaDialogos.splice(antesDe, 0, opcoes);
	if (!dialogoAtual) exibirProximoDialogo();
}

function aviso(titulo, mensagem, autoFecharMs = 0) {
	mostrarDialogo({ titulo, linhas: [mensagem], autoFecharMs });
}

function exibirProximoDialogo() {
	dialogoAtual = filaDialogos.shift() ?? null;
	if (!dialogoAtual) return;

	const dialogo = el('dialogo');
	el('dialogo-titulo').textContent = dialogoAtual.titulo;
	const conteudo = el('dialogo-conteudo');
	conteudo.replaceChildren();
	dialogoAtual.linhas.forEach((linha, indice) => {
		if (indice > 0) conteudo.append(document.createElement('br'));
		conteudo.append(linha); // texto puro: nunca interpretado como HTML
	});

	const botao = el('dialogo-ok');
	botao.textContent = 'OK';
	if (dialogoAtual.autoFecharMs > 0) {
		let restante = Math.ceil(dialogoAtual.autoFecharMs / 1000);
		botao.textContent = `OK (${restante})`;
		dialogoAtual.contagem = setInterval(() => {
			restante--;
			if (restante <= 0) dialogo.close();
			else botao.textContent = `OK (${restante})`;
		}, 1000);
	}
	dialogo.showModal();
	botao.focus();
	if (dialogoAtual.alarme) aoExibirAlarme(dialogoAtual.alarme);
}

/** Fechado pelo usuário (OK/Esc) ou tirado da tela por falta de movimento (ocultar). */
function aoFecharDialogo() {
	const encerrado = dialogoAtual;
	clearInterval(encerrado?.contagem);
	try {
		encerrado?.aoFechar?.(encerrado.ocultar === true);
	} finally {
		exibirProximoDialogo();
	}
}

// ---------------------------------------------------------------------------
// Alertas: armazenamento
//
// A lista "alertas" em memória é a fonte da verdade no JS. Ela é normalizada
// uma única vez, ao carregar. No app a persistência é o Alertas.json (o
// arquivo é compartilhado com o lado nativo e sobrevive a tudo); no navegador, o localStorage.
// ---------------------------------------------------------------------------

/** No navegador, carrega a lista do localStorage (no app, ver sincronizarAlertas). */
function carregarAlertasLocais() {
	let bruto;
	try {
		bruto = JSON.parse(localStorage.getItem(CHAVE_ALERTAS) ?? '[]');
	} catch (erro) {
		console.error('Alertas inválidos no localStorage:', erro);
		preservarAlertasIlegiveis();
		return;
	}
	const { alertas: lista, alterado } = normalizarLista(bruto);
	alertas = lista;
	if (alterado) gravarLocal(alertas);
}

/** Copia o texto ilegível para outra chave: a próxima gravação sobrescreveria o único registro. */
function preservarAlertasIlegiveis() {
	try {
		const texto = localStorage.getItem(CHAVE_ALERTAS);
		if (texto !== null) localStorage.setItem(`${CHAVE_ALERTAS}.bak`, texto);
	} catch (erro) {
		console.error('Erro ao preservar os alertas ilegíveis:', erro);
	}
}

function gravarLocal(lista) {
	try {
		localStorage.setItem(CHAVE_ALERTAS, JSON.stringify(lista));
	} catch (erro) {
		console.error('Erro ao gravar alertas no localStorage:', erro);
	}
}

// Gravações em disco em fila: a ordem de chegada ao lado nativo é a ordem das mudanças.
let filaGravacao = Promise.resolve();

function persistirEmDisco(lista) {
	filaGravacao = filaGravacao
		.then(() => chamarApi('salvar_alerta', lista)) // chamarApi nunca rejeita
		.then(sucesso => {
			if (sucesso !== true) aviso('FALHA', 'Não foi possível salvar os alertas em disco.', 15000);
		});
}

/**
 * No app, o Alertas.json só pode ser gravado depois de lido: gravar antes (lista em memória
 * ainda vazia) apagaria do disco os alertas salvos. No navegador não há leitura assíncrona.
 */
let alertasSincronizados = !isApp;
let sincronizacaoRepetida = false; // a leitura que falhou é repetida uma vez (ESPERA_REPETIR_ALERTAS)

/**
 * Ordena, atualiza a lista em memória e persiste. As listas nunca são alteradas no lugar.
 * @returns {boolean} false se a lista salva ainda não foi lida (nada muda).
 */
function gravarAlertas(lista) {
	if (!alertasSincronizados) {
		aviso('AGUARDE', 'Os alertas salvos ainda estão sendo carregados. Tente de novo em instantes.', 5000);
		return false;
	}
	alertas = ordenarAlertas(lista);
	if (isApp) persistirEmDisco(alertas);
	else gravarLocal(alertas);
	ajustarFontes(); // com a janela oculta, é o alerta ativo que mantém os preços ligados
	return true;
}

/**
 * No app, o arquivo em disco é a fonte da verdade. Até ele ser lido, nenhuma gravação é
 * aceita (gravarAlertas): a tela pode aparecer antes (estado salvo), e uma gravação com a
 * lista ainda vazia apagaria os alertas do disco.
 */
async function sincronizarAlertas() {
	try {
		const doDisco = await chamarApi('carregar_alerta');
		if (!Array.isArray(doDisco)) {
			// null = arquivo corrompido, já guardado como .bak; undefined = o arquivo não pôde ser lido
			// nem preservado (ex.: preso por outro programa): os alertas do disco ainda estão lá.
			if (doDisco === null) {
				// O arquivo ruim já foi preservado como .bak: começar com a lista vazia é seguro.
				alertasSincronizados = true;
				aviso('FALHA', 'O arquivo de alertas estava corrompido. Uma cópia .bak foi salva em %APPDATA%\\btcstatus.');
			} else if (!sincronizacaoRepetida) {
				// Falha passageira: lê de novo daqui a pouco.
				sincronizacaoRepetida = true;
				setTimeout(sincronizarAlertas, ESPERA_REPETIR_ALERTAS);
			} else {
				aviso('FALHA', 'Não foi possível carregar os alertas salvos. Feche e abra o app para tentar de novo.');
			}
			return;
		}
		alertasSincronizados = true;
		const { alertas: lista, alterado } = normalizarLista(doDisco);
		alertas = lista;
		ajustarFontes();
		Metricas.marcar('alertas_sincronizados');
		if (alterado) persistirEmDisco(alertas); // migração de formato antigo
		if (modalAlertaAberto()) renderizarTabelaAlertas();
	} finally {
		// Com ou sem sucesso: é o último passo da abertura no app (ver aberturaConcluida).
		sincronizacaoAlertasConcluida = true;
		enviarRelatorioAbertura();
	}
}

// ---------------------------------------------------------------------------
// Alertas: verificação e disparo
// ---------------------------------------------------------------------------

function silenciarAlarmes(duracao = SILENCIO_PADRAO) {
	alarmesSilenciados = true;
	clearTimeout(timers.silencio);
	timers.silencio = setTimeout(() => { alarmesSilenciados = false; }, duracao);
}

/** Algum alarme na tela ou esperando a vez na fila (os ocultos não contam). */
function existeAlarmeVisivel() {
	for (const pendente of alarmesPendentes.values()) {
		if (pendente.situacao !== 'oculto') return true;
	}
	return false;
}

function checarAlarmes() {
	if (alarmesSilenciados || existeAlarmeVisivel()) return;
	// O preço mantido na tela durante falhas não dispara alarmes.
	const preco = falhasBRL === 0 ? ultimoPrecoBRL : NaN;
	// Um alarme pendente (oculto) não dispara de novo, mas não impede os outros.
	const pendentes = new Set(alarmesPendentes.keys());
	const alerta = Metricas.medir('alarmes:checar', () => alertaParaDisparar(alertas, preco, pendentes));
	if (alerta) dispararAlerta(alerta);
}

function dispararAlerta(alerta) {
	alarmeSemAtividade = true;
	alarmesPendentes.set(alerta.id, { alerta, situacao: 'fila', reapareceu: false, fimDosToques: NaN });
	mostrarAlarme(alerta.id);
}

/** Põe o diálogo do alarme na fila (ao disparar e ao reaparecer). */
function mostrarAlarme(id) {
	const pendente = alarmesPendentes.get(id);
	pendente.situacao = 'fila';
	atualizarDestaqueDoAlarme();
	const { alerta } = pendente;
	const mensagem = alerta.tipo === TIPO.MAIOR ? 'O Preço do Bitcoin superou' : 'O Preço do Bitcoin caiu abaixo de';
	mostrarDialogo({
		titulo: 'ALERTA',
		linhas: [mensagem, formatoBRL.format(alerta.valor)],
		alarme: id,
		aoFechar: ocultado => fecharAlarme(id, ocultado),
	});
}

/** O diálogo do alarme apareceu: toca o som (3 vezes; 1 ao reaparecer). */
function aoExibirAlarme(id) {
	const pendente = alarmesPendentes.get(id);
	if (!pendente) return;
	pendente.situacao = 'tela';
	atualizarDestaqueDoAlarme(); // a faixa mostra o alarme que está no diálogo
	tocarAlerta(pendente.reapareceu ? TOQUES_AO_REAPARECER : TOQUES_ALARME, () => {
		// Só na 1ª exibição o alarme pode sair da tela; depois de reaparecer, fica até o OK.
		if (pendente.reapareceu || alarmeNaTela() !== pendente) return;
		pendente.fimDosToques = Date.now();
		armarOcultacaoDoAlarme();
	});
}

/** O alarme exibido agora no diálogo, se houver. */
function alarmeNaTela() {
	const pendente = dialogoAtual?.alarme ? alarmesPendentes.get(dialogoAtual.alarme) : null;
	return pendente?.situacao === 'tela' ? pendente : null;
}

/** (Re)arma a saída do alarme da tela: ESPERA_OCULTAR_ALARME sem movimento após os toques. */
function armarOcultacaoDoAlarme() {
	clearTimeout(timers.ocultarAlarme);
	timers.ocultarAlarme = 0;
	const pendente = alarmeNaTela();
	if (!pendente) return;
	const instante = instanteDeOcultar(pendente.fimDosToques, ultimoMovimento, ESPERA_OCULTAR_ALARME);
	if (!Number.isFinite(instante)) return;
	timers.ocultarAlarme = setTimeout(() => {
		timers.ocultarAlarme = 0;
		if (alarmeNaTela() !== pendente) return;
		dialogoAtual.ocultar = true; // aoFecharDialogo: sai da tela sem desativar o alerta
		el('dialogo').close();
	}, Math.max(0, instante - Date.now()));
}

/** Movimento do usuário: os alarmes ocultos voltam (com 1 toque cada, ao aparecer). */
function reaparecerAlarmes() {
	for (const [id, pendente] of alarmesPendentes) {
		if (pendente.situacao !== 'oculto') continue;
		pendente.reapareceu = true;
		pendente.fimDosToques = NaN;
		mostrarAlarme(id);
	}
}

/** OK/Esc: para o som e desativa o alerta. Saída por falta de movimento: fica pendente. */
function fecharAlarme(id, ocultado) {
	clearTimeout(timers.ocultarAlarme);
	timers.ocultarAlarme = 0;
	pararSom();
	const pendente = alarmesPendentes.get(id);
	if (!pendente) return;
	if (ocultado) {
		pendente.situacao = 'oculto';
		atualizarDestaqueDoAlarme(); // saiu da tela: a janela volta ao fundo
		return;
	}
	alarmesPendentes.delete(id);
	atualizarDestaqueDoAlarme();
	const atualizada = desativarAposDisparo(alertas, id);
	if (atualizada === alertas) return; // o alerta foi apagado enquanto o diálogo estava aberto
	gravarAlertas(atualizada);
	if (modalAlertaAberto()) renderizarTabelaAlertas();
}

/**
 * Toca o som "vezes" vezes seguidas (pelo evento "ended", sem timer) e chama aoTerminar.
 * Se o navegador recusar o som, avisa e encerra na hora (o prazo do alarme começa assim mesmo).
 */
function tocarAlerta(vezes, aoTerminar) {
	pararSom();
	audioAlerta ??= new Audio('alerta.mp3');
	const audio = audioAlerta;
	const controle = new AbortController();
	controleSom = controle;
	let restantes = vezes;
	const encerrar = () => {
		controle.abort();
		if (controleSom === controle) controleSom = null;
		aoTerminar?.();
	};
	const tocar = () => {
		audio.currentTime = 0;
		audio.play().catch(() => {
			if (controle.signal.aborted) return; // interrompido de propósito (OK)
			aviso('FALHA', 'Falha ao reproduzir áudio.', 3000);
			encerrar();
		});
	};
	audio.addEventListener('ended', () => {
		restantes--;
		if (restantes > 0) tocar();
		else encerrar();
	}, { signal: controle.signal });
	tocar();
}

/** Interrompe a sequência de toques em andamento (o aoTerminar dela não é chamado). */
function pararSom() {
	if (!controleSom) return;
	controleSom.abort();
	controleSom = null;
	audioAlerta?.pause();
	if (audioAlerta) audioAlerta.currentTime = 0;
}

// ---------------------------------------------------------------------------
// Alertas: tela de cadastro
// ---------------------------------------------------------------------------

function modalAlertaAberto() {
	return ui.modal.style.display === 'block';
}

function alternarTelaAlerta() {
	const abrir = !modalAlertaAberto();
	ui.modal.style.display = abrir ? 'block' : 'none';
	ui.darkback.style.display = abrir ? 'flex' : 'none';
	if (abrir) renderizarTabelaAlertas();
	else ui.campoValor.value = '';
}

const MENSAGEM_CRIACAO = {
	invalido: 'Digite um número válido maior que zero.',
	duplicado: 'Existe um alerta com esse mesmo valor.',
	limite: `Limite de ${MAX_ALERTAS} alertas atingido.`,
};

/** O alerta novo nasce pelo lado que não dispara com o preço atual (criarNovoAlerta). */
function criarAlerta() {
	const resultado = criarNovoAlerta(alertas, ui.campoValor.value, precoParaReativar());
	if (resultado.lista) {
		if (gravarAlertas(resultado.lista)) {
			silenciarAlarmes();
			ui.campoValor.value = ''; // só com sucesso: com erro, o usuário corrige o que digitou
		}
	} else {
		aviso('FALHA', MENSAGEM_CRIACAO[resultado.erro], 15000);
	}
	renderizarTabelaAlertas();
}

function apagarAlerta(id) {
	gravarAlertas(alertas.filter(a => a.id !== id));
	renderizarTabelaAlertas();
}

/**
 * Preço usado para escolher o lado de um alerta novo ou reativado: o dos alarmes (novo e sem
 * falha do BTC/BRL); sem ele, o que está na tela (estado salvo); sem nenhum, NaN ("maior").
 */
function precoParaReativar() {
	const precoDosAlarmes = falhasBRL === 0 ? ultimoPrecoBRL : NaN;
	return Number.isFinite(precoDosAlarmes) ? precoDosAlarmes : precoBRLExibido;
}

function alternarTipoAlerta(id) {
	const alvo = alertas.find(a => a.id === id);
	if (!alvo) return;

	const novoTipo = proximoTipo(alvo, precoParaReativar());
	if (existeDuplicado(alertas, alvo.valor, novoTipo, id)) {
		aviso('FALHA', 'Existe um alerta com esse mesmo valor.', 5000);
		return;
	}
	if (gravarAlertas(alertas.map(a => (a.id === id ? { ...a, tipo: novoTipo } : a)))) silenciarAlarmes();
	renderizarTabelaAlertas();
}

const ROTULO_TIPO = {
	[TIPO.MAIOR]: { texto: 'Maior △', dica: v => `Alertar quando BTC for maior que ${v}` },
	[TIPO.MENOR]: { texto: 'Menor ▽', dica: v => `Alertar quando BTC for menor que ${v}` },
	[TIPO.DESATIVADO]: { texto: 'Desativado', dica: () => 'Alarme desativado' },
};

function criarBotao(classe, acao, texto, dica) {
	const botao = document.createElement('button');
	botao.type = 'button';
	botao.className = `botao-padrao ${classe}`;
	botao.dataset.acao = acao;
	botao.textContent = texto;
	botao.title = dica;
	return botao;
}

function criarCelula(...filhos) {
	const celula = document.createElement('td');
	celula.append(...filhos);
	return celula;
}

function renderizarTabelaAlertas() {
	Metricas.medir('render:tabela_alertas', montarTabelaAlertas);
}

function montarTabelaAlertas() {
	const linhas = document.createDocumentFragment();

	for (const alerta of alertas) {
		const valorFormatado = formatoBRL.format(alerta.valor);
		const rotulo = ROTULO_TIPO[alerta.tipo];

		const botaoTipo = criarBotao('botaoTipo', 'tipo', rotulo.texto, rotulo.dica(valorFormatado));
		botaoTipo.classList.toggle('desativado', alerta.tipo === TIPO.DESATIVADO);
		const botaoApagar = criarBotao('botaoApagar', 'apagar', 'Apagar', `Apagar alarme ${valorFormatado}`);

		// O valor é um botão: clicar (ou Enter pelo teclado) abre a edição na própria linha.
		const botaoValor = document.createElement('button');
		botaoValor.type = 'button';
		botaoValor.className = 'botaoValor';
		botaoValor.dataset.acao = 'editar';
		botaoValor.textContent = valorFormatado;
		botaoValor.title = alerta.tipo === TIPO.DESATIVADO
			? `Editar ${valorFormatado} (o alerta volta a valer pelo lado que não dispara agora)`
			: `Editar ${valorFormatado}`;
		const celulaValor = criarCelula(botaoValor);

		const linha = document.createElement('tr');
		linha.dataset.id = alerta.id;
		linha.append(criarCelula(botaoTipo), celulaValor, criarCelula(botaoApagar));
		linhas.append(linha);
	}

	ui.corpoTabela.replaceChildren(linhas);

	if (modalAlertaAberto()) ui.campoValor.focus();
}

/** Um único listener para todos os botões da tabela (delegação de eventos). */
function aoClicarTabela(evento) {
	const botao = evento.target.closest('button[data-acao]');
	const id = botao?.closest('tr')?.dataset.id;
	if (!id) return;
	if (botao.dataset.acao === 'tipo') alternarTipoAlerta(id);
	else if (botao.dataset.acao === 'apagar') apagarAlerta(id);
	else if (botao.dataset.acao === 'editar') iniciarEdicaoValor(botao, id);
}

const MENSAGEM_EDICAO = {
	invalido: 'Digite um número válido maior que zero.',
	duplicado: 'Existe um alerta com esse mesmo valor.',
};

/**
 * Troca o valor da linha por um campo. Enter confirma; Esc ou sair do campo cancela
 * (o botão volta como estava). Redesenhar a tabela no meio da edição também a descarta.
 */
function iniciarEdicaoValor(botao, id) {
	const alvo = alertas.find(a => a.id === id);
	if (!alvo) return;

	const campo = document.createElement('input');
	campo.type = 'text'; // formato brasileiro, como a tela mostra (ver converterValor)
	campo.inputMode = 'decimal';
	campo.autocomplete = 'off';
	campo.className = 'campoEdicaoValor';
	campo.value = formatoEdicao.format(alvo.valor);
	campo.title = 'Enter confirma; Esc ou clicar fora cancela.';
	campo.setAttribute('aria-label', 'Novo valor do alerta');

	let encerrada = false;
	const cancelar = (devolverFoco) => {
		if (encerrada) return;
		encerrada = true;
		if (!campo.isConnected) return; // a tabela já foi redesenhada
		campo.replaceWith(botao);
		if (devolverFoco) botao.focus();
	};

	campo.addEventListener('keydown', evento => {
		if (evento.key === 'Enter') {
			evento.preventDefault();
			if (encerrada) return;
			encerrada = true; // antes de confirmar: o aviso de erro tira o foco do campo
			confirmarEdicaoValor(id, campo.value);
		} else if (evento.key === 'Escape') {
			evento.preventDefault();
			cancelar(true);
		}
	});
	campo.addEventListener('blur', () => cancelar(false));

	botao.replaceWith(campo);
	campo.focus();
	campo.select();
}

function confirmarEdicaoValor(id, entrada) {
	const resultado = editarValorAlerta(alertas, id, entrada, precoParaReativar());
	if (resultado.lista) {
		if (gravarAlertas(resultado.lista)) silenciarAlarmes();
	} else if (MENSAGEM_EDICAO[resultado.erro]) {
		aviso('FALHA', MENSAGEM_EDICAO[resultado.erro], 15000);
	}
	renderizarTabelaAlertas();
}

function aoTeclarValorAlerta(evento) {
	if (!modalAlertaAberto()) return;
	if (evento.key === 'Enter') {
		evento.preventDefault();
		if (evento.target.value.trim() !== '') criarAlerta();
	} else if (evento.key === 'Escape') {
		alternarTelaAlerta();
	}
}

// ---------------------------------------------------------------------------
// Inicialização
// ---------------------------------------------------------------------------

function aposCarregarPagina() {
	audioAlerta ??= new Audio('alerta.mp3');
	audioAlerta.preload = 'auto';
	// O gráfico só depois do "load" e com a thread ociosa: o iframe do TradingView não
	// disputa a abertura com a página.
	quandoOcioso(() => {
		graficoLiberado = true;
		atualizarGrafico();
	}, ESPERA_OCIOSA_GRAFICO);
	enviarRelatorioAbertura(); // no navegador, a abertura termina no "load" (ver aberturaConcluida)
}

function quandoOcioso(funcao, prazoMs) {
	if (typeof requestIdleCallback === 'function') requestIdleCallback(() => funcao(), { timeout: prazoMs });
	else setTimeout(funcao, 0);
}

async function fecharJanela() {
	gravarEstado(true);
	await enviarMetricas('encerramento');
	chamarApi('fechar');
}

function registrarEventos() {
	const cliques = {
		'reload-btn': reiniciar,
		'pausar-btn': pararIniciar,
		'fixar-btn': alternarCamada,
		'alerta-btn': alternarTelaAlerta,
		'minimize-btn': () => chamarApi('minimizar'),
		'close-btn': fecharJanela,
		'versao-btn': procurarPeloClique,
		'atualizacao-btn': aplicarAtualizacao,
		'close-btn-carregamento': fecharJanela,
		'grafico-btn': alternarGrafico,
		'compacto-btn': alternarCompacto,
		// Só retoma: pelo teclado, o keydown já pode ter retomado (registrarInteracao).
		'overlay': () => retomar({ silenciar: true }),
		'darkback': alternarTelaAlerta,
		'salvarBotao': criarAlerta,
		'voltarBotao': alternarTelaAlerta,
	};
	for (const [id, acao] of Object.entries(cliques)) el(id).addEventListener('click', acao);

	ui.corpoTabela.addEventListener('click', aoClicarTabela);
	el('inputForm').addEventListener('submit', evento => evento.preventDefault());
	ui.campoValor.addEventListener('keydown', aoTeclarValorAlerta);
	el('dialogo').addEventListener('close', aoFecharDialogo);

	document.addEventListener('keydown', registrarInteracao, { passive: true });
	document.addEventListener('mousemove', aoMoverMouse, { passive: true });
	// Um clique sem mover o mouse (ex.: fechar o alarme com o ponteiro já sobre o OK) também é atividade.
	// Não retoma a pausa por inatividade: quem retoma é o movimento ou o clique no ⏸.
	document.addEventListener('pointerdown', registrarAtividade, { passive: true });
	if (isApp) document.addEventListener('mousedown', aoPressionarParaArrastar, { passive: true });
	// App, não navegador: arrastar o logo ou um link não "solta" uma imagem ou um endereço.
	if (isApp) document.addEventListener('dragstart', evento => evento.preventDefault());
	document.addEventListener('visibilitychange', () => {
		if (document.visibilityState === 'hidden') gravarEstado(true);
		ajustarFontes(); // janela oculta: sem rede, ou só os preços se houver alerta ativo
	});
	window.addEventListener('pagehide', () => gravarEstado(true));
	if (typeof ResizeObserver === 'function') new ResizeObserver(aoRedimensionar).observe(el('conteudoMenosBotoes'));
	else window.addEventListener('resize', aoRedimensionar, { passive: true });
}

document.addEventListener('DOMContentLoaded', () => {
	Metricas.marcar('dom_pronto');
	capturarElementos();
	graficoVisivel = !ui.grafico.hidden; // padrão de abertura vem do index.html
	// No app, o modo vem do protocolo do app (classe no <html>); no navegador, do localStorage.
	// Aplicado antes de o conteúdo aparecer: a tela de carregamento cobre a troca.
	if (isApp) compacto = document.documentElement.classList.contains('compacto');
	else document.documentElement.classList.toggle('compacto', compacto = lerCompactoLocal());
	atualizarBotaoCompacto();
	registrarEventos();
	configurarBotoesJanela();
	atualizarRelogio();
	restaurarEstadoSalvo(); // antes das requisições: a tela já abre com os últimos valores
	// No app, a tela pode aparecer antes de os alertas serem lidos (estado salvo): até lá,
	// gravarAlertas recusa mudanças (ver alertasSincronizados).
	if (isApp) sincronizarAlertas();
	else carregarAlertasLocais();
	iniciarCiclos();
	atualizarBotaoPausa();
	// O gráfico e o som só entram depois do "load": um iframe ou mídia ainda carregando
	// atrasaria o "load" (e, com ele, o fim da abertura medida).
	if (document.readyState === 'complete') aposCarregarPagina();
	else window.addEventListener('load', aposCarregarPagina, { once: true });
	setInterval(verificarInatividade, INTERVALO_VERIFICAR_INATIVIDADE);
	if (isApp) {
		sincronizarCamada();
		vigiarEstadoJanela();
		avisarAtalho();
		mostrarVersaoInstalada();
		agendarAtualizacao(ESPERA_1A_ATUALIZACAO);
	}
	Metricas.marcar('inicializacao_js_concluida');
});

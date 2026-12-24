# BTC Status

Preço do Bitcoin em tempo real, com taxas da rede, gráfico e alertas.

## Site

**<https://alexlucs.github.io/BTC/>**

Abre em qualquer navegador, sem instalar nada: preço em reais e em dólares (USDT), variação de 24 horas, máximas e mínimas, dólar, taxas da rede, gráfico, alertas e modo compacto. Os alertas ficam salvos no próprio navegador e só tocam com a página aberta.

## App para Windows

Baixe o `.exe` mais recente em **[Releases](https://github.com/AlexLucs/BTC/releases/latest)** e abra. É um arquivo só, sem instalação.

Além do que há no site, o app:

- fica fixo no topo ou no fundo da área de trabalho, como um widget;
- encaixa nas bordas da tela ao ser arrastado;
- aparece ou some com **Ctrl+Alt+B**;
- lembra a posição e o modo da janela.

**Requisitos:** Windows 10 ou 11 com o [WebView2 Runtime](https://developer.microsoft.com/microsoft-edge/webview2/), que já vem no Windows 11.

**Aviso do Windows:** o app não tem assinatura digital, então o SmartScreen pode alertar na primeira abertura. Confira o SHA-256 do arquivo com o que está na página da versão:

```powershell
Get-FileHash ".\BTC Status.exe"
```

**Atualizar:** feche o app, baixe a versão nova e substitua o arquivo. Os alertas e as configurações continuam.

## Fontes dos dados

Binance (preços), AwesomeAPI (dólar comercial), mempool.space (taxas da rede) e TradingView (gráfico). As cotações são informativas e podem atrasar ou falhar.

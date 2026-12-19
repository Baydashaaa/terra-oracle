/* contract-exec.js - v1.0.0
 *
 * Подпись и отправка одного MsgExecuteContract. Код вырезан из проверенного
 * oracle-mint-v2.js сайта розыгрыша: он уже год подписывает минты на живых
 * деньгах, и переписывать его ради второго сайта было бы хуже, чем повторить.
 *
 * Файл ОБЩИЙ для terra-oracle и oracle-draw, как oa.js: правка в одном месте
 * требует правки во втором.
 *
 * Подключать ПОСЛЕ app.js - используются его глобальные хелперы:
 *   getWalletKeplr()/getActiveKeplr(), _isWCProvider(), _wcSignAndBroadcast()
 *   - имена ищутся по факту, потому что на двух сайтах они разные
 *
 * Экспортирует window.sendExecuteContract(from, contract, msg, funds, memo, chainId)
 * -> txHash. Комиссию и газ задаёт вызывающая сторона через GAS_LIMIT ниже.
 */
(function () {
  'use strict';

  // Замер на живой сети 3 сентября: Settle рынка с двумя участниками съел
  // 1 376 097 газа. Ставка и Claim дешевле, но лимит один на все вызовы,
  // поэтому берём с запасом от самого дорогого.
  var GAS_LIMIT = 1800000;
  var GAS_PRICE = 28.325;
  // Узлы по сети. Раньше список был только для mainnet, и транзакция для
  // rebel-2 уходила на mainnet за номером аккаунта и там же отправлялась.
  var LCD_BY_CHAIN = {
    'columbus-5': [
      'https://terra-classic-lcd.publicnode.com',
      'https://lcd.terra-classic.hexxagon.io',
      'https://fcd.terra-classic.hexxagon.io',
    ],
    'rebel-2': ['https://lcd.luncblaze.com'],
  };
  function lcdFor(chainId) { return LCD_BY_CHAIN[chainId] || LCD_BY_CHAIN['columbus-5']; }

  // Кошелёк не знает тестовую сеть, пока её не предложили.
  var REBEL_CHAIN_CONFIG = {
    chainId: 'rebel-2',
    chainName: 'Terra Classic Testnet',
    rpc: 'https://rpc.luncblaze.com',
    rest: 'https://lcd.luncblaze.com',
    bip44: { coinType: 330 },
    bech32Config: {
      bech32PrefixAccAddr: 'terra', bech32PrefixAccPub: 'terrapub',
      bech32PrefixValAddr: 'terravaloper', bech32PrefixValPub: 'terravaloperpub',
      bech32PrefixConsAddr: 'terravalcons', bech32PrefixConsPub: 'terravalconspub',
    },
    currencies: [{ coinDenom: 'LUNC', coinMinimalDenom: 'uluna', coinDecimals: 6 }],
    feeCurrencies: [{ coinDenom: 'LUNC', coinMinimalDenom: 'uluna', coinDecimals: 6,
      gasPriceStep: { low: 28.325, average: 28.325, high: 28.325 } }],
    stakeCurrency: { coinDenom: 'LUNC', coinMinimalDenom: 'uluna', coinDecimals: 6 },
  };

  // AbortSignal.timeout поддержан не во всех кошельковых браузерах:
  // запрос молча не уходит.
  function timeoutSignal(ms) {
    var c = new AbortController();
    setTimeout(function () { c.abort(); }, ms);
    return c.signal;
  }

  // ── protobuf-хелперы (те же, что в sendTwoMsgSend) ────────────────────────
  var enc = new TextEncoder();

  function encodeVarint(n) {
    var buf = [], v = BigInt(n);
    while (v > 127n) { buf.push(Number(v & 0x7fn) | 0x80); v >>= 7n; }
    buf.push(Number(v & 0x7fn));
    return new Uint8Array(buf);
  }

  function encodeField(f, w, d) {
    var tag = encodeVarint((f << 3) | w);
    if (w === 2) {
      var len = encodeVarint(d.length);
      var out = new Uint8Array(tag.length + len.length + d.length);
      out.set(tag); out.set(len, tag.length); out.set(d, tag.length + len.length);
      return out;
    }
    return tag;
  }

  function concat() {
    var arrays = Array.prototype.slice.call(arguments);
    var total = arrays.reduce(function (s, a) { return s + a.length; }, 0);
    var out = new Uint8Array(total), off = 0;
    arrays.forEach(function (a) { out.set(a, off); off += a.length; });
    return out;
  }

  /**
   * /cosmwasm.wasm.v1.MsgExecuteContract
   *   1 sender (string), 2 contract (string), 3 msg (bytes JSON), 5 funds (repeated Coin)
   * Внимание: funds - поле 5, а не 4 (поле 4 в wasmd устарело).
   */
  function encodeMsgExecuteContract(sender, contract, msgJson, funds) {
    var parts = [
      encodeField(1, 2, enc.encode(sender)),
      encodeField(2, 2, enc.encode(contract)),
      encodeField(3, 2, enc.encode(JSON.stringify(msgJson))),
    ];
    (funds || []).forEach(function (c) {
      var coin = concat(
        encodeField(1, 2, enc.encode(c.denom)),
        encodeField(2, 2, enc.encode(String(c.amount)))
      );
      parts.push(encodeField(5, 2, coin));
    });
    return concat.apply(null, parts);
  }

  function makeMsgAny(typeUrl, value) {
    return concat(encodeField(1, 2, enc.encode(typeUrl)), encodeField(2, 2, value));
  }

  function toUint8(v, fallback) {
    if (!v) return fallback;
    if (v instanceof Uint8Array) return v;
    if (v.buffer instanceof ArrayBuffer) return new Uint8Array(v.buffer, v.byteOffset, v.byteLength);
    return new Uint8Array(Object.values(v));
  }

  // ── подпись и отправка ────────────────────────────────────────────────────

  /**
   * Отправляет одно MsgExecuteContract. Возвращает txHash.
   * Логика подписи повторяет sendTwoMsgSend из app.js, включая обход
   * подмены gas limit кошельком Keplr.
   */
  async function sendExecuteContract(fromAddr, contract, msgJson, funds, memo, chainId, gasLimit) {
    // Лимит газа необязателен: без него прежние GAS_LIMIT, так что oracle-draw
    // и старые вызовы работают как раньше.
    var GAS = gasLimit || GAS_LIMIT;
    var LCD_LIST = lcdFor(chainId);
    // Два сайта называют одни и те же хелперы по-разному: на розыгрыше это
    // getWalletKeplr/_isWCProvider, на terraoracle.io - getActiveKeplr из
    // sign.js. Файл общий, поэтому имена ищутся, а не предполагаются.
    var _keplr = (typeof getWalletKeplr === 'function')
      ? getWalletKeplr(typeof walletProvider !== 'undefined' ? walletProvider : null)
      : (typeof getActiveKeplr === 'function' ? getActiveKeplr() : window.keplr);
    var _isWC = (typeof _isWCProvider === 'function')
      ? _isWCProvider(typeof walletProvider !== 'undefined' ? walletProvider : null)
      : false;
    if (!_keplr && !_isWC) {
      throw new Error((typeof isViewOnlyProvider === 'function' && isViewOnlyProvider() && typeof VIEW_ONLY_MSG !== 'undefined')
        ? VIEW_ONLY_MSG : 'No wallet connected.');
    }

    // `contract` может быть списком { contract, msg, funds } - тогда это одна
    // транзакция из нескольких сообщений, выполняемых по порядку и целиком:
    // если любое падает, откатываются все (обмен + прогноз одной подписью).
    // Старые вызовы с одним контрактом работают как раньше.
    var list = Array.isArray(contract) ? contract : [{ contract: contract, msg: msgJson, funds: funds }];
    var bodyParts = list.map(function (m) {
      return encodeField(1, 2, makeMsgAny(
        '/cosmwasm.wasm.v1.MsgExecuteContract',
        encodeMsgExecuteContract(fromAddr, m.contract, m.msg, m.funds)
      ));
    });
    bodyParts.push(encodeField(2, 2, enc.encode(memo || '')));
    var txBodyBytes = concat.apply(null, bodyParts);

    // account_number / sequence
    var accountNumber, sequence;
    for (var i = 0; i < LCD_LIST.length; i++) {
      try {
        var r = await fetch(LCD_LIST[i] + '/cosmos/auth/v1beta1/accounts/' + fromAddr,
                            { signal: timeoutSignal(6000) });
        if (!r.ok) continue;
        var d = await r.json();
        var acc = (d.account && (d.account.base_account || d.account)) || d;
        accountNumber = parseInt(acc.account_number || '0', 10);
        sequence      = parseInt(acc.sequence || '0', 10);
        break;
      } catch (e) { /* следующая нода */ }
    }
    if (accountNumber === undefined) throw new Error('Could not fetch account info. Check your connection.');

    // pubkey из кошелька
    var pubkeyBytes;
    if (_isWC) {
      pubkeyBytes = await _wcGetPubkey(fromAddr, chainId);
    } else {
      // Тестовую сеть надо предложить и включить ДО чтения ключа,
      // иначе getKey падает на незнакомой сети.
      if (chainId === 'rebel-2') {
        try { await _keplr.experimentalSuggestChain(REBEL_CHAIN_CONFIG); } catch (e) {}
        await _keplr.enable(chainId);
      }
      var key = await _keplr.getKey(chainId);
      // Кошелёк мог переключить аккаунт без события: тогда подпись была бы
      // от другого адреса, чем fromAddr, и узел её отверг бы - или, хуже,
      // сайт показал бы один адрес, а платил другой.
      if (key && key.bech32Address && key.bech32Address !== fromAddr) {
        if (typeof ensureSameAccount === 'function') ensureSameAccount(key.bech32Address);
        throw new Error('Wallet account changed. Reconnect and try again.');
      }
      pubkeyBytes = toUint8(key.pubKey, null);
    }
    if (!pubkeyBytes) throw new Error('Could not read wallet public key.');

    var pubkeyAny = makeMsgAny('/cosmos.crypto.secp256k1.PubKey', encodeField(1, 2, pubkeyBytes));
    var modeInfo  = encodeField(1, 2, concat(encodeVarint((1 << 3) | 0), encodeVarint(1))); // SIGN_MODE_DIRECT
    var seqBytes  = encodeVarint(sequence);
    var signerInfo = concat(
      encodeField(1, 2, pubkeyAny),
      encodeField(2, 2, modeInfo),
      encodeVarint((3 << 3) | 0), seqBytes
    );

    var totalFee = Math.ceil(GAS * GAS_PRICE);
    var feeCoin  = concat(
      encodeField(1, 2, enc.encode('uluna')),
      encodeField(2, 2, enc.encode(String(totalFee)))
    );
    var feeProto = concat(
      encodeField(1, 2, feeCoin),
      encodeVarint((2 << 3) | 0), encodeVarint(GAS)
    );
    var authInfoBytes = concat(
      encodeField(1, 2, signerInfo),
      encodeField(2, 2, feeProto)
    );

    var txBase64;
    if (_isWC) {
      if (typeof _wcSignAndBroadcast !== 'function') {
        throw new Error('WalletConnect signing is not available on this page.');
      }
      txBase64 = await _wcSignAndBroadcast(fromAddr, txBodyBytes, authInfoBytes, accountNumber, chainId);
    } else {
      try { await _keplr.experimentalSuggestChain(TERRA_CHAIN_CONFIG); } catch (e) {}
      await _keplr.enable(chainId);
      // Не давать кошельку переписывать комиссию. Иначе он подпишет свою
      // версию authInfo с урезанным gas, и отправить нашу уже не выйдет -
      // подпись её не покрывает. Держит gas этот флаг, а не подмена байтов.
      // Флаг передаётся параметром подписанта (штатный способ Keplr). Запись
      // в _keplr.defaultOptions - запасной путь для кошельков без параметра:
      // с ноября 2026 Keplr отдаёт неизменяемый объект, и запись в него
      // бросала "object is not extensible" - падала любая транзакция.
      var signOpts = { preferNoSetFee: true, preferNoSetMemo: true };
      try {
        _keplr.defaultOptions = Object.assign({}, _keplr.defaultOptions, {
          sign: Object.assign({}, (_keplr.defaultOptions || {}).sign, signOpts),
        });
      } catch (e) { /* объект кошелька заморожен - хватит параметра ниже */ }
      var signer = _keplr.getOfflineSigner(chainId, signOpts);
      var res = await signer.signDirect(fromAddr, {
        bodyBytes: txBodyBytes,
        authInfoBytes: authInfoBytes,
        chainId: chainId,
        accountNumber: BigInt(accountNumber),
      });
      var finalBody = toUint8(res.signed.bodyBytes, txBodyBytes);
      var sigBytes  = Uint8Array.from(atob(res.signature.signature), function (c) { return c.charCodeAt(0); });
      // Отправляем ТЕ байты, которые кошелёк подписал. Раньше здесь брался
      // свой authInfoBytes "чтобы сохранить gas", но подпись покрывает
      // authInfo: если кошелёк его менял, наша версия с подписью не сходится
      // и узел отвергает транзакцию. Поднять gas так было нельзя никогда.
      var finalAuth = toUint8(res.signed.authInfoBytes, authInfoBytes);
      if (finalAuth.length !== authInfoBytes.length ||
          finalAuth.some(function (b, i) { return b !== authInfoBytes[i]; })) {
        console.warn('[tx] wallet changed authInfo (fee/gas) - broadcasting the signed version');
      }
      txBase64 = btoa(String.fromCharCode.apply(null, concat(
        encodeField(1, 2, finalBody),
        encodeField(2, 2, finalAuth),
        encodeField(3, 2, sigBytes)
      )));
    }

    var broadcastData = null;
    for (var j = 0; j < LCD_LIST.length; j++) {
      try {
        var br = await fetch(LCD_LIST[j] + '/cosmos/tx/v1beta1/txs', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ tx_bytes: txBase64, mode: 'BROADCAST_MODE_SYNC' }),
          signal: timeoutSignal(15000),
        });
        broadcastData = await br.json();
        break;
      } catch (e) { /* следующая нода */ }
    }
    if (!broadcastData) throw new Error('Broadcast failed - all LCD nodes unreachable.');

    var resp   = broadcastData.tx_response || broadcastData;
    var code   = resp.code || 0;
    var txHash = resp.txhash;
    if (code !== 0) throw new Error('TX rejected (code ' + code + '): ' + (resp.raw_log || ''));
    if (!txHash)    throw new Error('No txhash in broadcast response.');
    // Хеш транзакции - sha256 её байтов. Сверяем с тем, что вернул узел:
    // расхождение значит, что узел отчитался не о наших байтах.
    try {
      var local = await txHashOf(txBase64);
      if (local && local !== String(txHash).toUpperCase()) {
        console.warn('[tx] node returned hash ' + txHash + ', local hash is ' + local + ' - tracking the local one');
        txHash = local;
      }
    } catch (e) { /* без crypto.subtle - доверяем узлу */ }
    return txHash;
  }

  async function txHashOf(txBase64) {
    if (!(window.crypto && crypto.subtle)) return null;
    var bytes = Uint8Array.from(atob(txBase64), function (c) { return c.charCodeAt(0); });
    var d = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
    return Array.from(d).map(function (b) { return b.toString(16).padStart(2, '0'); }).join('').toUpperCase();
  }

  /**
   * Аудит MKT-07. Ответ BROADCAST_MODE_SYNC значит только "принято в
   * мемпул": контракт ещё не выполнялся и может отказать. Ждём, пока
   * транзакция попадёт в блок, и читаем код выполнения.
   * -> { status: 'confirmed', height } | { status: 'failed', code, log, height }
   *    | { status: 'pending' } если за timeoutMs в блок не попала.
   */
  async function waitForTx(txHash, chainId, timeoutMs) {
    var lcds = lcdFor(chainId);
    var until = Date.now() + (timeoutMs || 60000);
    while (Date.now() < until) {
      await new Promise(function (r) { setTimeout(r, 2500); });
      for (var i = 0; i < lcds.length; i++) {
        try {
          var r = await fetch(lcds[i] + '/cosmos/tx/v1beta1/txs/' + txHash, { signal: timeoutSignal(8000) });
          if (r.status === 404 || r.status === 400) continue;  // ещё не в блоке у этого узла
          if (!r.ok) continue;
          var j = await r.json();
          var tr = j && j.tx_response;
          if (!tr || !tr.height || tr.height === '0') continue;
          if (Number(tr.code || 0) === 0) return { status: 'confirmed', height: Number(tr.height) };
          return { status: 'failed', code: Number(tr.code), log: tr.raw_log || '', height: Number(tr.height) };
        } catch (e) { /* следующий узел */ }
      }
    }
    return { status: 'pending' };
  }
  window.waitForTx = waitForTx;

  /** Pubkey для WalletConnect-сессии. */
  async function _wcGetPubkey(addr, chainId) {
    try {
      if (typeof window._wcGetAccountPubkey === 'function') {
        return toUint8(await window._wcGetAccountPubkey(addr, chainId), null);
      }
    } catch (e) {}
    return null;
  }


  window.sendExecuteContract = sendExecuteContract;
  /** Несколько сообщений одной транзакцией: msgs = [{ contract, msg, funds }]. */
  window.sendExecuteMany = function (fromAddr, msgs, memo, chainId, gasLimit) {
    return sendExecuteContract(fromAddr, msgs, null, null, memo, chainId, gasLimit);
  };
})();

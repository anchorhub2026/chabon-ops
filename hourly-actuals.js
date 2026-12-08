// 「時間帯別実績」（今日の販売実績）の共通処理。index.html・uva.html・rozen.htmlで
// 共通利用する（売れた数の計算・読み込み・保存の処理を別々に書かない）。
//
// 各ページはこのファイルに加えて、以下を自分で用意する：
//   - FILLINGS（具材名の配列）
//   - SCRIPT_URL（Apps ScriptのWebアプリURL）
// 保存・読み込みは常にCode.gsのtype=hourly（GET）・type=saveHourly（POST）経由で行い、
// 「時間帯別実績」シートの同じ行・同じ列をindex.html/uva.html/rozen.htmlで共有する。

// 時間帯の既定値（開始12時・終了19時、全店舗共通）。店舗ごとに異なる範囲を設定したい場合は
// 「店舗の営業設定」の時間帯開始時刻・時間帯終了時刻を使う（resolveHourlySlots参照）。
const HOURLY_SLOTS_DEFAULT_START = 12;
const HOURLY_SLOTS_DEFAULT_END = 19;
const HOURLY_SLOTS = (function(){
  const arr = [];
  for(let h = HOURLY_SLOTS_DEFAULT_START; h <= HOURLY_SLOTS_DEFAULT_END; h++) arr.push(h);
  return arr;
})();

// ---------- この端末で実際に編集したセルだけを保存する（他の端末の入力を上書きしないため） ----------
// 販売個数は店舗ごとの端末で入力するため、同じ店舗・同じ日を別の端末でも同時に編集してよい。
// 保存時に行全体を送ってしまうと、自分が触っていないセルの（画面に残ったままの）古い値で
// 他の端末の入力を上書きしてしまうため、実際に編集した入力欄だけを「dirty」として覚え、
// 保存時にはdirtyな入力欄だけ値を送る（dirtyでない入力欄は空欄で送り、Code.gs側で
// シートの今の値がそのまま保持される。handleSaveHourly参照）。
// restoreHourlyInputs()等によるvalue直接代入（プログラムによる復元）はinputイベントを
// 発生させないため、ここで拾われるのは「ユーザーが実際に入力した」操作だけになる
// （stepStoreMadeInputの＋1/−1ボタンは、値を変えた後に自分でinputイベントを発生させている
// ため、実際の編集として正しくdirtyになる）。
const HOURLY_EDITABLE_SELECTOR = ".hourly-input, .given-input, .received-input, .made-input, " +
  ".moved-input, .moved-uva-input, .moved-rozen-input, .store-made-input";
document.addEventListener("input", (e) => {
  if(e.target && e.target.matches && e.target.matches(HOURLY_EDITABLE_SELECTOR)){
    e.target.dataset.hourlyDirty = "1";
  }
});

function isHourlyDirty(el){ return !!(el && el.dataset && el.dataset.hourlyDirty === "1"); }

// 指定した店舗の入力欄すべてのdirtyフラグを解除する。保存が成功し、画面をシートの
// 最新値に合わせて表示し直した直後に呼ぶ（これから先の保存では、今回保存した内容を
// 再送する必要が無いため）。
function clearHourlyDirtyForStore(storeKey){
  document.querySelectorAll(`[data-store="${storeKey}"]`).forEach(el => { delete el.dataset.hourlyDirty; });
}

// 店舗ごとの時間帯スロットを決める。storeSettings（admin.htmlの「店舗の営業設定」相当）に
// その店舗の時間帯開始時刻・時間帯終了時刻の指定があれば使い、どちらか・両方が未設定の場合は
// 既定値（12時・19時）にフォールバックする。時間帯別実績シート（Code.gs）が実際に記録できる
// 時間帯はHOURLY_HOURS（12〜19時）の範囲のため、開始・終了ともその範囲に収まる値を想定している。
function resolveHourlySlots(storeKey, storeSettings){
  const config = storeSettings && storeSettings[storeKey];
  const start = (config && Number.isFinite(config.hourlyStartHour)) ? config.hourlyStartHour : HOURLY_SLOTS_DEFAULT_START;
  const end = (config && Number.isFinite(config.hourlyEndHour)) ? config.hourlyEndHour : HOURLY_SLOTS_DEFAULT_END;
  if(end < start) return HOURLY_SLOTS;
  const slots = [];
  for(let h = start; h <= end; h++) slots.push(h);
  return slots;
}

// 確定プラン（confirmed-plan.jsのparseConfirmedPlansSheet()が返すオブジェクト）から、
// 具材ごとの合計個数を{具材名: 個数}の形で返す（ニギニギ隊全員の分＋本部の分の合計）。
function getTodayFillingTotals(plan){
  const totals = {};
  const toItems = qtyMap => Object.entries(qtyMap || {}).map(([filling, qty]) => ({ filling, qty }));
  (plan.memberNames || []).forEach(name => {
    toItems(plan.memberFillingQty[name]).forEach(it => {
      if(it.qty > 0) totals[it.filling] = (totals[it.filling] || 0) + it.qty;
    });
  });
  toItems(plan.hqBreakdown).forEach(it => {
    if(it.qty > 0) totals[it.filling] = (totals[it.filling] || 0) + it.qty;
  });
  return totals;
}

// 確定プランに具材別の内訳（zuidBreakdown/uvaBreakdown）がある場合は最優先でそれを使う。
// 無い場合（確定プランがその日無い、または内訳列が無い古い確定行）は
// ドラフトの zuidFillingQty / uvaFillingQty を使い（draftForecastを渡さない呼び出し元
// ＝uva.html/rozen.htmlでは常にスキップされる）、それも無い場合は全具材合計を
// zuid:uva の比率で按分して返す。FILLINGS（具材名の配列）は呼び出しページ側で定義する。
function getStoreTotals(plan, draftForecast){
  if(plan && plan.hasDetailBreakdown){
    const z = {}, u = {}, ro = {};
    FILLINGS.forEach(f => {
      z[f] = Number(plan.zuidBreakdown[f] || 0);
      u[f] = Number(plan.uvaBreakdown[f] || 0);
      ro[f] = Number((plan.rozenBreakdown && plan.rozenBreakdown[f]) || 0);
    });
    return { zuidTotals: z, uvaTotals: u, rozenTotals: ro };
  }
  if(draftForecast && draftForecast.zuidFillingQty && draftForecast.uvaFillingQty){
    const z = {}, u = {}, ro = {};
    FILLINGS.forEach(f => {
      z[f] = Number(draftForecast.zuidFillingQty[f] || 0);
      u[f] = Number(draftForecast.uvaFillingQty[f] || 0);
      ro[f] = Number((draftForecast.rozenFillingQty && draftForecast.rozenFillingQty[f]) || 0);
    });
    return { zuidTotals: z, uvaTotals: u, rozenTotals: ro };
  }
  // フォールバック：全具材合計を店舗合計比率で按分（Rozengrachtは按分せず確定数のみ別枠で加える）
  const all = getTodayFillingTotals(plan);
  const grand = (plan.zuid || 0) + (plan.uva || 0);
  const ratio = grand > 0 ? (plan.zuid || 0) / grand : 0.5;
  const z = {}, u = {}, ro = {};
  FILLINGS.forEach(f => {
    const t = all[f] || 0;
    z[f] = Math.round(t * ratio);
    u[f] = t - z[f];
    ro[f] = 0;
  });
  return { zuidTotals: z, uvaTotals: u, rozenTotals: ro };
}

// 各時間帯残数と、その時間帯の「あげた数」「受け取った数」から、時間帯ごとの売れた数・
// 累計売上を算出する（Code.gsのcalcHourlySoldAndCumulativeと完全に同じ式。
// サーバー側で保存時に計算する値と、クライアント側で入力中にリアルタイム表示する値を
// 一致させるため、計算式を2か所に別々に書かず、必ずこの関数を経由する）。
// あげた数はその時間帯で実際に減った分から除外し、受け取った数（他店舗からの合流分）は
// 見かけ上残数が増える要因のため加算してから、「純粋な販売数」を算出する。
// 売れた数[i] = (i==0 ? 作った数 : 直前の残数) + 受け取った数[i] - 残数[i] - あげた数[i]
//              （残数の前後どちらかが未入力ならnull）
// 累計売上[i] = 作った数 + (0〜iの受け取った数の累計) - 残数[i] - (0〜iのあげた数の累計)（残数が未入力ならnull）
function calcHourlySoldAndCumulative(made, remains, givens, receiveds){
  const sold = [];
  const cumulative = [];
  let prev = made;
  let givenSum = 0;
  let receivedSum = 0;
  for(let i = 0; i < remains.length; i++){
    const curr = remains[i];
    const hasCurr = curr !== "" && curr !== null && curr !== undefined;
    const hasPrev = prev !== "" && prev !== null && prev !== undefined;
    const given = Number(givens[i] || 0);
    const received = Number((receiveds && receiveds[i]) || 0);
    sold.push(hasCurr && hasPrev ? (Number(prev) + received - Number(curr) - given) : null);
    givenSum += given;
    receivedSum += received;
    const hasMade = made !== "" && made !== null && made !== undefined;
    cumulative.push(hasCurr && hasMade ? (Number(made) + receivedSum - Number(curr) - givenSum) : null);
    prev = curr;
  }
  return { sold, cumulative };
}

// 1店舗分の実績入力テーブルのHTML（具材×時間帯の入力欄）を組み立てる。
// Zuid・UvA・Rozengrachtは、他店舗からの合流分「受け取った数」を時間帯ごとに入力できる。
// UvA・Rozengrachtは、営業終了時に残った分をZuidへ運ぶ「Zuidへ移動した数」を1日1回
// （具材ごと）入力できる。Zuid・UvAは、営業終了時に残った分をRozengrachtへ運ぶ
// 「Rozengrachtへ移動した数」を同じく1日1回入力できる。Rozengrachtは、営業終了時に
// 残った分をUvAへ運ぶ「UvAへ移動した数」も同じく1日1回入力できる。
// 「Zuidへ移動」「Rozengrachtへ移動」の列は、どの店舗からの移動かに関わらず同じ列
// （シート上は行ごと＝どの店舗の行かで区別する）を使い回す。「UvAへ移動」は今回新設した列。
// slotsを省略した場合はHOURLY_SLOTS（既定の時間帯）を使う。
// madeReadonly=trueを指定すると「作った数」欄を読み取り専用にする（uva.html/rozen.html用。
// 確定プランの数を表示するだけで、スタッフが変更できないようにするため）。
// index.htmlは従来通りfalse（編集可能）のまま、動作を変えない。
// storeMadeItems（省略可）：この店舗で「店舗で作り、売れた数だけを記録する商品」
// （例：Rozengrachtの「炙り味噌」）の一覧。store-settings.jsのgetStoreMadeItems参照。
// 具材の行の下・合計の行の上に、商品ごとに1行追加する。この行は「売れた数」をそのまま
// 入力するだけで、残り・あげた数・受け取った数・作った数・移動の欄は出さない
// （本部・ニギニギ隊が作るおにぎりとは別の仕組みのため）。
function buildStoreTable(storeKey, fillings, totals, slots, madeReadonly, storeMadeItems){
  const hourlySlots = slots || HOURLY_SLOTS;
  const showReceived = storeKey === "Zuid" || storeKey === "UvA" || storeKey === "Rozengracht";
  const showMovedToZuid = storeKey === "UvA" || storeKey === "Rozengracht";
  const showMovedToUva = storeKey === "Rozengracht";
  const showMovedToRozengracht = storeKey === "Zuid" || storeKey === "UvA";
  const receivedTitle = "受け取った数（他店舗から）";
  const slotSubhead = showReceived ? "残り／あげ／受取" : "残り／あげ";
  const slotHeaders = hourlySlots.map(h => `<th>${h}時<br><span class="slot-subhead">${slotSubhead}</span></th>`).join("");
  const rows = fillings.map((f, fi) => {
    const slotCells = hourlySlots.map((h, si) => `
      <td data-slot="${si}">
        <input type="number" inputmode="numeric" class="hourly-input"
               data-store="${storeKey}" data-filling="${f}" data-slot="${si}"
               min="0" placeholder="—">
        <div class="slot-extra-row">
          <input type="number" inputmode="numeric" class="given-input" title="あげた数"
                 data-store="${storeKey}" data-filling="${f}" data-slot="${si}"
                 min="0" placeholder="あげ" value="0">
          ${showReceived ? `<input type="number" inputmode="numeric" class="received-input" title="${receivedTitle}"
                 data-store="${storeKey}" data-filling="${f}" data-slot="${si}"
                 min="0" placeholder="受取" value="0">` : ""}
        </div>
        <div class="sold-display" id="sold-${storeKey}-${fi}-${si}"></div>
        <div class="cum-display" id="cum-${storeKey}-${fi}-${si}"></div>
      </td>`).join("");
    const movedZuidCell = showMovedToZuid ? `<td><input type="number" inputmode="numeric" class="moved-input" title="Zuidへ移動した数"
                 data-store="${storeKey}" data-filling="${f}"
                 min="0" placeholder="0" value="0"></td>` : "";
    const movedUvaCell = showMovedToUva ? `<td><input type="number" inputmode="numeric" class="moved-uva-input" title="UvAへ移動した数"
                 data-store="${storeKey}" data-filling="${f}"
                 min="0" placeholder="0" value="0"></td>` : "";
    const movedRozenCell = showMovedToRozengracht ? `<td><input type="number" inputmode="numeric" class="moved-rozen-input" title="Rozengrachtへ移動した数"
                 data-store="${storeKey}" data-filling="${f}"
                 min="0" placeholder="0" value="0"></td>` : "";
    return `<tr>
      <td class="col-name">${f}</td>
      <td><input type="number" inputmode="numeric" class="made-input"
                 data-store="${storeKey}" data-filling="${f}"
                 value="${totals[f]}" min="0"${madeReadonly ? " readonly" : ""}></td>
      ${movedZuidCell}
      ${movedUvaCell}
      ${movedRozenCell}
      ${slotCells}
    </tr>`;
  }).join("");
  // 店舗で作り、売れた数だけを記録する商品の行。具材の行の下・合計の行の上に追加する。
  // 作った数・移動の欄は無いため「—」のプレースホルダーで列数を揃える
  // （movedPlaceholderCellsと同じ考え方）。
  const storeMadePlaceholders = `${showMovedToZuid ? `<td class="store-made-placeholder">—</td>` : ""}${showMovedToUva ? `<td class="store-made-placeholder">—</td>` : ""}${showMovedToRozengracht ? `<td class="store-made-placeholder">—</td>` : ""}`;
  const storeMadeRows = (storeMadeItems || []).map((item, ii) => {
    const slotCells = hourlySlots.map((h, si) => `
      <td data-slot="${si}">
        <input type="number" inputmode="numeric" class="store-made-input"
               data-store="${storeKey}" data-item="${item}" data-slot="${si}"
               min="0" placeholder="売れた数">
        <div class="cum-display" id="storemade-cum-${storeKey}-${ii}-${si}"></div>
      </td>`).join("");
    // ＋1／−1ボタン：今の時刻の時間帯の売れた数を直接増減し、0.8秒後に自動保存する
    // （stepStoreMadeInput参照）。残り等から計算する他の具材と違い、注文ごとに押すだけで
    // 入力できるようにするため。数字欄への直接入力・修正も従来どおりできる。
    return `<tr class="store-made-row">
      <td class="col-name store-made-name-cell">
        ${item}
        <div class="store-made-hint">注文ごとに＋1</div>
        <div class="store-made-step-buttons">
          <button type="button" class="store-made-step-btn minus" data-store="${storeKey}" data-item="${item}" data-delta="-1" aria-label="${item}を1個減らす">−1</button>
          <button type="button" class="store-made-step-btn plus" data-store="${storeKey}" data-item="${item}" data-delta="1" aria-label="${item}を1個増やす">＋1</button>
        </div>
      </td>
      <td class="store-made-placeholder">—</td>
      ${storeMadePlaceholders}
      ${slotCells}
    </tr>`;
  }).join("");

  const remainCells = hourlySlots.map((h, si) =>
    `<td class="total-cell"><span id="total-remain-${storeKey}-${si}"></span></td>`).join("");
  const soldCells = hourlySlots.map((h, si) =>
    `<td class="total-cell"><span id="total-sold-${storeKey}-${si}"></span></td>`).join("");
  // total-cum-{店舗}-{スロット}は、店舗で作る商品（炙り味噌等）を含めた「全具材累計売上」の
  // 表示用の値。onigiri-cum-{店舗}-{スロット}は、おにぎりの残数だけから算出した累計（炙り味噌を
  // 含まない）で、Rozengrachtの「見込み」（炊飯の目安）等、おにぎりの数だけを使う計算はこちらを
  // 読む（readStoreTotalAtHour参照。画面には表示しない）。
  const cumCells = hourlySlots.map((h, si) =>
    `<td class="total-cell"><span id="total-cum-${storeKey}-${si}"></span><span id="onigiri-cum-${storeKey}-${si}" style="display:none"></span></td>`).join("");
  const movedZuidHeader = showMovedToZuid ? `<th>Zuidへ<br>移動</th>` : "";
  const movedUvaHeader = showMovedToUva ? `<th>UvAへ<br>移動</th>` : "";
  const movedRozenHeader = showMovedToRozengracht ? `<th>Rozengrachtへ<br>移動</th>` : "";
  const movedZuidTotalCell = showMovedToZuid ? `<td class="total-cell"><span id="total-moved-${storeKey}"></span></td>` : "";
  const movedUvaTotalCell = showMovedToUva ? `<td class="total-cell"><span id="total-movedUva-${storeKey}"></span></td>` : "";
  const movedRozenTotalCell = showMovedToRozengracht ? `<td class="total-cell"><span id="total-movedRozen-${storeKey}"></span></td>` : "";
  const movedPlaceholderCells = `${showMovedToZuid ? "<td>—</td>" : ""}${showMovedToUva ? "<td>—</td>" : ""}${showMovedToRozengracht ? "<td>—</td>" : ""}`;
  return `<table class="hourly-table">
    <thead><tr><th class="col-name">具材</th><th>作った数</th>${movedZuidHeader}${movedUvaHeader}${movedRozenHeader}${slotHeaders}</tr></thead>
    <tbody>
      ${rows}
      ${storeMadeRows}
      <tr class="total-row"><td class="col-name">残り合計</td><td class="total-cell"><span id="total-made-${storeKey}"></span></td>${movedZuidTotalCell}${movedUvaTotalCell}${movedRozenTotalCell}${remainCells}</tr>
      <tr class="total-row"><td class="col-name">売った合計</td><td class="total-cell"><span id="total-sold-grand-${storeKey}"></span></td>${movedPlaceholderCells}${soldCells}</tr>
      <tr class="total-row"><td class="col-name">全具材累計売上</td><td>—</td>${movedPlaceholderCells}${cumCells}</tr>
    </tbody>
  </table>`;
}

// 1店舗分の「売れた数・累計・合計」表示をDOMに反映する（入力中のリアルタイム更新、
// および読み込み直後の初期表示の両方で使う）。slotsを省略した場合はHOURLY_SLOTSを使う。
// storeMadeItems（省略可）：この店舗で「店舗で作り、売れた数だけを記録する商品」の一覧
// （buildStoreTable参照）。入力された売れた数を、時間帯ごとの「売った合計」「全具材
// 累計売上」・1日の売上合計（売った合計の「作った数」列位置の表示）に含める。
// おにぎりの残数だけから算出した累計（onigiri-cum-{店舗}-{スロット}）は、炙り味噌を含めない
// 別の値として常に書き込む（Rozengrachtの「見込み」等、おにぎりの数だけを使う計算のため）。
function updateStoreSoldDisplay(storeKey, fillings, slots, storeMadeItems){
  const hourlySlots = slots || HOURLY_SLOTS;
  const nSlots = hourlySlots.length;
  const remainTotals = new Array(nSlots).fill(0);
  const soldTotals = new Array(nSlots).fill(0);
  const cumTotals = new Array(nSlots).fill(0);
  const remainCount = new Array(nSlots).fill(0);
  const soldCount = new Array(nSlots).fill(0);
  const cumCount = new Array(nSlots).fill(0);
  let madeTotal = 0;
  let movedTotal = 0;
  let movedUvaTotal = 0;
  let movedRozenTotal = 0;

  fillings.forEach((f, fi) => {
    const madeEl = document.querySelector(`.made-input[data-store="${storeKey}"][data-filling="${f}"]`);
    const made = madeEl ? (parseInt(madeEl.value, 10) || 0) : 0;
    madeTotal += made;

    const movedEl = document.querySelector(`.moved-input[data-store="${storeKey}"][data-filling="${f}"]`);
    if(movedEl) movedTotal += (parseInt(movedEl.value, 10) || 0);

    const movedUvaEl = document.querySelector(`.moved-uva-input[data-store="${storeKey}"][data-filling="${f}"]`);
    if(movedUvaEl) movedUvaTotal += (parseInt(movedUvaEl.value, 10) || 0);

    const movedRozenEl = document.querySelector(`.moved-rozen-input[data-store="${storeKey}"][data-filling="${f}"]`);
    if(movedRozenEl) movedRozenTotal += (parseInt(movedRozenEl.value, 10) || 0);

    // 完売後の自動ゼロ入力：残数が0になったら以降の空欄に0を入力
    let hitZero = false;
    hourlySlots.forEach((h, si) => {
      const el = document.querySelector(`.hourly-input[data-store="${storeKey}"][data-filling="${f}"][data-slot="${si}"]`);
      if(!el) return;
      if(hitZero && el.value === "") el.value = "0";
      if(el.value !== "" && parseInt(el.value, 10) === 0) hitZero = true;
    });

    const vals = hourlySlots.map((h, si) => {
      const el = document.querySelector(`.hourly-input[data-store="${storeKey}"][data-filling="${f}"][data-slot="${si}"]`);
      return (el && el.value !== "") ? parseInt(el.value, 10) : null;
    });
    const givensArr = hourlySlots.map((h, si) => {
      const el = document.querySelector(`.given-input[data-store="${storeKey}"][data-filling="${f}"][data-slot="${si}"]`);
      return el ? (parseInt(el.value, 10) || 0) : 0;
    });
    const receivedsArr = hourlySlots.map((h, si) => {
      const el = document.querySelector(`.received-input[data-store="${storeKey}"][data-filling="${f}"][data-slot="${si}"]`);
      return el ? (parseInt(el.value, 10) || 0) : 0;
    });

    const { sold, cumulative } = calcHourlySoldAndCumulative(made, vals, givensArr, receivedsArr);

    let lastKnownCum = null;
    hourlySlots.forEach((h, si) => {
      const soldEl = document.getElementById(`sold-${storeKey}-${fi}-${si}`);
      const cumEl = document.getElementById(`cum-${storeKey}-${fi}-${si}`);
      const curr = vals[si];
      if(curr !== null){
        remainTotals[si] += curr;
        remainCount[si]++;
      }

      const cum = cumulative[si];
      if(cum !== null){
        if(cumEl) cumEl.textContent = `累計:${cum}`;
        cumTotals[si] += cum;
        cumCount[si]++;
        lastKnownCum = cum;
      } else {
        if(cumEl) cumEl.textContent = "";
        // 「全具材累計売上」は本来"その時点までの累計"を表す値のため、この具材だけ
        // その時間帯が未入力でも合計から丸ごと除外してしまうと、他の具材は入力済みなのに
        // 合計だけ不自然に小さくなってしまう。その具材の直近に判明している累計値を
        // そのまま繰り越して合計に含めることで、未入力の具材が1つでもあると合計が
        // 実態より小さく見える問題を防ぐ。
        if(lastKnownCum !== null){
          cumTotals[si] += lastKnownCum;
          cumCount[si]++;
        }
      }

      const s = sold[si];
      if(s === null){ if(soldEl) soldEl.textContent = ""; return; }
      if(soldEl){
        soldEl.textContent = `売:${s}`;
        soldEl.className = s < 0 ? "sold-display sold-neg" : "sold-display";
      }
      soldTotals[si] += s;
      soldCount[si]++;
    });
  });

  // 店舗で作り、売れた数だけを記録する商品の入力を集計する（残数の概念が無いため、
  // 入力された値をそのまま「売れた数」として扱い、時間帯ごとの累計は単純な積算で求める）。
  const madeSoldTotals = new Array(nSlots).fill(0);
  const madeCumTotals = new Array(nSlots).fill(0);
  const madeSoldCount = new Array(nSlots).fill(0);
  const madeCumCount = new Array(nSlots).fill(0);
  (storeMadeItems || []).forEach((item, ii) => {
    let itemCum = 0;
    let itemHasAny = false;
    hourlySlots.forEach((h, si) => {
      const el = document.querySelector(`.store-made-input[data-store="${storeKey}"][data-item="${item}"][data-slot="${si}"]`);
      const v = (el && el.value !== "") ? (parseInt(el.value, 10) || 0) : null;
      const cumEl = document.getElementById(`storemade-cum-${storeKey}-${ii}-${si}`);
      if(v !== null){
        itemCum += v;
        itemHasAny = true;
        madeSoldTotals[si] += v;
        madeSoldCount[si]++;
        madeCumTotals[si] += itemCum;
        madeCumCount[si]++;
        if(cumEl) cumEl.textContent = `累計:${itemCum}`;
      } else if(itemHasAny){
        // 「全具材累計売上」と同じ考え方：未入力の時間帯も直近の累計をそのまま繰り越す
        madeCumTotals[si] += itemCum;
        madeCumCount[si]++;
        if(cumEl) cumEl.textContent = `累計:${itemCum}`;
      } else if(cumEl){
        cumEl.textContent = "";
      }
    });
  });

  // 合計行を更新
  const mEl = document.getElementById(`total-made-${storeKey}`);
  if(mEl) mEl.textContent = String(madeTotal);
  const movedEl = document.getElementById(`total-moved-${storeKey}`);
  if(movedEl) movedEl.textContent = String(movedTotal);
  const movedUvaEl = document.getElementById(`total-movedUva-${storeKey}`);
  if(movedUvaEl) movedUvaEl.textContent = String(movedUvaTotal);
  const movedRozenEl = document.getElementById(`total-movedRozen-${storeKey}`);
  if(movedRozenEl) movedRozenEl.textContent = String(movedRozenTotal);
  let soldGrandTotal = 0;
  let soldGrandCount = 0;
  hourlySlots.forEach((h, si) => {
    const rEl = document.getElementById(`total-remain-${storeKey}-${si}`);
    const sEl = document.getElementById(`total-sold-${storeKey}-${si}`);
    const cEl = document.getElementById(`total-cum-${storeKey}-${si}`);
    const onigiriCEl = document.getElementById(`onigiri-cum-${storeKey}-${si}`);
    if(rEl) rEl.textContent = remainCount[si] > 0 ? String(remainTotals[si]) : "";
    const combinedSoldCount = soldCount[si] + madeSoldCount[si];
    const combinedSold = soldTotals[si] + madeSoldTotals[si];
    if(sEl) sEl.textContent = combinedSoldCount > 0 ? String(combinedSold) : "";
    const combinedCumCount = cumCount[si] + madeCumCount[si];
    const combinedCum = cumTotals[si] + madeCumTotals[si];
    if(cEl) cEl.textContent = combinedCumCount > 0 ? String(combinedCum) : "";
    // おにぎりの数だけから算出した累計（炙り味噌を含まない。画面には表示しない）
    if(onigiriCEl) onigiriCEl.textContent = cumCount[si] > 0 ? String(cumTotals[si]) : "";
    if(combinedSoldCount > 0){ soldGrandTotal += combinedSold; soldGrandCount++; }
  });
  // 「作った数」列の位置に、全時間帯・全具材（店舗で作る商品を含む）を通した売った合計数を表示する
  const sgEl = document.getElementById(`total-sold-grand-${storeKey}`);
  if(sgEl) sgEl.textContent = soldGrandCount > 0 ? String(soldGrandTotal) : "";
}

// 複数店舗分まとめて更新したい呼び出し元（index.html）向けの薄いラッパー。
function updateSoldDisplay(storeKeys, fillings, slotsByStore, storeMadeItemsByStore){
  storeKeys.forEach(storeKey => updateStoreSoldDisplay(
    storeKey, fillings,
    slotsByStore && slotsByStore[storeKey],
    storeMadeItemsByStore && storeMadeItemsByStore[storeKey]
  ));
}

// dateIso（yyyy-MM-dd）を指定すると、Apps Script側でその日付の行だけに絞って
// 返すため、実績シートの行数が増えてもレスポンスが肥大化しない。
// sinceIso（yyyy-MM-dd）を指定すると、その日付以降の行だけを返す（dateIsoと同時指定時は
// dateIsoが優先される）。Zuidの「売れ行き＋天気」の直近売れ行き(L)計算用に、全件より
// 軽い範囲で最近のデータだけを取得したい場合に使う。
async function fetchHourlyData(scriptUrl, dateIso, sinceIso){
  try{
    const params = dateIso ? `&date=${encodeURIComponent(dateIso)}` : (sinceIso ? `&since=${encodeURIComponent(sinceIso)}` : "");
    const url = `${scriptUrl}?type=hourly${params}`;
    const res = await fetch(url, { cache: "no-store" });
    const json = await res.json();
    return json.rows || [];
  }catch(e){
    console.warn("時間帯別実績の取得失敗:", e);
    return [];
  }
}

// slotsByStore（{店舗名: 時間帯配列}。省略可）を指定すると、店舗ごとに異なる時間帯の範囲
// （resolveHourlySlots参照）で復元できる。指定が無い店舗・slotsByStore自体を省略した場合は
// slots（省略時はHOURLY_SLOTS）を使う（index.html/uva.html/rozen.htmlのいずれも、開始時刻は
// 全店舗共通のため、同じ日付列インデックスが同じ時刻を指す前提で安全に動く）。
function restoreHourlyInputs(rows, todayIso, slots, slotsByStore){
  const keyCache = {};
  function keysForStore(sk){
    if(keyCache[sk]) return keyCache[sk];
    const hourlySlots = (slotsByStore && slotsByStore[sk]) || slots || HOURLY_SLOTS;
    const built = {
      slotKeys: hourlySlots.map(h => `r${h}`),
      givenKeys: hourlySlots.map(h => `given${h}`),
      receivedKeys: hourlySlots.map(h => `received${h}`),
      lunchKeys: hourlySlots.map(h => `lunch${h}`),
      stampKeys: hourlySlots.map(h => `stamp${h}`),
    };
    keyCache[sk] = built;
    return built;
  }
  const noteRestored = {};
  const soldOutRestored = {};
  rows.filter(r => r.date === todayIso).forEach(row => {
    const sk = row.store;
    const f  = row.filling;
    // 店舗で作り、売れた数だけを記録する商品の行（madeSold{時}のキーを持つ行。
    // getHourlySheetRowsが、この商品名の行にのみ付ける）は、専用の入力欄
    // （store-made-input）にそのまま復元する。作った数・移動・残り等は対象外のため
    // 通常の具材の復元処理はスキップする。
    if(Object.keys(row).some(k => k.indexOf("madeSold") === 0)){
      const hourlySlots = (slotsByStore && slotsByStore[sk]) || slots || HOURLY_SLOTS;
      hourlySlots.forEach((h, si) => {
        const v = row[`madeSold${h}`];
        if(v !== "" && v !== null && v !== undefined){
          const el = document.querySelector(`.store-made-input[data-store="${sk}"][data-item="${f}"][data-slot="${si}"]`);
          if(el) el.value = String(v);
        }
      });
      return;
    }
    const { slotKeys, givenKeys, receivedKeys, lunchKeys, stampKeys } = keysForStore(sk);
    // 作った数（.made-input）は、時間帯別実績シートの値では絶対に上書きしない。
    // 作った数は必ず確定プラン（無い日は作業中プラン）から表示するものであり、
    // buildStoreTable()がtotals[f]（getStoreTotals由来）で既に正しくセットしている。
    // 以前はここでrow.total（時間帯別実績シートの「作った数」列）で上書きしていたが、
    // この列はこの端末が実際に編集したセルだけを送るようになった（dirtyでなければ空欄で
    // 送る）ため、その日最初の保存など既存行が無いタイミングでは0になってしまうことがあり、
    // それを読み戻すとここで0が表示され、売れた数がマイナスになる不具合があった。
    // Zuidへ移動した数を復元（UvA・Rozengracht）
    if(row.movedToZuid !== "" && row.movedToZuid !== null && row.movedToZuid !== undefined){
      const movedEl = document.querySelector(`.moved-input[data-store="${sk}"][data-filling="${f}"]`);
      if(movedEl) movedEl.value = String(row.movedToZuid);
    }
    // UvAへ移動した数を復元（Rozengrachtのみ）
    if(row.movedToUva !== "" && row.movedToUva !== null && row.movedToUva !== undefined){
      const movedUvaEl = document.querySelector(`.moved-uva-input[data-store="${sk}"][data-filling="${f}"]`);
      if(movedUvaEl) movedUvaEl.value = String(row.movedToUva);
    }
    // Rozengrachtへ移動した数を復元（Zuid・UvAのみ）
    if(row.movedToRozengracht !== "" && row.movedToRozengracht !== null && row.movedToRozengracht !== undefined){
      const movedRozenEl = document.querySelector(`.moved-rozen-input[data-store="${sk}"][data-filling="${f}"]`);
      if(movedRozenEl) movedRozenEl.value = String(row.movedToRozengracht);
    }
    // 時間帯残数・あげた数・受け取った数を復元
    slotKeys.forEach((key, si) => {
      const v = row[key];
      if(v !== "" && v !== null && v !== undefined){
        const el = document.querySelector(`.hourly-input[data-store="${sk}"][data-filling="${f}"][data-slot="${si}"]`);
        if(el) el.value = String(v);
      }
      // 新形式「あげた数」があればそれを使い、なければ旧形式（ランチ＋スタンプ）にフォールバックする
      let givenV = row[givenKeys[si]];
      if(givenV === "" || givenV === null || givenV === undefined){
        const lunchV = Number(row[lunchKeys[si]] || 0);
        const stampV = Number(row[stampKeys[si]] || 0);
        givenV = (lunchV || stampV) ? (lunchV + stampV) : "";
      }
      if(givenV !== "" && givenV !== null && givenV !== undefined){
        const givenEl = document.querySelector(`.given-input[data-store="${sk}"][data-filling="${f}"][data-slot="${si}"]`);
        if(givenEl) givenEl.value = String(givenV);
      }
      const receivedV = row[receivedKeys[si]];
      if(receivedV !== "" && receivedV !== null && receivedV !== undefined){
        const receivedEl = document.querySelector(`.received-input[data-store="${sk}"][data-filling="${f}"][data-slot="${si}"]`);
        if(receivedEl) receivedEl.value = String(receivedV);
      }
    });
    // 備考を復元（店舗ごとに1回）
    if(!noteRestored[sk] && row.note){
      const noteEl = document.getElementById(`notes-${sk}`);
      if(noteEl) noteEl.value = row.note;
      noteRestored[sk] = true;
    }
    // UvA 販売場所名を復元
    if(sk === "UvA" && row.location && row.location !== "UvA"){
      const locEl = document.getElementById("uvaLocationInput");
      if(locEl) locEl.value = row.location;
    }
    // 販売終了時間を復元（店舗ごとに1回）
    if(!soldOutRestored[sk] && row.soldOutTime){
      const soldOutEl = document.getElementById(`soldoutTime-${sk}`);
      if(soldOutEl) soldOutEl.value = row.soldOutTime;
      soldOutRestored[sk] = true;
    }
  });
}

// 1店舗分の実績をCode.gs（type=saveHourly）に保存する。販売個数は各店舗の端末で入力する
// ため、楽観的ロック（他の端末が更新していたら保存を止める）は行わない。この端末で実際に
// 編集したセル（isHourlyDirty）だけを送り、編集していないセルは空欄で送る＝Code.gs側で
// シートの今の値（他の端末の入力を含む）がそのまま保持される（handleSaveHourly参照）。
// 同じセルを2端末で編集した場合は、後から保存した方の値になる（単純な上書き）。
// 保存が成功したら、その店舗のセルをシートの最新値に合わせて表示し直し（他の端末の入力も
// 反映される）、dirtyフラグを解除する。
//
// ctx: {
//   scriptUrl, storeKey, dateIso, fillings, hourlySlots（省略可。既定はHOURLY_SLOTS）,
//   weekday（省略可。無ければdateIsoから算出）, weather（省略可）, temp（省略可）,
//   location（省略可。既定はstoreKey）, note（省略可）, soldOutTime（省略可）,
//   storeMadeItems（省略可。この店舗で「店舗で作り、売れた数だけを記録する商品」の一覧。
//     store-settings.jsのgetStoreMadeItems参照）,
// }
// 戻り値: { ok:true, savedAt:Date, rows } | { ok:false, reason:"network", error? }
const HOURLY_DAY_NAMES_JA = ["日","月","火","水","木","金","土"];

async function saveStoreActual(ctx){
  const { scriptUrl, storeKey, dateIso, fillings } = ctx;
  const hourlySlots = ctx.hourlySlots || HOURLY_SLOTS;

  const weekday = ctx.weekday || (HOURLY_DAY_NAMES_JA[new Date(`${dateIso}T00:00:00`).getDay()] + "曜");
  const location = ctx.location || storeKey;

  // 実際に編集した（isHourlyDirtyな）セルだけ値を送る。編集していないセルは空欄で送り、
  // Code.gs側でシートの今の値（他の端末の入力を含む）をそのまま保持させる。
  const items = fillings.map(f => {
    const madeEl = document.querySelector(`.made-input[data-store="${storeKey}"][data-filling="${f}"]`);
    const made = isHourlyDirty(madeEl) ? (parseInt(madeEl.value, 10) || 0) : "";
    const movedEl = document.querySelector(`.moved-input[data-store="${storeKey}"][data-filling="${f}"]`);
    const moved = isHourlyDirty(movedEl) ? (parseInt(movedEl.value, 10) || 0) : "";
    const movedUvaEl = document.querySelector(`.moved-uva-input[data-store="${storeKey}"][data-filling="${f}"]`);
    const movedUva = isHourlyDirty(movedUvaEl) ? (parseInt(movedUvaEl.value, 10) || 0) : "";
    const movedRozenEl = document.querySelector(`.moved-rozen-input[data-store="${storeKey}"][data-filling="${f}"]`);
    const movedRozen = isHourlyDirty(movedRozenEl) ? (parseInt(movedRozenEl.value, 10) || 0) : "";
    const sv = hourlySlots.map((h, si) => {
      const el = document.querySelector(`.hourly-input[data-store="${storeKey}"][data-filling="${f}"][data-slot="${si}"]`);
      return (isHourlyDirty(el) && el.value !== "") ? parseInt(el.value, 10) : "";
    });
    const gv = hourlySlots.map((h, si) => {
      const el = document.querySelector(`.given-input[data-store="${storeKey}"][data-filling="${f}"][data-slot="${si}"]`);
      return isHourlyDirty(el) ? (parseInt(el.value, 10) || 0) : "";
    });
    const rv = hourlySlots.map((h, si) => {
      const el = document.querySelector(`.received-input[data-store="${storeKey}"][data-filling="${f}"][data-slot="${si}"]`);
      return isHourlyDirty(el) ? (parseInt(el.value, 10) || 0) : "";
    });
    const item = { filling: f, total: made, movedToZuid: moved, movedToUva: movedUva, movedToRozengracht: movedRozen };
    hourlySlots.forEach((h, si) => {
      item[`r${h}`] = sv[si];
      item[`given${h}`] = gv[si];
      item[`received${h}`] = rv[si];
    });
    return item;
  });

  // 店舗で作り、売れた数だけを記録する商品（例：Rozengrachtの「炙り味噌」）。
  // 作った数・移動・残り・あげた数・受け取った数は送らない（対象外のため）。
  const storeMadeItems = (ctx.storeMadeItems || []).map(item => {
    const entry = { filling: item };
    hourlySlots.forEach((h, si) => {
      const el = document.querySelector(`.store-made-input[data-store="${storeKey}"][data-item="${item}"][data-slot="${si}"]`);
      entry[`sold${h}`] = (isHourlyDirty(el) && el.value !== "") ? parseInt(el.value, 10) : "";
    });
    return entry;
  });

  const payload = {
    type: "saveHourly",
    date: dateIso,
    weekday,
    weather: ctx.weather || "",
    temp: (ctx.temp !== undefined && ctx.temp !== null) ? ctx.temp : "",
    stores: [{
      store: storeKey, location, items: items.concat(storeMadeItems),
      // note/soldOutTimeは、呼び出し元が指定しなかった場合はundefinedのままにする
      // （JSON.stringifyでキーごと省略される）。uva.html/rozen.htmlはこの欄のUIを
      // 持たないため指定しない＝Code.gs側で既存の値がそのまま保たれる
      // （空文字を明示的に送ると「意図的に空にした」とみなされ上書きされてしまうため）。
      note: ctx.note, soldOutTime: ctx.soldOutTime,
    }],
  };

  try{
    await fetch(scriptUrl, { method: "POST", mode: "no-cors", body: JSON.stringify(payload) });
    // no-corsのレスポンスは中身を読めないため、保存できたかどうかは分からない。
    // 保存直後にもう一度読み直し、この店舗の画面をシートの最新値（他の端末の入力も含む）に
    // 合わせて表示し直し、dirtyフラグを解除する（今回保存した分の再送が不要になる）。
    const freshRows = await fetchHourlyData(scriptUrl, dateIso);
    const storeRows = freshRows.filter(r => r.store === storeKey);
    restoreHourlyInputs(storeRows, dateIso, hourlySlots);
    clearHourlyDirtyForStore(storeKey);
    return { ok: true, savedAt: new Date(), rows: freshRows };
  }catch(e){
    return { ok: false, reason: "network", error: e };
  }
}

// ---------- 店舗で作り、売れた数だけを記録する商品の「＋1」「−1」ボタン ----------
// （例：Rozengrachtの炙り味噌チーズ。index.html/uva.html/rozen.htmlで共通利用）

// 今の時刻から、該当する時間帯スロットのインデックスを返す。営業時間前なら最初のスロット、
// 営業時間後なら最後のスロットに足す（ユーザー指示どおり）。
function currentHourlySlotIndexForStep(hourlySlots){
  const h = new Date().getHours();
  if(h < hourlySlots[0]) return 0;
  if(h > hourlySlots[hourlySlots.length - 1]) return hourlySlots.length - 1;
  for(let i = hourlySlots.length - 1; i >= 0; i--){
    if(hourlySlots[i] <= h) return i;
  }
  return 0;
}

// ＋1／−1を押して値が変わったセルを一瞬光らせ、どこに入ったか分かるようにする
function flashStoreMadeCell(el){
  const td = el && el.closest && el.closest("td");
  if(!td) return;
  td.classList.remove("store-made-flash");
  // 直前のアニメーションが残っていても、クラスを一度外して付け直すことで必ず再生させる
  void td.offsetWidth;
  td.classList.add("store-made-flash");
  setTimeout(() => td.classList.remove("store-made-flash"), 700);
}

// デバウンス状態（店舗×商品ごと）。短時間に連打された分はpendingDeltaに積算し、
// 0.8秒操作が無ければまとめて1回だけ保存する。
const storeMadeStepState = {};

// 「＋1」「−1」ボタンの処理本体。buildSaveCtx()は、呼び出し側（index.html/uva.html/
// rozen.html）がsaveStoreActual()に渡すのと同じ形のctxオブジェクトを返す関数
// （scriptUrl・storeKey・dateIso・fillings・hourlySlots・storeMadeItems等）。
// onSaved(result)は保存結果を受け取るコールバック（画面表示の更新用。省略可）。
function stepStoreMadeInput(storeKey, item, hourlySlots, delta, buildSaveCtx, onSaved){
  const si = currentHourlySlotIndexForStep(hourlySlots);
  const el = document.querySelector(`.store-made-input[data-store="${storeKey}"][data-item="${item}"][data-slot="${si}"]`);
  if(!el) return;
  const curr = el.value !== "" ? (parseInt(el.value, 10) || 0) : 0;
  const next = Math.max(0, curr + delta); // 0より下にはしない
  el.value = String(next);
  el.dispatchEvent(new Event("input", { bubbles: true }));
  flashStoreMadeCell(el);

  const key = `${storeKey}::${item}`;
  if(!storeMadeStepState[key]) storeMadeStepState[key] = { pendingDelta: 0 };
  const state = storeMadeStepState[key];
  state.pendingDelta += (next - curr); // 0未満に調整された分を差分として積算する
  state.slotIndex = si;
  if(state.timer) clearTimeout(state.timer);
  state.timer = setTimeout(() => {
    delete storeMadeStepState[key];
    commitStoreMadeStep(storeKey, item, hourlySlots, state.slotIndex, state.pendingDelta, buildSaveCtx, onSaved);
  }, 800);
}

// 0.8秒の操作停止後に呼ばれる、実際の保存処理。保存前に必ず最新の値を読み直し、
// その値に（連打分も含めた、他の端末による更新後の値を基準にした）積算差分を足した上で
// 保存する。これにより、2台の端末でほぼ同時に＋1を押しても、押した回数の合計がそのまま
// 反映される（片方の入力が消えることはない）。
async function commitStoreMadeStep(storeKey, item, hourlySlots, slotIndex, pendingDelta, buildSaveCtx, onSaved){
  const ctx = buildSaveCtx();
  const freshRows = await fetchHourlyData(ctx.scriptUrl, ctx.dateIso);
  const hourKey = hourlySlots[slotIndex];
  const freshRow = freshRows.find(r => r.store === storeKey && r.filling === item);
  const freshVal = freshRow ? (Number(freshRow[`madeSold${hourKey}`]) || 0) : 0;
  const finalVal = Math.max(0, freshVal + pendingDelta);

  const el = document.querySelector(`.store-made-input[data-store="${storeKey}"][data-item="${item}"][data-slot="${slotIndex}"]`);
  if(el){ el.value = String(finalVal); el.dispatchEvent(new Event("input", { bubbles: true })); }

  const result = await saveStoreActual(ctx);
  if(onSaved) onSaved(result);
}

// ---------- 今日の販売メモ（店舗×日付ごとに1つ。「時間帯別実績」シートの既存の
// 「備考」列にそのまま保存される。新しい列は追加しない）----------
// 500文字は目安（ハード制限ではない）。超えても保存できるが、入力欄の下に注意を表示する。
const NOTE_LENGTH_GUIDE = 500;

// index.html/uva.html/rozen.htmlで共通のメモ欄HTML。label省略時は「今日の販売メモ」
// （index.htmlの既存表記に合わせる）。
function buildNotesAreaHtml(storeKey, label){
  return `
    <div class="notes-area">
      <span class="notes-label">${label || "今日の販売メモ"}</span>
      <textarea id="notes-${storeKey}" rows="2" placeholder="天気の様子・特記事項など"></textarea>
      <div class="notes-warning" id="notesWarn-${storeKey}" style="display:none;">⚠️ ${NOTE_LENGTH_GUIDE}文字を超えています（保存はできますが、短くまとめることをおすすめします）</div>
    </div>`;
}

// buildNotesAreaHtml()で描画したメモ欄に、文字数の注意表示を紐付ける。
// renderActualSales等でテーブルを描画した直後に、店舗ごとに1回呼び出す。
function wireNoteLengthWarning(storeKey){
  const ta = document.getElementById(`notes-${storeKey}`);
  const warn = document.getElementById(`notesWarn-${storeKey}`);
  if(!ta || !warn) return;
  const check = () => { warn.style.display = ta.value.length > NOTE_LENGTH_GUIDE ? "" : "none"; };
  ta.addEventListener("input", check);
  check();
}

// ---------- Rozengrachtの「見込み」（炊飯の目安）カード ----------
// index.html・rozen.htmlの両方で、Rozengrachtの実績入力欄の近くに表示する。
// 具材別の個数ではなく、updateStoreSoldDisplay()が書き込む「全具材合計」の
// total-cum-Rozengracht-{si}／total-remain-Rozengracht-{si}（si=時間帯スロットの
// 配列インデックス）を読み、store-settings.jsのcomputeRozenClosingEstimate()に渡す。
// 係数・累計売上のどちらかが無ければ目安を一切表示しない（自動で値を作らない）。

// おにぎりの残数だけから算出した累計売上（店舗で作る商品を含まない）・残数
// （updateStoreSoldDisplayが書き込むDOM）から、指定した店舗・時間（hour）の値を読む。
// 炊飯の目安はおにぎりの数だけで判断するため、累計は炙り味噌等を含まないonigiri-cumを
// 読む（画面に表示している「全具材累計売上」total-cumは炙り味噌等を含む値のため使わない）。
// 該当スロットが無い、またはまだ未入力ならnull。
function readStoreTotalAtHour(storeKey, hour, slots){
  const hourlySlots = slots || HOURLY_SLOTS;
  const si = hourlySlots.indexOf(hour);
  if(si === -1) return { cum: null, remain: null };
  const cumEl = document.getElementById(`onigiri-cum-${storeKey}-${si}`);
  const remainEl = document.getElementById(`total-remain-${storeKey}-${si}`);
  const cum = cumEl && cumEl.textContent !== "" ? Number(cumEl.textContent) : null;
  const remain = remainEl && remainEl.textContent !== "" ? Number(remainEl.textContent) : null;
  return { cum, remain };
}

// 現在時刻・Rozengrachtの今の累計売上/残数（DOM）・店舗設定から「見込み」を計算し、
// #rozenClosingEstimateCard（無ければ何もしない）に反映する。
// index.html/rozen.htmlの両方から、updateStoreSoldDisplay("Rozengracht", fillings)の
// 直後（読み込み直後・入力変更時の両方）に呼ぶ。
function refreshRozenClosingEstimateCard(storeSettings, slots){
  if(!document.getElementById("rozenClosingEstimateCard")) return;
  const settings = getRozenClosingSettings(storeSettings);
  const now = new Date();
  const checkpointHour = latestHourlyCheckpoint(ROZEN_CLOSING_ESTIMATE_HOURS, now);
  const totals = checkpointHour !== null ? readStoreTotalAtHour("Rozengracht", checkpointHour, slots) : { cum: null, remain: null };
  const estimate = computeRozenClosingEstimate(settings, now, now.getDay(), totals.cum, totals.remain);
  renderRozenClosingEstimateCard(estimate);
}

// estimate（computeRozenClosingEstimateの戻り値）からカードのHTMLを組み立てて反映する。
function renderRozenClosingEstimateCard(estimate){
  const el = document.getElementById("rozenClosingEstimateCard");
  if(!el) return;
  if(!estimate || estimate.insufficient){
    el.classList.remove("past-deadline");
    el.innerHTML = `<p class="rozen-estimate-insufficient">まだ見込みを計算できません（実績データがまだ無い、または見込み係数が未設定です。管理画面の店舗設定で入力してください）。</p>`;
    return;
  }

  const pad2 = n => String(n).padStart(2, "0");
  const readyLabel = `${pad2(estimate.readyDate.getHours())}:${pad2(estimate.readyDate.getMinutes())}`;
  const hoursLabel = estimate.hoursUntilClose !== null ? `${estimate.hoursUntilClose.toFixed(1)}時間` : "—";

  el.classList.toggle("past-deadline", estimate.pastDeadline);
  const headline = estimate.pastDeadline
    ? `⚠️ 判断の締め切り（${estimate.deadlineLabel}）を過ぎています。以下は参考値です<br><strong>${estimate.goCount}合炊く目安（参考）</strong>`
    : `<strong>${estimate.deadlineLabel}までに判断：${estimate.goCount}合炊く目安</strong>`;

  el.innerHTML = `
    <p class="rozen-estimate-headline">${headline}</p>
    <ul class="rozen-estimate-detail">
      <li>今の累計売上（${estimate.checkpointHour}時時点）：${estimate.cumNow}個</li>
      <li>残り（在庫）：${estimate.stockNow}個</li>
      <li>最終合計の見込み：${estimate.estimatedFinalTotal}個（累計×係数${estimate.coefficient}）</li>
      <li>見込み（閉店までの売れ行き）：${estimate.remainingDemand}個</li>
      <li>不足見込み：${estimate.shortfall}個（1合${estimate.piecesPerGo}個）</li>
      <li>炊いたお米が並ぶ時刻：${readyLabel}ごろ（閉店${estimate.closingLabel}まで残り${hoursLabel}）</li>
    </ul>`;
}

// ---------- 入力中セルの強調（どこに入力しているか分からなくなる・誤タップを防ぐ） ----------
// buildStoreTable()の入力欄にフォーカスが当たったら、その入力欄自体（hourly-table.cssの
// :focus）に加えて、同じ行（具材＝tr）・同じ列（時間帯＝data-slotが一致するtd）に薄い色を
// 付ける。index.html・uva.html・rozen.htmlのいずれで表を作り直しても効くように、個別の
// テーブルに結線するのではなく、document全体にfocusin/focusoutを1回だけ委任で結線する。
const HOURLY_FOCUSABLE_SELECTOR =
  ".hourly-input, .given-input, .received-input, .made-input, .moved-input, .moved-uva-input, .moved-rozen-input, .store-made-input";

(function wireHourlyCellHighlight(){
  let activeCell = null;
  let activeRow = null;
  let activeCols = [];

  function clearHighlight(){
    if(activeCell) activeCell.classList.remove("hourly-active-cell");
    if(activeRow) activeRow.classList.remove("hourly-row-highlight");
    activeCols.forEach(td => td.classList.remove("hourly-col-highlight"));
    activeCell = null; activeRow = null; activeCols = [];
  }

  document.addEventListener("focusin", e => {
    const el = e.target;
    if(!el.matches || !el.matches(HOURLY_FOCUSABLE_SELECTOR)) return;
    clearHighlight();
    activeCell = el.closest("td");
    if(activeCell) activeCell.classList.add("hourly-active-cell");
    activeRow = el.closest("tr");
    if(activeRow) activeRow.classList.add("hourly-row-highlight");
    const slot = el.dataset.slot;
    if(slot !== undefined){
      const table = el.closest("table.hourly-table");
      if(table){
        activeCols = Array.from(table.querySelectorAll(`td[data-slot="${slot}"]`));
        activeCols.forEach(td => td.classList.add("hourly-col-highlight"));
      }
    }
  });

  document.addEventListener("focusout", e => {
    if(e.target.matches && e.target.matches(HOURLY_FOCUSABLE_SELECTOR)) clearHighlight();
  });
})();

// 作った数と各時間帯の残り・あげた数・受け取った数から、時間帯ごとの「売れた数」と
// 「累計個数」を算出する、クライアント側で唯一の共通関数。
// index.html・uva.html・rozen.html（hourly-actuals.js）・analytics.htmlのすべてが
// この関数を使うため、同じ日・同じ店舗なら必ず同じ結果になる
// （Code.gsは別ランタイム（Apps Script）のため、このファイルを共有できず、
// ロジックを同じに保った別実装（Code.gsのcalcHourlySoldAndCumulative）を持つ。
// そちらは空欄をnullではなく""で表す以外は同じ計算をする）。
//
// 残り(remains[i])が未入力（""・null・undefined）の時間帯は「未入力」として扱い、
// その時間帯の売れた数(sold[i])はnullになる（0にしない。累計個数(cumulative[i])も同様）。
// 未入力の時間帯をはさんだ場合、その間に入力されたあげた数・受け取った数は積算しておき、
// 次に残りが入力された時間帯の売れた数の計算にまとめて反映する
// （直前に入力された残り、どこにも入力が無ければ作った数との差で計算する）。
// 累計個数は、常に「作った数＋そこまでの受け取った数の合計－残り－そこまでのあげた数の合計」
// で算出する（未入力の時間帯をはさんでも、売れた数（null以外）の合計と必ず一致する）。
// 計算結果が数値として読み取れない（Number.isFinite()がfalseになる）場合もnullを返す
// （セルの書式不具合でDate型のまま来てしまった値などをそのまま計算に混入させないための
// 二重の防御。本来はCode.gs側（getHourlySheetRows）で読み込み時に数値へ復元済みのはず）。
// 「作った数」は、その日に入力画面が時間帯別実績シートへ実際に記録した値（recordedTotal。
// 時間帯別実績シートの「作った数」列そのもの）を優先する。recordedTotalが無い（空欄）・0の
// 場合だけ、確定プラン（無い日は作業中プラン）から表示している数（fallbackMade）を使う
// （保存時に作った数の列へ誤って0が書き込まれてしまうことがあるため、0は「記録なし」として
// 扱う。analytics.htmlが過去の日を集計する際に使う。index.html等は当日の表示に確定プラン
// の数をそのまま使い続けるため、この関数は呼ばない）。
function resolveMadeForHourlyCalc(recordedTotal, fallbackMade){
  const recorded = Number(recordedTotal);
  if(Number.isFinite(recorded) && recorded > 0) return recorded;
  return fallbackMade;
}

function calcHourlySoldAndCumulative(made, remains, givens, receiveds){
  const sold = [];
  const cumulative = [];
  let lastKnownRemain = made; // 直前に入力された残り（まだ無ければ作った数）
  let pendingGiven = 0;    // 未入力の時間帯をはさんだ分のあげた数（次に残りが入力された時間帯の計算に含める）
  let pendingReceived = 0; // 同、受け取った数
  let givenSum = 0;    // 累計個数の算出用：あげた数の累計（全時間帯を通して）
  let receivedSum = 0; // 累計個数の算出用：受け取った数の累計（全時間帯を通して）
  for(let i = 0; i < remains.length; i++){
    const curr = remains[i];
    const hasCurr = curr !== "" && curr !== null && curr !== undefined;
    const given = Number(givens[i] || 0);
    const received = Number((receiveds && receiveds[i]) || 0);
    givenSum += given;
    receivedSum += received;
    const hasMade = made !== "" && made !== null && made !== undefined;
    const cumValue = (hasCurr && hasMade) ? (Number(made) + receivedSum - Number(curr) - givenSum) : NaN;
    cumulative.push(Number.isFinite(cumValue) ? cumValue : null);
    if(!hasCurr){
      sold.push(null);
      pendingGiven += given;
      pendingReceived += received;
      continue;
    }
    const hasLastKnown = lastKnownRemain !== "" && lastKnownRemain !== null && lastKnownRemain !== undefined;
    const g = pendingGiven + given;
    const r = pendingReceived + received;
    const soldValue = hasLastKnown ? (Number(lastKnownRemain) + r - Number(curr) - g) : NaN;
    sold.push(Number.isFinite(soldValue) ? soldValue : null);
    lastKnownRemain = curr;
    pendingGiven = 0;
    pendingReceived = 0;
  }
  return { sold, cumulative };
}

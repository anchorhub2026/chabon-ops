// 「確定プラン」シートの共通パース処理。admin.html・index.html・cooking.htmlで共通利用する
// （同じ確定プランの読み取りロジックをページごとに別々に書かない）。
//
// 確定プランシートの列（0始まり）：
//   0:日付 1:曜日 2:Zuid確定数 3:UvA確定数 4:チセ分 5:ニギニギ隊内訳 6:本部製造数 7:本部内訳
//   8:確定日時 9:Zuid内訳 10:UvA内訳 11:チセ内訳 12:修正日時 13:Rozen確定数 14:Rozen内訳
//   15:ニギニギ隊内訳（店舗別） 16:チセ優先担当 17:公開状態 18:公開日時
// 9〜11（具材別の内訳）は後から追加した列のため、古い確定行には無い場合がある
// （hasDetailBreakdownで判定する）。
// 12（修正日時）は、確定後にadmin.htmlの「この日を修正する」で内容を上書き公開した場合のみ
// 書き込まれる（初回確定時は空のまま）。空ならその日はまだ一度も修正されていない。
// 13〜14（Rozengracht店オープンに伴い追加）も同様に後から追加した列のため、それより前に
// 確定された行には無い。その場合はrozen=0・rozenBreakdown={}として扱う（過去の表示・
// 月次支払いの集計はこの2列を一切参照しないため、古い行の見え方は変わらない）。
// 16（チセ優先担当）も同様に後から追加した列のため、古い確定行には無い場合があり、
// その場合は「自動」として扱う。
// 17〜18（公開状態・公開日時）は、確定（ニギニギ隊への内部確定）とシフト表
// （production.html）への公開を日ごとに分けられるようにするために追加した列。
// 古い確定行（これらの列が無い）は、従来どおり確定＝即公開だったため「公開」として扱う。
// 19（割り振らない対象メンバー）・20（今月のおにぎり）も後から追加した列。古い確定行は
// 対象メンバー無し・「あり」として扱う。
// admin.html・cooking.html・index.html・月次支払いは公開状態を問わず「確定済みなら使う」
// ため、publishStateを参照しない（production.htmlだけが「公開」の日に絞り込む）。

// "ツナマヨ×14 テリヤキチキン×25" 形式の文字列を {具材名: 個数} にパースする。
// 内訳に無い具材は含めない（0埋めはしない。呼び出し側で `|| 0` で参照すること）。
function parseFillingBreakdownString(str){
  const result = {};
  if(!str) return result;
  String(str).trim().split(/\s+/).filter(Boolean).forEach(part => {
    const [filling, qtyStr] = part.split("×");
    if(filling) result[filling] = parseInt(qtyStr, 10) || 0;
  });
  return result;
}

// "名前:具材×個数 具材×個数；名前:..." 形式の文字列を {名前: {具材名: 個数}} にパースする
function parseNingiBreakdownToMemberFillingQty(str){
  const result = {};
  if(!str) return result;
  String(str).split("；").filter(Boolean).forEach(part => {
    const idx = part.indexOf(":");
    if(idx === -1) return;
    const name = part.slice(0, idx).trim();
    if(!name) return;
    result[name] = parseFillingBreakdownString(part.slice(idx + 1));
  });
  return result;
}

// "店舗名 具材×個数 具材×個数｜店舗名2 具材×個数" 形式を {店舗名: {具材名: 個数}} にパースする
function parseStoreFillingBreakdownString(str){
  const result = {};
  if(!str) return result;
  String(str).split("｜").filter(Boolean).forEach(part => {
    const spaceIdx = part.indexOf(" ");
    if(spaceIdx === -1) return;
    const store = part.slice(0, spaceIdx).trim();
    if(!store) return;
    result[store] = parseFillingBreakdownString(part.slice(spaceIdx + 1));
  });
  return result;
}

// "名前:店舗名 具材×個数｜店舗名2 具材×個数；名前:..." 形式の文字列（ニギニギ隊内訳（店舗別）列）を
// {名前: {店舗名: {具材名: 個数}}} にパースする。生産割り振りで「どの店舗の分を誰が担当したか」を
// admin.html・production.htmlで表示するために使う（月次支払い等の集計には使わない）。
function parseNingiBreakdownByStoreToMemberStoreFillingQty(str){
  const result = {};
  if(!str) return result;
  String(str).split("；").filter(Boolean).forEach(part => {
    const idx = part.indexOf(":");
    if(idx === -1) return;
    const name = part.slice(0, idx).trim();
    if(!name) return;
    result[name] = parseStoreFillingBreakdownString(part.slice(idx + 1));
  });
  return result;
}

// 「確定プラン」シートのgvizレスポンスを "M/D" -> 確定内容 のマップにパースする。
// 確定済みかどうか・確定内容は、この結果（スプレッドシートの内容）を正とする。
function parseConfirmedPlansSheet(json){
  const result = {};
  if(!json || !json.table || !json.table.rows) return result;
  json.table.rows.forEach(r => {
    const c = r.c;
    if(!c || !c[0]) return;
    const key = String((c[0] && (c[0].f || c[0].v)) || "").trim();
    if(!key) return;
    const memberFillingQty = parseNingiBreakdownToMemberFillingQty(c[5] ? c[5].v : "");
    const memberStoreFillingQty = parseNingiBreakdownByStoreToMemberStoreFillingQty(c[15] ? c[15].v : "");
    const zuidBreakdown = parseFillingBreakdownString(c[9] ? c[9].v : "");
    const uvaBreakdown = parseFillingBreakdownString(c[10] ? c[10].v : "");
    const chiseBreakdown = parseFillingBreakdownString(c[11] ? c[11].v : "");
    const rozenBreakdown = parseFillingBreakdownString(c[14] ? c[14].v : "");
    result[key] = {
      zuid: c[2] && c[2].v !== null && c[2].v !== "" ? Number(c[2].v) : 0,
      uva: c[3] && c[3].v !== null && c[3].v !== "" ? Number(c[3].v) : 0,
      chise: c[4] && c[4].v !== null && c[4].v !== "" ? Number(c[4].v) : 0,
      rozen: c[13] && c[13].v !== null && c[13].v !== "" ? Number(c[13].v) : 0,
      memberNames: Object.keys(memberFillingQty),
      memberFillingQty,
      // ニギニギ隊内訳（店舗別）（16列目）は後から追加した列のため、古い確定行には無い場合がある
      // （その場合は空オブジェクト＝店舗別内訳データなしとして扱う）
      memberStoreFillingQty,
      hqQty: c[6] && c[6].v !== null && c[6].v !== "" ? Number(c[6].v) : 0,
      hqBreakdown: parseFillingBreakdownString(c[7] ? c[7].v : ""),
      confirmedAtLabel: c[8] ? String(c[8].f || c[8].v || "") : "",
      // 確定日時の生値（gvizの"Date(y,m,d,h,mi,s)"形式等）。保存直前の楽観的ロック確認用。
      confirmedAtRaw: c[8] && c[8].v !== null && c[8].v !== undefined ? String(c[8].v) : "",
      zuidBreakdown, uvaBreakdown, chiseBreakdown, rozenBreakdown,
      // Zuid/UvA/チセ/Rozen内訳列は後から追加した列のため、古い確定行には無い場合がある。
      // その場合は具材別の数字を確定プランから取れないため、呼び出し側は
      // 作業中プラン等へのフォールバックを判断する。
      // 4列（Zuid・UvA・チセ・Rozen）のいずれかに内容があれば内訳ありと判定する
      // （Rozen内訳(c14)が抜けていると、Zuid/UvA/チセが全て0でRozenだけに生産がある日
      // ＝例えば週末のRozengracht単独営業日で、内訳があるにもfalse判定になってしまい、
      // 作業中プランへの誤フォールバックで数量が0に見える不具合になっていた）
      hasDetailBreakdown: !!(c[9] && c[9].v) || !!(c[10] && c[10].v) || !!(c[11] && c[11].v) || !!(c[14] && c[14].v),
      // 確定後に「この日を修正する」で内容を公開した場合のみ入る（未修正なら空文字）
      revisedAtLabel: c[12] ? String(c[12].f || c[12].v || "") : "",
      // チセ優先担当（17列目）は後から追加した列のため、古い確定行には無い場合がある
      // （その場合は「自動」として扱う）
      chisePriorityAssignee: (c[16] && c[16].v) ? String(c[16].v) : "自動",
      // 公開状態（18列目）は後から追加した列のため、古い確定行には無い場合がある
      // （その場合は、従来どおり確定＝即公開だったとみなし「公開」として扱う）
      publishState: (c[17] && c[17].v) ? String(c[17].v) : "公開",
      publishedAtLabel: c[18] ? String(c[18].f || c[18].v || "") : "",
      // 公開日時の生値（gvizの"Date(y,m,d,h,mi,s)"形式等）。公開・公開取り消し時の
      // 楽観的ロックには確定日時（confirmedAtRaw）を使うため、こちらは表示用のみ。
      // 割り振らない対象メンバー（20列目）は後から追加した列のため、古い確定行には無い場合がある
      // （その場合は対象メンバー無しとして扱う）
      noAllocateMembers: (() => { try{ return JSON.parse((c[19] && c[19].v) || "[]"); }catch(e){ return []; } })(),
      // 今月のおにぎり（21列目）は確定時点で実際に適用された「あり/なし」のスナップショット。
      // 後から追加した列のため、古い確定行には無い場合があり、その場合は「あり」として扱う
      monthlyOnigiriActive: (c[20] && c[20].v) ? String(c[20].v) : "あり",
    };
  });
  return result;
}

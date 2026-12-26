const $=id=>document.getElementById(id);
const finish={zero:'あがり',27:'ドパミネーション',resign:'降参',disconnect:'切断'};
const dateFormat=new Intl.DateTimeFormat('ja-JP',{
  year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false
});

export function makeAccountMenu({dialog,request,rankDialog,me,esc,toast}) {
  function ranking(page=1) {
    return request('ranking?page='+page,undefined,({items,total,pages,page:shown,myRank,myPage})=>{
      const buttons=[['戻る',rankDialog]];
      if(shown>1) buttons.push(['前へ',()=>ranking(shown-1)]);
      if(shown<pages) buttons.push(['次へ',()=>ranking(shown+1)]);
      const rows=items.map(item=>{
        const marker=item.cpu?'<span class="rank-cpu">CPU</span>':item.self?'<span class="rank-you">自分</span>':'';
        return '<tr class="ranking-row'+(item.self?' is-me':'')+(item.place===1?' leader':'')+'"><td>'+item.place+'位</td>'+
          '<th scope="row">'+marker+esc(item.name)+'</th><td>'+item.rating+'</td>'+
          '<td>'+item.wins+'勝 '+item.losses+'敗</td></tr>';
      }).join('');
      const own=myRank?'<b>あなたは '+myRank+'位</b>':'1局終えると順位がつきます';
      const jump=myPage&&myPage!==shown?'<button id="my-rank">自分の順位へ</button>':'';
      dialog('ranking','レートランキング',
        '<div class="rank-summary">'+own+jump+'</div>'+
        '<table class="rank-table"><thead><tr><th>順位</th><th>プレイヤー</th><th>レート</th><th>勝敗</th></tr></thead>'+
        '<tbody>'+rows+'</tbody></table><div class="rank-meta"><small>プレイヤー '+(total-4)+'人・CPU 4種</small>'+
        '<small>'+shown+' / '+pages+'ページ</small></div>',buttons);
      if(jump) $('my-rank').onclick=()=>ranking(myPage);
    });
  }

  function records(page=1) {
    return request('history?page='+page,undefined,({items,total,pages})=>{
      const buttons=[['戻る',rankDialog]];
      if(page>1) buttons.push(['前の10件',()=>records(page-1)]);
      if(page<pages) buttons.push(['次の10件',()=>records(page+1)]);
      const rows=items.map(item=>{
        const delta=Math.round(item.after)-Math.round(item.before);
        const opponent=(item.cpu?'CPU・':'')+esc(item.opponent);
        return '<article class="match-row"><small>'+dateFormat.format(new Date(item.date))+'　'+(item.first?'先手':'後手')+'</small>'+
          '<div><b class="'+(item.won?'plus':'minus')+'">'+(item.won?'勝':'負')+'</b><span>'+opponent+
          ' <small>R '+Math.round(item.opponentBefore)+'</small></span></div><div><small>'+finish[item.reason]+
          '</small><span>R '+Math.round(item.before)+' → '+Math.round(item.after)+' <b class="'+(delta>0?'plus':'minus')+'">('+(delta>0?'+':'')+delta+')</b></span></div></article>';
      }).join('');
      dialog('records','対戦履歴',total?'<small>レート戦 '+total+'局　'+page+' / '+pages+'ページ</small>'+rows:'レート戦が終わると、ここに結果が残ります。',buttons);
    });
  }

  function issue() {
    return request('code',{},({code})=>{
      me().hasCode=true;
      dialog('issued','引き継ぎコードを発行しました',`
        <p>表示はこの一度だけです。別の場所に保存してください。</p>
        <div class="code-output"><code id="secret"></code><button id="copy-code">コピー</button></div>
        <p id="copy-status" role="status"></p>
        <p><strong>ほかの人に見せないでください。</strong> コードを知っている人はあなたのアカウントを使えます。</p>
        <p><small>別の端末で「レート戦」→「引き継ぎコード」→「コードを入力」で復帰できます。再発行するまで何度でも使えます。</small></p>`,[['控えました',rankDialog,'primary']]);
      $('secret').textContent=code;
      $('copy-code').onclick=async()=>{
        const status=$('copy-status'),out=$('secret');
        try {
          await navigator.clipboard.writeText(code);
          status.textContent='コピーしました。端末の外にも保存しておきましょう。';
        } catch {
          window.getSelection().selectAllChildren(out);
          status.textContent='コードを選択しました。手動でコピーしてください。';
        }
      };
    });
  }

  function transfer() {
    const {name,hasCode,rating}=me();
    dialog('transfer','引き継ぎコード',`
      <p><strong>${esc(name||'ゲスト')}</strong>　R ${rating}</p>
      <p>名前・レート・戦績・対戦履歴を別の端末で使えます。ブラウザのデータを消す前にコードを保存してください。</p>
      <button id="issue" class="choice"><b>${hasCode?'コードを再発行':'コードを発行'}</b>
        <small>${hasCode?'発行済みです。再発行すると以前のコードは無効になります。':'今のアカウントを引き継ぐためのコードを作ります。'}</small></button>
      <button id="input-code" class="choice"><b>コードを入力</b>
        <small>発行済みのコードからアカウントを復元します。</small></button>
      <p><small>元の端末も引き続き使えます。同じアカウントで同時に対戦できるのは1局です。</small></p>`,[['戻る',rankDialog]]);
    $('issue').onclick=()=>hasCode?
      dialog('reissue','コードを再発行しますか？','これまでのコードは使えなくなります。すでにログインした端末はそのまま使えます。',
        [['戻る',transfer],['再発行する',issue,'primary']]):issue();
    $('input-code').onclick=enter;
  }

  function enter() {
    const {name,wins,losses,hasCode,rating}=me();
    const existing=Boolean(name||wins||losses||hasCode);
    dialog('enter','コードを入力',`
      <label>引き継ぎコード<input id="restore-code" type="password" autocomplete="off" autocapitalize="characters" maxlength="90" spellcheck="false"></label>
      <small>ハイフンや空白は省略できます。英字は小文字でも入力できます。</small>
      ${existing?'<p>現在は <strong>'+esc(name||'ゲスト')+'</strong>（R '+rating+'）を使用中です。</p>'+
        '<p class="alert">'+(hasCode?'元の成績に戻るには現在のコードが必要です。':'現在のアカウントのコードは未発行です。切り替えると、元の成績に戻れないことがあります。')+'</p>'+
        '<label class="confirm"><input id="confirm-switch" type="checkbox">成績を合算せず、この端末のアカウントを切り替えます</label>':''}
      <div id="check-message" role="alert" class="alert"></div>
    `,[['戻る',transfer],['復元する',restore,'primary']]);
    async function restore() {
      const code=$('restore-code').value.trim();
      if(!code) { $('check-message').textContent='コードを入力してください。'; return; }
      if(existing&&!$('confirm-switch').checked) {
        $('check-message').textContent='切り替えの確認にチェックを入れてください。';return;
      }
      $('check-message').textContent='';
      if(await request('restore',{code,confirm:existing})) {
        if($('modal').open && $('restore-code')) rankDialog();
        toast('アカウントを復元しました。');
      }
    }
  }
  return {transfer,records,ranking};
}

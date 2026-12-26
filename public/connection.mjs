// The standalone practice build does not call the API. Direct players retain
// their original HttpOnly cookie, independent of the Pages partition.
export function gameConnection(server) {
  const base=new URL('api/',server||location.href);
  const remote=Boolean(server);
  const key='dopa.tab.'+base.origin;
  const isToken=value=>typeof value==='string' && /^[\w-]{43}$/.test(value);
  let temporary, saved=false, verified=false, opening;
  if(remote) {
    try {
      const token=sessionStorage.getItem(key);
      if(isToken(token)) { temporary=token; saved=true; }
    } catch {}
  }

  async function send(path,body,session) {
    const headers={};
    if(body) headers['Content-Type']='application/json';
    if(session) headers['X-Dopa-Session']=session;
    const res=await fetch(new URL(path,base),{
      method:body?'POST':'GET',cache:'no-store',redirect:'error',headers,
      keepalive:path==='presence' && body?.open===false,
      credentials:!remote?'same-origin':session?'omit':'include',
      body:body?JSON.stringify(body):undefined,signal:AbortSignal.timeout(6500)
    });
    if(remote && res.ok) {
      const reply=res.headers.get('X-Dopa-Session');
      if(session && isToken(reply)) {
        temporary=reply;
        saved=false;
        try { sessionStorage.setItem(key,reply); saved=true; } catch {}
      }
      if(session==='new'&&!temporary) throw new Error('接続情報を取得できませんでした。');
      if(reply==='ready'||temporary) verified=true;
    }
    return res;
  }

  async function connect() {
    // Confirm a new cookie with a read before permitting any action. If the
    // browser rejects it, use only a session for this tab, never the URL.
    let res=await send('state',undefined,temporary);
    if(res.ok&&!verified) {
      await res.text();
      res=await send('state');
      if(res.ok&&!verified) {
        await res.text();
        res=await send('state',undefined,'new');
      }
    }
    return res;
  }
  async function request(path,body) {
    if(!remote||verified) return send(path,body,temporary);
    if(path!=='state'||body) throw new Error('対戦サーバーに接続中です。');
    // A quick switch from practice to rated play must not open two sessions.
    opening ??= connect().finally(()=>{ opening=null; });
    return (await opening).clone();
  }
  return {request,notice:()=>!temporary?'':saved?
    'このブラウザではタブを閉じる前に引き継ぎコードを控えてください。':
    'このブラウザではページを離れる前に引き継ぎコードを控えてください。'};
}

// The cover and practice board read the count only. A lease belongs to one
// open rated view, so closing a tab won't sign out another tab of the player.
export function createLobby(connection, server) {
  const $=id=>document.getElementById(id);
  const tab=Array.from(crypto.getRandomValues(new Uint32Array(4)),n=>n.toString(16).padStart(8,'0')).join('');
  let active=false, serial=0, timer, current=null;
  const url=new URL('api/online',server||location.href);
  function display(count=current) {
    current=Number.isSafeInteger(count)?count:null;
    for(const id of ['online-count','lobby-count']) {
      const label=$(id);
      if(label) label.textContent=current??'–';
    }
    if($('queue-note')) $('queue-note').textContent=current===1 ?
      '今は待ち時間なしでCPUと対戦できます。' :
      '相手を最大10秒待ち、見つからなければCPU戦になります。';
  }
  async function refresh(leave=false,stop=false) {
    const task=++serial;
    clearTimeout(timer);
    try {
      const res=active||leave ? await connection.request('presence',{tab,open:active}) :
        await fetch(url,{cache:'no-store',credentials:'omit',signal:AbortSignal.timeout(6000)});
      if(!res.ok) throw new Error('presence');
      const json=await res.json();
      if(task===serial) display(json.online);
    } catch {
      if(task===serial) display(null);
    } finally {
      if(task===serial&&!stop) timer=setTimeout(()=>refresh(),active?4000:10000);
    }
  }
  function toggle(open) {
    if(active===open) return;
    active=open;
    return refresh(!open);
  }
  window.addEventListener('pagehide',()=>{
    const leave=active;
    active=false;
    clearTimeout(timer);
    if(leave) {
      refresh(true,true);
      active=true; // restored by the back/forward cache
    } else ++serial;
  });
  window.addEventListener('pageshow',event=>{ if(event.persisted) refresh(); });
  timer=setTimeout(()=>refresh(),10000);
  return {tab,display,toggle,refresh};
}

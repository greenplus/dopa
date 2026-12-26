// Run two real clients against a private server. Fast-forward only the quiet
// part of each turn, then observe the actual Web Audio calls on both sides.
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { tmpdir } = require('node:os');

(async()=>{
  const { createDopaServer } = await import('../server.mjs');
  const browser = await chromium.launch({headless:true, executablePath:process.env.CHROME_PATH ||
    (process.platform==='win32'?'C:/Program Files/Google/Chrome/Application/chrome.exe':undefined)});
  const dataDir = fs.mkdtempSync(path.join(tmpdir(),'dopa-clock-'));
  let skip = 0;
  const server = createDopaServer({dataDir,now:()=>Date.now()+skip,rng:()=>0});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const url = 'http://127.0.0.1:'+server.address().port+'/';
  const errors = [];
  async function client() {
    const p = await browser.newPage({viewport:{width:1024,height:640}});
    p.setDefaultTimeout(9500);
    p.on('pageerror',e=>errors.push(String(e)));
    await p.addInitScript(()=>{
      window.beeps=[];
      const create = AudioContext.prototype.createOscillator;
      AudioContext.prototype.createOscillator = function() {
        const osc = create.call(this);
        const set = osc.frequency.setValueAtTime.bind(osc.frequency);
        osc.frequency.setValueAtTime = (hz,t)=>{
          if(hz===900 || hz===1250) window.beeps.push([hz,document.getElementById('timer').textContent]);
          return set(hz,t);
        };
        return osc;
      };
    });
    await p.goto(url);
    await p.waitForSelector('#rate:not(:empty)');
    assert.ok(await p.isHidden('#time-gauge'));
    assert.equal(await p.getAttribute('#sound','aria-pressed'),'false');
    await p.click('#sound');
    await p.click('#rank');
    await p.waitForSelector('#name');
    return p;
  }
  const beeps = p=>p.evaluate(()=>window.beeps);
  const turn = (p,other)=>p.waitForSelector('#time-gauge'+(other?'.theirs':':not(.theirs)')+':not(.urgent)');
  const join = p=>p.getByRole('button',{name:'対戦相手を探す'}).click();
  try {
    const [a,b] = await Promise.all([client(),client()]);
    await join(a);
    await a.waitForSelector('#seconds');
    await join(b);
    await Promise.all([turn(a,false),turn(b,true)]);
    assert.equal(await a.textContent('#timer'),'15秒');
    skip+=9100;
    await a.waitForSelector('#time-gauge.urgent[aria-valuenow="5"]');
    const fraction=await a.$eval('#time-gauge',el=>Number(el.style.getPropertyValue('--remaining')));
    assert.ok(fraction<=1/3 && fraction>4/15);
    await a.click('#draw'); // no extra warning or reset on draw
    await a.waitForFunction(()=>window.beeps.length===5);
    assert.deepEqual(await beeps(a),[[900,'5秒'],[900,'4秒'],[900,'3秒'],[900,'2秒'],[1250,'1秒']]);
    assert.deepEqual(await beeps(b),[]);
    await Promise.all([turn(a,true),turn(b,false)]);
    assert.equal(await b.textContent('#timer'),'15秒');
    await b.click('#sound');
    skip+=10400;
    await b.waitForSelector('#time-gauge.urgent');
    await b.waitForSelector('#time-gauge[aria-valuenow="1"]');
    assert.deepEqual(await beeps(b),[]);
    assert.equal((await beeps(a)).length,5);
    assert.deepEqual(errors,[]);
    console.log('Clock OK: gauge, own 5→1, draw, expiry, opponent silence, mute.');
  } finally {
    await browser.close();
    await new Promise(resolve=>server.close(resolve));
    fs.rmSync(dataDir,{recursive:true,force:true});
  }
})().catch(e=>{console.error(e);process.exitCode=1;});

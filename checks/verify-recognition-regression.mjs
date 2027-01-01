// Run against a local static production build: SHIPSITE_URL=http://127.0.0.1:3136 node checks/verify-recognition-regression.mjs
// The fixtures are original, engraved exercises, not catalog music.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const base = (process.env.SHIPSITE_URL ?? 'http://127.0.0.1:3136').replace(/\/$/, '');
assert.match(base, /^http:\/\/(127\.0\.0\.1|localhost):\d+$/);
const browser = await chromium.launch(process.env.CHROMIUM_PATH ? {executablePath: process.env.CHROMIUM_PATH} : {});
const treble = [67,64,71,77,69,74,65,72].map((pitch,t)=>[pitch,t]);
const bass = [48,52,43,47].map((pitch,t)=>[pitch,t*2]);
const extended = {
  'advanced.pdf': {bars:4, notes:[[66,0,.5],[69,.5,.5],[72,1,1],[74,3,1],[67,4,1],[71,5,1],[76,5,1],[65,6,2],[69,8,2],[74,10,1],[72,11,1],[64,12,1],[65,13,1],[67,14,1],[71,15,1]]},
  'heldout.pdf': {bars:2, notes:[[72,0,1],[69,1,.5],[67,1.5,.5],[64,3,1],[67,4,1],[71,4,1],[74,5,1],[69,6,2]]},
  'sixteenths.pdf': {bars:2, notes:[[64,0,.25],[67,.25,.25],[65,.5,.25],[69,.75,.25],[74,1,1],[72,2,2],[67,4,1],[65,5,1],[74,6,1],[76,7,1]]},
  'triple.pdf': {bars:2, notes:[[67,0,2],[71,2,1],[72,3,1],[76,4,1],[69,5,1]]},
};
extended['two-pages.pdf'] = {bars:6, notes:[...extended['advanced.pdf'].notes,...extended['heldout.pdf'].notes.map(([p,t,d])=>[p,t+16,d])]};
function readMidi(data) {
  assert.equal(data.toString('ascii',0,4), 'MThd');
  assert.equal(data.readUInt32BE(4), 6);
  const tpb = data.readUInt16BE(12);
  const notes = [[],[]];
  const active=new Map();
  let i=14;
  const vlq = () => {
    let n=0;
    for(let j=0;j<4;j++){const p=data[i++];n=n*128+(p&127);if(!(p&128))return n;}
    throw Error('Invalid MIDI variable length integer');
  };
  while(i<data.length){
    assert.equal(data.toString('ascii',i,i+4),'MTrk');
    const end=i+8+data.readUInt32BE(i+4);i+=8;
    let tick=0;
    while(i<end){
      tick+=vlq();
      const status=data[i++];
      if(status===255){i++;const len=vlq();i+=len;}
      else if((status&240)===192){i++;}
      else if((status&240)===128 || (status&240)===144){
        const pitch=data[i++], velocity=data[i++];
        const hand=status&15, key=hand*128+pitch;
        if((status&240)===144 && velocity){
          const note=[pitch,tick/tpb,0];
          notes[hand].push(note);
          active.set(key,{note,tick});
        }else{
          const start=active.get(key);
          assert.ok(start,'Note-off without note-on');
          start.note[2]=(tick-start.tick)/tpb;
          active.delete(key);
        }
      }else throw Error('Unexpected MIDI status: '+status);
    }
    assert.equal(i,end);
  }
  assert.equal(active.size,0);
  return notes.map(hand=>hand.sort((a,b)=>a[1]-b[1]||a[0]-b[0]));
}
try {
  for(const file of ['single.pdf','piano.png','piano.pdf','piano-tilted.jpg',...Object.keys(extended)]){
    const p=await browser.newPage({acceptDownloads:true});
    const errors=[];
    p.on('pageerror',(e)=>errors.push(e.message));
    await p.route('**/*',(r)=>new URL(r.request().url()).origin===base?r.continue():r.abort());
    await p.goto(base+'/',{waitUntil:'domcontentloaded'});
    await p.locator('input[data-tool-input="score"]').setInputFiles(fileURLToPath(new URL('./fixtures/'+file,import.meta.url)));
    await p.locator('[data-jtbd-action="convert"]').click();
    await p.locator('#converter[data-state=success],#converter[data-state=error]').waitFor({timeout:45000});
    const expectedBass=file.startsWith('piano')?bass:[];
    const expectedTreble=extended[file]?.notes??treble;
    const expectedBars=extended[file]?.bars??2;
    assert.equal(await p.locator('#converter').getAttribute('data-state'),'success',await p.locator('.smtm-error-box p').allTextContents());
    assert.match(await p.locator('.smtm-summary').innerText(),new RegExp('^'+(expectedTreble.length+expectedBass.length)+' notes, '+expectedBars+' measures'));
    if(file==='advanced.pdf'){
      const play=p.locator('.smtm-play');
      const label=await play.getAttribute('aria-label');
      await play.click();
      await p.waitForFunction((original)=>document.querySelector('.smtm-play')?.getAttribute('aria-label')!==original,label);
      await play.click();
    }
    const download=p.waitForEvent('download');
    await p.locator('[data-shipsite-export="midi"]').click();
    const d=await download;
    assert.equal(d.suggestedFilename(),file.replace(/\.[^.]+$/,'.mid'));
    const actual=readMidi(readFileSync(await d.path()));
    assert.deepEqual(actual.map(hand=>hand.map(n=>n.slice(0,2))),[expectedTreble.map(n=>n.slice(0,2)),expectedBass]);
    if(extended[file])for(const [i,n] of expectedTreble.entries()){
      // MIDI note-off includes intentional 92% gate for detached playback.
      assert.ok(Math.abs(actual[0][i][2]-n[2]*.92)<.003,'Wrong duration for note '+i);
    }
    if(file==='triple.pdf'){
      const xmlDownload=p.waitForEvent('download');
      await p.locator('[data-shipsite-export="musicxml"]').click();
      const xml=readFileSync(await (await xmlDownload).path(),'utf8');
      assert.match(xml,/<time><beats>3<\/beats><beat-type>4<\/beat-type><\/time>/);
    }
    assert.deepEqual(errors,[]);
    console.log('PASS '+file+': correct note count, pitch, onsets and MIDI download');
    await p.close();
  }
} finally { await browser.close(); }

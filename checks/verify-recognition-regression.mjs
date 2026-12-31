// Run against a local static production build: SHIPSITE_URL=http://127.0.0.1:3136 node checks/verify-recognition-regression.mjs
// The fixtures are original, engraved two-measure exercises, not catalog music.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const base = (process.env.SHIPSITE_URL ?? 'http://127.0.0.1:3136').replace(/\/$/, '');
assert.match(base, /^http:\/\/(127\.0\.0\.1|localhost):\d+$/);
const browser = await chromium.launch(process.env.CHROMIUM_PATH ? {executablePath: process.env.CHROMIUM_PATH} : {});
const treble = [67,64,71,77,69,74,65,72].map((pitch,t)=>[pitch,t]);
const bass = [48,52,43,47].map((pitch,t)=>[pitch,t*2]);

function readMidi(data) {
  assert.equal(data.toString('ascii',0,4), 'MThd');
  assert.equal(data.readUInt32BE(4), 6);
  const tpb = data.readUInt16BE(12);
  const notes = [[],[]];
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
        if((status&240)===144 && velocity)notes[status&15].push([pitch,tick/tpb]);
      }else throw Error('Unexpected MIDI status: '+status);
    }
    assert.equal(i,end);
  }
  return notes;
}
try {
  for(const file of ['single.pdf','piano.png','piano.pdf','piano-tilted.jpg']){
    const p=await browser.newPage({acceptDownloads:true});
    const errors=[];
    p.on('pageerror',(e)=>errors.push(e.message));
    await p.route('**/*',(r)=>new URL(r.request().url()).origin===base?r.continue():r.abort());
    await p.goto(base+'/',{waitUntil:'domcontentloaded'});
    await p.locator('input[data-tool-input="score"]').setInputFiles(fileURLToPath(new URL('./fixtures/'+file,import.meta.url)));
    await p.locator('[data-jtbd-action="convert"]').click();
    await p.locator('#converter[data-state=success],#converter[data-state=error]').waitFor({timeout:45000});
    const expectedBass=file.startsWith('piano')?bass:[];
    assert.equal(await p.locator('#converter').getAttribute('data-state'),'success',await p.locator('.smtm-error-box p').allTextContents());
    assert.match(await p.locator('.smtm-summary').innerText(),new RegExp('^'+(treble.length+expectedBass.length)+' notes, 2 measures'));
    const download=p.waitForEvent('download');
    await p.locator('[data-shipsite-export="midi"]').click();
    const d=await download;
    assert.equal(d.suggestedFilename(),file.replace(/\.[^.]+$/,'.mid'));
    assert.deepEqual(readMidi(readFileSync(await d.path())),[treble,expectedBass]);
    assert.deepEqual(errors,[]);
    console.log('PASS '+file+': correct note count, pitch, onsets and MIDI download');
    await p.close();
  }
} finally { await browser.close(); }

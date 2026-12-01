require(require("path").join(__dirname, "..", "extension", "lib", "core.js"));
const c = globalThis.SH.core;
const assert = require('assert');
const eq = (a,b,m)=>{ try{assert.deepStrictEqual(a,b)}catch(e){console.log('FAIL',m,JSON.stringify(a),'!=',JSON.stringify(b)); process.exitCode=1; return} console.log('ok ',m) };
eq(c.evaluateMath('15% of 600'),90,'percent of');
eq(c.evaluateMath('15% * 600'),90,'percent mul');
eq(c.evaluateMath('2^3^2'),512,'right assoc pow');
eq(c.evaluateMath('(1+2)*3 - -1'),10,'parens unary');
eq(c.evaluateMath('1,000 / 8'),125,'thousands');
eq(c.evaluateMath('3x4'),12,'x mul');
eq(c.evaluateMath('hello'),null,'invalid');
eq(c.evaluateMath('2+'),null,'trailing');
eq(c.formatNumber(0.1+0.2),'0.3','float fmt');
const d = new Date(2026,10,29,15,7,5);
eq(c.formatDate(d,'dddd, MMMM Do, YYYY h:mm A'),'Sunday, November 29th, 2026 3:07 PM','date fmt');
eq(c.formatDate(d,'[Today is] ddd'),'Today is Sun','literal');
eq(c.formatDate(c.shiftDate(new Date(2026,0,31),'+1M'),'YYYY-MM-DD'),'2026-02-28','month clamp');
eq(c.formatDate(c.shiftDate(d,'+1w -2h'),'MMM D H'),'Dec 6 13','offsets');
const snips=[{name:'brb',body:'Be right back!'},{name:'Sig',body:'Thanks, %name%'},{name:'a',body:'[[=b]]'},{name:'b',body:'[[=a]]'}];
const lk=c.makeLookup(snips,false);
eq(c.matchAbbreviation('ok (brb',lk).length,3,'tail match');
eq(c.matchAbbreviation('xbrb',lk),null,'no mid-word match');
eq(c.matchAbbreviation('sig',lk).snippet.name,'Sig','case-insensitive');
eq(c.makeLookup(snips,true)('sig'),null,'case-sensitive');
eq(c.isBlocked(['*.google.com'],'https://mail.google.com/x'),true,'wildcard block');
eq(c.isBlocked(['google.com'],'https://notgoogle.com/'),false,'no false block');
eq(c.isBlocked(['example.com/app'],'https://www.example.com/app/1'),true,'path block');
eq(c.placeholderNames('Hi %name%, 50% off %name% %your-name%'),['%name%','%your-name%'],'placeholders');
(async()=>{
 const ctx={getSnippet:lk,getClipboard:async()=>'CLIP',url:'https://ex.com/p?q=1&id=7#top',title:'T',now:d};
 eq(await c.expandBody('Hi [[%c]]there [[%p]] [[%u(param:id)]] [[%u(host)]] [[%s(brb)]] [[=brb]] [[ 2+3 =]] [[%d(MMM D|+1d)]] [[nope]]',ctx),
   {text:'Hi there CLIP 7 ex.com Be right back! Be right back! 5 Nov 30 [[nope]]',caret:3},'macros');
 const r=await c.expandBody('[[=a]]',ctx); eq(typeof r.text,'string','recursion bounded');
})();
(async()=>{
 const c = globalThis.SH.core;
 const snips=[{name:'sig',body:'Adam',html:'<b>Adam</b>'},{name:'plain',body:'a<b\nc'},{name:'empty',body:'',html:''}];
 const lk=c.makeLookup(snips,false);
 const ctx={html:true,getSnippet:lk,getClipboard:async()=>'<x>',url:'https://ex.com/',title:'T',now:new Date(2026,10,29)};
 const r=await c.expandBody('<p>Hi [[%p]] [[=sig]] [[=plain]] [[=empty]]|[[%d(<b>MMM</b>&nbsp;D)]] [[%c]]</p>',ctx);
 const ok = r.text === '<p>Hi &lt;x&gt; <b>Adam</b> a&lt;b<br>c |Nov 29 '+c.CARET_MARK+'</p>' && r.caret === -1;
 console.log(ok ? 'ok  html mode' : 'FAIL html mode ' + JSON.stringify(r)); if(!ok) process.exitCode=1;
})();
{
 const c = globalThis.SH.core; const f=(d)=>c.formatDate(d,'YYYY-MM-DD HH:mm');
 const base = new Date(2026,10,30,10,40); // Monday
 const t=(o,exp)=>{const r=f(c.shiftDate(base,o)); console.log(r===exp?'ok  shift '+o:'FAIL shift '+o+' got '+r+' want '+exp); if(r!==exp) process.exitCode=1;};
 t('tomorrow','2026-12-01 10:40'); t('yesterday','2026-11-29 10:40'); t('in 3 days','2026-12-03 10:40');
 t('2 weeks ago','2026-11-16 10:40'); t('+1 month','2026-12-30 10:40'); t('+1M','2026-12-30 10:40'); t('+30m','2026-11-30 11:10');
 t('+2 hours','2026-11-30 12:40'); t('next week','2026-12-07 10:40'); t('next monday','2026-12-07 10:40'); t('monday','2026-11-30 10:40');
 t('friday','2026-12-04 10:40'); t('last friday','2026-11-27 10:40'); t('+1d','2026-12-01 10:40'); t('','2026-11-30 10:40');
 const w=(fmt,exp)=>{const r=c.formatDate(base,fmt); console.log(r===exp?'ok  fmt '+fmt:'FAIL fmt '+fmt+' got '+r); if(r!==exp) process.exitCode=1;};
 w('Due D','Due 30'); w('dddd [at] h:mm A','Monday at 10:40 AM'); w('Do of MMMM','30th of November'); w('HHmm','1040'); w('M/D/YY','11/30/26');
}
(async()=>{
 const c = globalThis.SH.core;
 const fields = { 'Caller': 'abel tuter', 'Number': 'INC0012345' };
 const ctx = { getField: async (l) => fields[l] || '' };
 const r = await c.expandBody('Hi [[%field(Caller|first|title)]], re [[%field(Number)]][[%tab]]x [[%field(Nope)]]!', ctx);
 const ok = r.text === 'Hi Abel, re INC0012345' + c.TAB_MARK + 'x !';
 console.log(ok ? 'ok  field + tab' : 'FAIL field ' + JSON.stringify(r)); if (!ok) process.exitCode = 1;
 const h = c.humanize('Hi [[%field(Caller|first)]][[%tab]]');
 console.log(h === 'Hi (Caller) →' ? 'ok  humanize field' : 'FAIL humanize ' + h);
})();

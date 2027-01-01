const dark = `
  color-scheme:dark;--logo:#bdaaff;--paper:#141521;--surface:#1b1c2b;--wash:#24263a;--ink:#f5f4ff;--muted:#b4b6cb;
  --line:#3c3e55;--grid:#34354d;--focus:#b1bcff;--pass:#68deb0;--fail:#ff90a0;--reused:#a2caff;--brand:#bdb3ff;
  --shadow:0 24px 48px -25px #060711cc,0 4px 10px #0002;
`

export const css = `
@font-face{font-family:Geist;font-weight:100 900;font-display:swap;src:url("/fonts/Geist.woff2") format("woff2")}
@font-face{font-family:GeistMono;font-weight:100 900;font-display:swap;src:url("/fonts/GeistMono.woff2") format("woff2")}
:root{
  color-scheme:light;--paper:#f8f9fc;--surface:#ffffff;--ink:#181929;--muted:#595f72;--line:#dcdfe8;
  --wash:#f1f2f8;--grid:#dcddec;--focus:#5243d8;--pass:#067551;--fail:#b12842;--reused:#335993;--brand:#4438bc;
  --shadow:0 20px 54px -28px #2226474a,0 4px 10px #22264708;
  --signal:#ffdc3d;--mono:GeistMono,"SFMono-Regular",Consolas,"Liberation Mono",monospace;
  font:16px/1.5 Geist,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;
  color:var(--ink);background:var(--paper);-webkit-font-smoothing:antialiased;
}
@media(prefers-color-scheme:dark){:root:not([data-theme]){${dark}}}
:root[data-theme="dark"]{${dark}}
*{box-sizing:border-box}
body,h1,h2,h3,p,ol{margin:0}
::selection{background:var(--signal);color:#181929}
a{color:inherit;text-underline-offset:.22em}
a:hover{color:var(--focus)}
a svg{vertical-align:middle;width:1em;height:1em}
a svg.mark{fill:var(--logo,#6146ca);width:33px;height:33px;margin-right:10px}
code,kbd,input,.mono,.file,.diff,.step,.checks b,table{font-family:var(--mono);font-variant-ligatures:none}
button,input{background:transparent;color:inherit;font:inherit;border:0}
button{border-radius:6px;padding:0 10px;min-height:44px;display:inline-flex;align-items:center;justify-content:center;cursor:pointer;gap:8px}
button:enabled:hover{background:var(--wash)}
button:disabled{opacity:.4;cursor:default}
:focus-visible,.row:focus-within{outline:3px solid var(--focus);outline-offset:3px}
.sr,.skip:not(:focus){position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}
.skip:focus{position:fixed;left:8px;top:8px;background:var(--surface);padding:12px;z-index:4}
.mast{border-bottom:1px solid var(--line);background:var(--surface)}
nav,main,footer{width:min(1192px,91%);margin:auto}
nav,footer,.brand,.links,.caption,.step,.row,.file,.run,.workbench header{display:flex;align-items:center}
nav,footer{min-height:76px}
nav a,footer a,.caption a,.resources a{text-decoration:none}
.brand{font-size:21px;letter-spacing:-.9px;font-weight:690;margin-right:auto}
.brand span{font-weight:430;margin-left:5px}
.links,footer{gap:28px;font-size:14px;font-weight:520}
.links a,.caption a{display:inline-flex;align-items:center;gap:4px}
.links a{min-height:44px}
.links button{width:44px;border:1px solid var(--line);border-radius:50%}
.hero{display:grid;grid-template-columns:1.03fr 1fr;gap:6%;align-items:center;padding:clamp(52px,6vw,90px) 0}
.lead,.example{min-width:0}
.lead{padding-bottom:30px}
h1{font-size:clamp(54px,6.23vw,82px);line-height:1.015;letter-spacing:-.05em;font-weight:620}
em{font-style:normal;color:var(--brand)}
.intro{font-size:clamp(18px,1.55vw,21px);line-height:1.56;letter-spacing:-.017em;max-width:445px;color:var(--muted);margin-top:26px}
.install{margin-top:38px;max-width:505px}
.switch{display:flex;gap:20px;margin-bottom:12px}
.switch button{font-size:14px;font-weight:600;padding:0 1px;color:var(--muted);border-radius:0;border-bottom:2px solid transparent}
.switch [aria-pressed=true]{color:var(--ink);border-bottom-color:currentColor}
.cmd{display:flex;align-items:center;gap:4px;padding:6px 6px 6px 16px;border:1px solid var(--line);background:var(--surface);border-radius:9px}
.cmd code{word-break:normal;text-wrap:balance;font-size:clamp(12px,1.07vw,14px);overflow-wrap:anywhere}
.cmd code span{white-space:nowrap}
.cmd button{margin-left:auto;width:44px;flex-shrink:0}
.cmd button svg+svg,.cmd [data-copied] svg:first-child{display:none}
.cmd [data-copied] svg+svg{display:block;color:var(--pass)}
.install p{font-size:13px;line-height:1.55;color:var(--muted);margin-top:12px}
.install p a{white-space:nowrap}
#copyStatus{position:absolute;margin-top:6px;color:var(--pass)}
.example{position:relative;isolation:isolate}
.example:before{content:"";position:absolute;inset:-28px -4%;z-index:-1;background-image:radial-gradient(var(--grid) 1.1px,transparent 1.1px);background-size:16px 16px;mask-image:linear-gradient(transparent,#000 10%,#000 85%,transparent)}
.workbench{border:1px solid var(--line);background:var(--surface);border-radius:14px;box-shadow:var(--shadow);overflow:hidden}
.workbench header,.file,.run,.caption{justify-content:space-between}
.workbench header{padding:4px 14px 4px 26px;border-bottom:1px solid var(--line);font-size:13px}
.mono{display:flex;align-items:center;gap:10px}
.mono i{display:block;width:14px;height:15px;border:1.5px solid currentColor;border-radius:2px;background:linear-gradient(currentColor,currentColor) center 4px/100% 1px no-repeat,linear-gradient(currentColor,currentColor) 4px center/1px 100% no-repeat}
.step{color:var(--muted);gap:8px;font-size:12px}
.step button,.row button{width:44px}
.inside{padding:22px 26px 24px}
.workbench h2{font-size:24px;line-height:1.24;letter-spacing:-.04em;font-weight:630}
.row{gap:12px;margin:12px 0;border:1px solid var(--line);background:var(--paper);padding-left:12px;border-radius:6px}
.row label,.row button{font-size:12px;color:var(--muted)}
.row label{padding-right:12px;border-right:1px solid var(--line)}
.row input{flex:1;min-width:0;font:14px var(--mono);font-variant-ligatures:none;outline:none}
.row svg{width:15px}
table{width:100%;border-spacing:0;table-layout:fixed;border:1px solid var(--line);border-radius:6px;overflow:hidden;font-size:13px}
th,td{text-align:left;padding:7px 12px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
th{background:var(--wash);color:var(--muted);font-size:12px;font-weight:480;border-bottom:1px solid var(--line)}
th+th,td+td{border-left:1px solid var(--line)}
.wrong,[data-state=failed],.diff div:first-child{color:var(--fail)}
.blank,[data-state=passed],.diff div+div{color:var(--pass)}
.wrong,.diff div:first-child{background:color-mix(in srgb,var(--fail) 7%,transparent)}
.blank,.diff div+div{background:color-mix(in srgb,var(--pass) 8%,transparent)}
[data-state=reused]{color:var(--reused)}
.file{color:var(--muted);font-size:12px;margin:20px 0 8px}
#revision{margin-left:6px}
.diff{font-size:13px;line-height:1.5;border-radius:6px;overflow:hidden}
.diff div{display:flex;gap:12px;padding:6px 12px;overflow-wrap:anywhere}
ins,del{text-decoration:none}
.checks{display:grid;grid-template-columns:1fr auto;align-items:center;gap:8px;font-size:14px;margin:18px 0}
.checks b{display:flex;gap:6px;align-items:center;justify-content:flex-end;font-size:12px;font-weight:570;text-transform:capitalize}
.checks b:before{content:"";border:1px solid currentColor;width:6px;height:6px;border-radius:50%;background:currentColor}
.checks b[data-state=reused]:before{background:transparent}
.run{border-top:1px solid var(--line);gap:12px;padding-top:17px;min-height:67px}
.run p,.caption{font-size:13px;line-height:1.45;color:var(--muted)}
.primary{flex-shrink:0;background:var(--signal);color:#242032;font-size:14px;font-weight:640;padding:0 16px;min-width:132px}
.primary:enabled:hover{background:#f2c821}
.caption{margin:12px 4px 0;font-size:12px;gap:8px}
.caption a{white-space:nowrap;font-weight:600;color:var(--ink);min-height:28px}
.caption a:hover,.resources a:hover{text-decoration:underline}
.walkthrough{margin:-28px 0 30px}
.walkthrough summary{cursor:pointer;min-height:44px;font-weight:530;font-size:15px;padding:10px 0}
.walkthrough p{max-width:680px;margin:12px 0;color:var(--muted)}
.walkthrough code{font-size:.9em;overflow-wrap:anywhere}
.walkthrough+.walkthrough{margin-top:-16px}
.walkthrough .cmd{max-width:680px;align-items:flex-start}
.walkthrough .cmd code{min-width:0;padding:10px 0;font-size:min(13px,3.4vw);line-height:1.7;white-space:pre-wrap;text-wrap:wrap}
.walkthrough .cmd code span{white-space:pre-wrap;overflow-wrap:anywhere}
#evidenceStatus{font-size:13px;color:var(--pass)}
#evidenceStatus:empty{margin:0}
.guide{border-top:1px solid var(--line);display:grid;grid-template-columns:1.03fr 1fr;gap:6%;padding:64px 0}
#previewHint:not(.sr){font-size:12px;line-height:1.45;color:var(--muted);margin-bottom:10px}
.starter{margin-top:22px;display:inline-flex;align-items:center;gap:8px;min-height:44px;padding:10px 16px;border-radius:6px;background:var(--ink);color:var(--surface);text-decoration:none;font-size:14px;font-weight:600}
.starter:hover{opacity:.88}
.guide .cmd{margin-top:14px}
.guide .cmd code{font-size:13px;line-height:1.6;text-wrap:pretty}
#promptStatus{font-size:13px}
#promptStatus:empty{margin:0}
.guide h2{font-size:clamp(30px,3.4vw,46px);letter-spacing:-.055em;line-height:1.1;font-weight:610}
.guide h3{font-size:20px;font-weight:600;letter-spacing:-.025em}
.guide p{font-size:16px;color:var(--muted);max-width:460px;margin-top:10px;line-height:1.65}
.guide ol{list-style:none;counter-reset:steps;padding:0}
.guide li{position:relative;padding-left:46px;counter-increment:steps}
.guide li:before{content:"0" counter(steps);font:13px var(--mono);color:var(--muted);position:absolute;left:0;top:6px}
.guide li+li{margin-top:32px}
.guide code,kbd{font-size:.87em;color:var(--ink)}
kbd{border:1px solid var(--line);border-bottom-width:2px;border-radius:4px;padding:1px 5px}
.resources a{display:flex;align-items:center;justify-content:space-between;font-size:17px;padding:16px 0;border-bottom:1px solid var(--line)}
footer{border-top:1px solid var(--line);min-height:108px}
footer .brand{font-size:18px}
@media(max-width:970px){
  .hero,.guide{gap:4%;grid-template-columns:1fr 1.1fr}
  .inside{padding:18px}
  .workbench header{padding-left:18px}
  .run p{font-size:12px}
  .diff{font-size:12px}
}
@media(max-width:820px){
  nav,footer,main{width:min(91%,570px)}
  nav{min-height:66px}
  .links,footer{gap:16px}
  .links a:first-child{display:none}
  .hero,.guide{display:block;padding:44px 0}
  .lead{padding:0 0 44px}
  h1{font-size:clamp(48px,11.8vw,74px)}
  .intro{margin-top:20px}
  .install{margin-top:16px}
  .cmd code{font-size:13px}
  .guide>div:first-child{margin-bottom:28px}
  .walkthrough{margin:-12px 0 20px}
}
@media(max-width:520px){
  .brand{font-size:18px}
  .links a:nth-child(3){display:none}
  a svg.mark{width:27px;height:27px;margin-right:6px}
  .hero{padding-top:36px}
  .intro{font-size:17px}
  .inside{padding:16px}
  .run{display:grid;justify-content:stretch;min-height:114px;grid-template-rows:minmax(38px,auto) auto}
  .run .primary{width:100%}
  .workbench h2{font-size:21px}
  .diff div{min-height:43px;align-items:center;padding:4px 8px;gap:6px}
  .diff{font-size:11px}
  .cmd{padding-left:12px}
  .caption,footer{font-size:11px}
  .guide li{padding-left:30px}
  footer{gap:12px}
}
@media(prefers-reduced-motion:no-preference){
  button{transition:background .15s,color .15s}
  @keyframes reveal{from{transform:translateY(2px);opacity:.65}to{transform:none;opacity:1}}
  .checks b[data-state=passed]{animation:reveal .16s ease-out}
}
`

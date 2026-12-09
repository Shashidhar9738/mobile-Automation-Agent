'use strict';
/**
 * Builds docs/demo/screen-analyzer-demo.html: the REAL panel (media/panel.*) and the REAL analyzer (runtime jar, "analyze")
 * on a made-up screen. Only the phone connection and the saving are simulated. No client data.
 *   node scripts/build-demo.js        (JAVA = path of java, optional)
 */
const fs = require('fs'); const os = require('os'); const path = require('path');
const { execFileSync } = require('child_process');
const EXT = path.resolve(__dirname, '..');
const rd = (f) => fs.readFileSync(path.join(EXT, f), 'utf8');
const P = 'com.demo.wallet';
const N = [   // class, id, text, content-desc, x, y, w, h, clickable, enabled
  ['ImageView', 'imgLogo', '', 'Demo Wallet logo', 440, 260, 200, 200, 0, 1],
  ['TextView', 'lblTitle', 'Welcome', '', 340, 520, 400, 90, 0, 1],
  ['EditText', 'txtMobile', 'Mobile number', '', 90, 720, 900, 140, 1, 1],
  ['EditText', 'txtPin', 'PIN', '', 90, 920, 900, 140, 1, 1],
  ['ImageView', 'imgEye', '', 'Show PIN', 870, 945, 90, 90, 1, 1],
  ['Button', 'btnLogin', 'Login', '', 90, 1180, 900, 150, 1, 1],
  ['TextView', '', 'Forgot PIN?', '', 380, 1400, 320, 80, 1, 1],
  ['TextView', 'row_action', 'Register', '', 90, 1620, 420, 130, 1, 1],
  ['TextView', 'row_action', 'Help', '', 570, 1620, 420, 130, 1, 1],
  ['ImageView', '', '', '', 490, 1880, 100, 100, 1, 1],   // an icon without a name
];
const xml = `<?xml version="1.0" encoding="UTF-8"?><hierarchy rotation="0" width="1080" height="2160"><android.widget.FrameLayout index="0" package="${P}" class="android.widget.FrameLayout" text="" content-desc="" resource-id="" clickable="false" enabled="true" displayed="true" bounds="[0,0][1080,2160]">${
  N.map(([c, id, t, d, x, y, w, h, k, e], i) => `<android.widget.${c} index="${i}" package="${P}" class="android.widget.${c}" text="${t}" content-desc="${d}" resource-id="${id ? `${P}:id/${id}` : ''}" clickable="${!!k}" enabled="${!!e}" displayed="true" password="${id === 'txtPin'}" bounds="[${x},${y}][${x + w},${y + h}]" />`).join('')}</android.widget.FrameLayout></hierarchy>`;
const tmp = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'maa-demo-')), 'page.xml');
fs.writeFileSync(tmp, xml);
const cap = JSON.parse(execFileSync(process.env.JAVA || 'java', ['-jar', path.join(EXT, 'runtime/mobile-agent-runtime.jar'), 'analyze', tmp], { encoding: 'utf8' }));
fs.rmSync(path.dirname(tmp), { recursive: true });
const box = (x, y, w, h, f, t, tc = '#333') => `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="24" fill="${f}" stroke="#b9c2d0" stroke-width="3"/><text x="${x + 40}" y="${y + h / 2 + 16}" font-size="46" fill="${tc}">${t}</text>`;
const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1080 2160" font-family="Arial"><rect width="1080" height="2160" fill="#f7f9fc"/><circle cx="540" cy="360" r="100" fill="#3456d1"/><text x="540" y="384" font-size="70" fill="#fff" text-anchor="middle">D</text><text x="540" y="585" font-size="70" text-anchor="middle" fill="#222">Welcome</text>${box(90, 720, 900, 140, '#fff', 'Mobile number', '#888')}${box(90, 920, 900, 140, '#fff', 'PIN', '#888')}<ellipse cx="915" cy="990" rx="38" ry="22" fill="none" stroke="#555" stroke-width="6"/><circle cx="915" cy="990" r="11" fill="#555"/>${box(90, 1180, 900, 150, '#3456d1', 'Login', '#fff')}<text x="540" y="1455" font-size="44" text-anchor="middle" fill="#3456d1">Forgot PIN?</text>${box(90, 1620, 420, 130, '#fff', 'Register')}${box(570, 1620, 420, 130, '#fff', 'Help')}<circle cx="540" cy="1930" r="50" fill="none" stroke="#555" stroke-width="6"/><circle cx="540" cy="1930" r="14" fill="#555"/></svg>`;
cap.screenshot = `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`;
cap.device = { deviceModel: 'Made-up phone (demo)', platformVersion: '16', currentPackage: P, currentActivity: '.LoginActivity' };
const host = `
const CAP=${JSON.stringify(cap).replace(/</g, '\\u003c')};
const STATE={version:'demo',home:'(demo)',caseCount:0,activeClientId:'demo',clients:[{id:'demo',name:'Demo client'}],client:{id:'demo',name:'Demo client'}};
let saved={};
window.acquireVsCodeApi=()=>({getState:()=>saved,setState:(s)=>(saved=s),postMessage:(m)=>{
  const R={getState:()=>STATE,doctor:()=>({ready:{android:true},checks:[{key:'appiumServer',status:'ok'}],devices:[{id:'demo',state:'device'}]}),
    copilotStatus:()=>({status:{state:'unavailable',message:'Not used in the demo'},models:[]}),screenCapture:()=>CAP,
    screenSave:()=>({added:m.items.reduce((n,i)=>n+i.locators.length,0)})};
  setTimeout(()=>window.postMessage(R[m.type]?{type:'reply',reqId:m.reqId,ok:true,data:R[m.type]()}:{type:'reply',reqId:m.reqId,ok:false,error:'This demo only shows the Screen analyzer.'},'*'),m.type==='screenCapture'?900:50);
}});`;
const js = rd('media/panel.js').replace(/<\/script/gi, '<\\/script');
const vars = ':root{--vscode-foreground:#222;--vscode-editor-background:#fff;--vscode-sideBar-background:#f4f5f8;--vscode-editorWidget-background:#f7f8fb;--vscode-button-background:#2f5bd0;--vscode-button-foreground:#fff;--vscode-button-secondaryBackground:#e2e6f0;--vscode-button-secondaryForeground:#222;--vscode-list-hoverBackground:#e8ebf3;--vscode-list-activeSelectionBackground:#d5def7;--vscode-list-activeSelectionForeground:#111;--vscode-textLink-foreground:#2f5bd0;--vscode-font-family:Segoe UI,Arial,sans-serif;--vscode-font-size:14px;--vscode-input-background:#fff;--vscode-input-foreground:#222;--vscode-input-border:#bbb}.demo-note{background:#fff3cd;color:#4d3b00;padding:8px 16px;font-size:13px}';
const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Screen analyzer demo</title><style>${vars}${rd('media/panel.css')}</style></head><body data-section="screen"><div class="demo-note"><b>Demo.</b> Made-up app screen; the list comes from the real analyzer. Nothing is saved. Press <b>Capture the current screen</b>, look at the list, change the name to "Login", press <b>Save ticked elements</b>.</div>${/<div class="app">[\s\S]*?<\/main>\s*<\/div>/.exec(rd('media/panel.html'))[0]}<script>${host}</script><script>${js}</script></body></html>`;
const out = path.resolve(EXT, '../docs/demo/screen-analyzer-demo.html');
fs.mkdirSync(path.dirname(out), { recursive: true }); fs.writeFileSync(out, html);
console.log(out); cap.elements.forEach((e) => console.log(e.label || '(no name)', '|', e.kind, '|', e.locators.slice(0, 1).map((l) => `${l.java} unique=${l.unique}`).join()));

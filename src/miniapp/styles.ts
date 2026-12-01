export const formStyles = `
:root{color-scheme:light dark;font-family:system-ui,sans-serif;background:var(--tg-theme-bg-color,#fff);color:var(--tg-theme-text-color,#17212b)}
*{box-sizing:border-box}body{margin:0}main{max-width:480px;margin:auto;padding:22px 20px 32px}h1{font-size:24px;margin:0 0 24px}
fieldset{border:0;padding:0;margin:0}fieldset:disabled{opacity:.75}.section{margin-bottom:24px}label,legend{font-size:15px;font-weight:600}
p{line-height:1.5;margin:8px 0}.hint{color:var(--tg-theme-hint-color,#697986);font-size:13px}
input[type=text],input[type=time]{display:block;width:100%;margin:10px 0 6px;padding:13px;border:1px solid var(--tg-theme-hint-color,#697986);border-radius:10px;background:var(--tg-theme-secondary-bg-color,#f1f3f5);color:inherit;font:inherit}
input[type=text]{font-size:20px;letter-spacing:1px}input[type=range]{width:100%;margin:20px 0 8px;accent-color:var(--tg-theme-button-color,#2481cc)}
.chips{display:flex;flex-wrap:wrap;gap:8px;margin:12px 0}button{font:inherit;cursor:pointer;border:0;border-radius:20px;padding:10px 16px;min-height:44px;background:var(--tg-theme-secondary-bg-color,#f1f3f5);color:var(--tg-theme-text-color,#17212b)}
button[aria-pressed=true]{background:var(--tg-theme-button-color,#2481cc);color:var(--tg-theme-button-text-color,#fff)}button:disabled{opacity:.5;cursor:default}
:focus-visible{outline:3px solid var(--tg-theme-link-color,#2481cc);outline-offset:3px}.limits{display:flex;justify-content:space-between}
.consent{display:flex;align-items:flex-start;gap:12px;margin:20px 0}.consent input{margin-top:4px;width:20px;height:20px;flex-shrink:0;accent-color:var(--tg-theme-button-color,#2481cc)}
.consent label{font-weight:400;font-size:14px;line-height:1.5}.consent strong{display:block;margin-bottom:8px}.consent span{white-space:pre-line}
.error{color:var(--tg-theme-destructive-text-color,#c0392b);font-size:14px;white-space:pre-line}#status{white-space:pre-line;line-height:1.5;margin:16px 0}
#save{display:block;width:100%;border-radius:10px;background:var(--tg-theme-button-color,#2481cc);color:var(--tg-theme-button-text-color,#fff);font-weight:600}#cancel{display:block;margin:10px auto}
[hidden]{display:none!important}
`;

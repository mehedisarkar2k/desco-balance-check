import { formStyles } from "./styles";
import { formScript } from "./script";
import { formText } from "./text";

export const miniAppPage = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>DESCO · Set up account</title><style>${formStyles}</style>
<script src="https://telegram.org/js/telegram-web-app.js"></script></head>
<body><main><h1 data-text="title">Set up account</h1>
<form id="form" novalidate><fieldset id="fields" disabled>
<div class="section"><label for="number" data-text="number">Account or meter number</label>
<input id="number" type="text" inputmode="numeric" autocomplete="off" aria-describedby="number-hint number-error" required>
<p id="number-hint" class="hint" data-text="hint"></p><p id="number-error" class="error" aria-live="polite"></p></div>
<div class="section"><span id="times-label" data-text="times"></span><div id="times" class="chips" role="group" aria-labelledby="times-label"></div>
<label for="custom-time" class="hint" data-text="timeLabel"></label><input type="time" id="custom-time" step="60">
<button id="add-time" type="button" data-text="add"></button><p class="hint" data-text="offHint"></p></div>
<div class="section"><label for="threshold"><span data-text="threshold"></span> · <output id="amount" for="threshold"></output></label>
<input id="threshold" type="range" min="10" max="500" step="10" value="100"><div class="limits hint"><span>10</span><span>500</span></div></div>
<div class="section"><span id="days-label" data-text="days"></span><div id="days" class="chips" role="group" aria-labelledby="days-label">
<button type="button" data-days="3" data-text="three"></button><button type="button" data-days="5" data-text="five"></button><button type="button" data-days="0" data-text="off"></button></div></div>
<div class="section"><span id="language-label" data-text="language"></span><div class="chips" role="group" aria-labelledby="language-label">
<button type="button" data-language="en" lang="en">English</button><button type="button" data-language="bn" lang="bn">বাংলা</button></div></div>
<div class="consent"><input id="consent" type="checkbox"><label for="consent"><strong data-text="agree"></strong><span data-text="consent"></span></label></div>
</fieldset><p id="status" role="status" aria-live="polite"></p>
<button id="save" type="submit" disabled data-text="save">Save</button><button id="cancel" type="button" data-text="cancel">Cancel</button>
<p class="hint" data-text="note"></p></form></main>
<script>const copy = ${JSON.stringify(formText).replace(/</g, "\\u003c")};\n${formScript}</script></body></html>`;
